// Geometry and geofencing rule resolution, mirroring MOTIS' motis/src/gbfs/geofencing.cc
// (get_default_restrictions, get_restrictions) and osr_mapping.cc (per-node end/through):
//
// - Zones are checked in the order the feed lists them; the first zone containing the point
//   that has a rule for the vehicle type decides (its first applicable rule).
// - A rule applies to a vehicle type when it lists no vehicle types or lists this one.
// - Zones covering the whole world count as global rules (unless they are the only zone), in
//   front of the feed's `global_rules` (3.x). The first applicable global rule gives the
//   defaults; without one everything is allowed.
// - Station-based vehicle types (any_station / roundtrip_station) get station_parking = true
//   by default when their return constraint is known or the feed has no zones at all.
// - A zone rule's station_parking only overrides the default when the rule states it.
// - A free-floating ride end is allowed where ride_end_allowed and not station_parking.
//
// Deviation: MOTIS decides whether a free-floating vehicle can be rented
// (vehicle_is_rentable) with a slightly different loop that also checks world-covering zones
// in list order; we use the resolution above everywhere, so start/end/through always agree.

import type {
  BBox,
  GeofencingRule,
  GeofencingZone,
  GeofencingZones,
  MultiPolygon,
  ReturnConstraint,
} from "./types.ts";

export interface Restrictions {
  rideStartAllowed: boolean;
  rideEndAllowed: boolean;
  rideThroughAllowed: boolean;
  stationParking?: boolean;
}

export function bboxContains(b: BBox, lat: number, lon: number): boolean {
  return lon >= b[0] && lat >= b[1] && lon <= b[2] && lat <= b[3];
}

const BANDS = 128;
const MIN_RING_EDGES = 256;
/** At most 256 KiB of band offsets and edge references per feed. */
const MAX_BAND_ENTRIES = 65_536;
type RingIndex = Map<Float64Array, { offsets: Uint32Array; edges: Uint32Array }>;

function band(b: BBox, lat: number): number {
  // Clamp even for holes extending outside the outer ring.
  return Math.max(0, Math.min(BANDS - 1, Math.floor(((lat - b[1]) / (b[3] - b[1])) * BANDS)));
}

/** The zone grid doesn't help inside a city-wide polygon. Only edges spanning the
 * query latitude can cross the ray. Include both endpoint bands, even at boundaries. */
function indexRing(index: RingIndex, r: Float64Array, b: BBox, budget: number): number {
  const n = r.length / 2 - 1;
  if (n < MIN_RING_EDGES || n + BANDS + 1 > budget || b[1] === b[3]) return 0;
  const offsets = new Uint32Array(BANDS + 1);
  // Give up on long zigzags before duplicating every edge across every band.
  const limit = Math.min(budget - offsets.length, 3 * n);
  let entries = 0;
  let prev = band(b, r[1] as number);
  for (let i = 2; i < r.length; i += 2) {
    const next = band(b, r[i + 1] as number);
    entries += Math.abs(next - prev) + 1;
    if (entries > limit) return 0;
    for (let k = Math.min(prev, next); k <= Math.max(prev, next); k++) {
      offsets[k] = (offsets[k] as number) + 1;
    }
    prev = next;
  }
  // Convert counts to end offsets, then fill each band's slice backwards.
  for (let k = 1; k <= BANDS; k++) {
    offsets[k] = (offsets[k] as number) + (offsets[k - 1] as number);
  }
  const edges = new Uint32Array(entries);
  prev = band(b, r[1] as number);
  for (let i = 2; i < r.length; i += 2) {
    const next = band(b, r[i + 1] as number);
    for (let k = Math.min(prev, next); k <= Math.max(prev, next); k++) {
      offsets[k] = (offsets[k] as number) - 1;
      edges[offsets[k] as number] = i;
    }
    prev = next;
  }
  index.set(r, { offsets, edges });
  return entries + offsets.length;
}

function crosses(r: Float64Array, i: number, lat: number, lon: number): boolean {
  const yi = r[i + 1] as number;
  const yj = r[i - 1] as number;
  if (yi > lat === yj > lat) return false;
  const xi = r[i] as number;
  const xj = r[i - 2] as number;
  return lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
}

function ringCrossings(
  r: Float64Array,
  lat: number,
  lon: number,
  b: BBox,
  index?: RingIndex,
): boolean {
  let inside = false;
  const bands = index?.get(r);
  if (bands) {
    const k = band(b, lat);
    const end = bands.offsets[k + 1] as number;
    for (let j = bands.offsets[k] as number; j < end; j++) {
      if (crosses(r, bands.edges[j] as number, lat, lon)) inside = !inside;
    }
  } else {
    // Parsed rings are closed: the last vertex repeats the first.
    for (let i = 2; i < r.length; i += 2) if (crosses(r, i, lat, lon)) inside = !inside;
  }
  return inside;
}

export function multiPolygonContains(
  mp: MultiPolygon,
  lat: number,
  lon: number,
  index?: RingIndex,
): boolean {
  if (!bboxContains(mp.bbox, lat, lon)) return false;
  for (const p of mp.polygons) {
    if (!bboxContains(p.bbox, lat, lon)) continue;
    const [outer, ...holes] = p.rings;
    if (!outer || !ringCrossings(outer, lat, lon, p.bbox, index)) continue;
    if (!holes.some((h) => ringCrossings(h, lat, lon, p.bbox, index))) return true;
  }
  return false;
}

export function ruleApplies(rule: GeofencingRule, vehicleTypeId: string): boolean {
  return rule.vehicleTypeIds.length === 0 || rule.vehicleTypeIds.includes(vehicleTypeId);
}

function isGlobal(z: GeofencingZone): boolean {
  const b = z.geometry.bbox;
  return b[3] >= 90 && b[2] >= 180 && b[1] <= -90 && b[0] <= -180;
}

/** Free-floating ride end allowed under these restrictions. */
export function endAllowed(r: Restrictions): boolean {
  return r.rideEndAllowed && !r.stationParking;
}

const CELL_DEG = 0.05;
const MAX_CELLS_PER_ZONE = 2500;
/** Cell entries per feed; zones beyond this budget are checked for every point instead. */
export const MAX_CELL_ENTRIES = 200_000;

function cellKey(row: number, col: number): number {
  return (row + 2000) * 10000 + (col + 4000);
}

/** The geofencing zones of one feed with a grid index over the zone bounding boxes. */
export class Geofence {
  /** Zones checked per point, in feed order (world-covering ones moved to the rules). */
  readonly zones: GeofencingZone[];
  readonly globalRules: GeofencingRule[];
  /** All zones of the feed, including world-covering ones. */
  readonly zoneCount: number;
  private readonly cells = new Map<number, number[]>();
  private readonly large: number[] = [];
  private readonly rings: RingIndex = new Map();
  /** Zone ids stored in the grid cells (all cells together). */
  readonly cellEntries: number;

  constructor(g: GeofencingZones | undefined) {
    const all = g?.zones ?? [];
    this.zoneCount = all.length;
    const global: GeofencingRule[] = [];
    this.zones = [];
    for (const z of all) {
      if (isGlobal(z) && all.length !== 1) global.unshift(...z.rules);
      else this.zones.push(z);
    }
    this.globalRules = [...global, ...(g?.globalRules ?? [])];
    let entries = 0;
    let budget = MAX_BAND_ENTRIES;
    this.zones.forEach((z, i) => {
      for (const p of z.geometry.polygons) {
        for (const r of p.rings) budget -= indexRing(this.rings, r, p.bbox, budget);
      }
      const [x0, y0, x1, y1] = z.geometry.bbox;
      const r0 = Math.floor(y0 / CELL_DEG);
      const r1 = Math.floor(y1 / CELL_DEG);
      const c0 = Math.floor(x0 / CELL_DEG);
      const c1 = Math.floor(x1 / CELL_DEG);
      const n = (r1 - r0 + 1) * (c1 - c0 + 1);
      if (n > MAX_CELLS_PER_ZONE || entries + n > MAX_CELL_ENTRIES) {
        this.large.push(i);
        return;
      }
      entries += n;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const k = cellKey(r, c);
          const list = this.cells.get(k);
          if (list) list.push(i);
          else this.cells.set(k, [i]);
        }
      }
    });
    this.cellEntries = entries;
  }

  /** Zones checked at every point (too large for the grid, or beyond its budget). */
  get largeCount(): number {
    return this.large.length;
  }

  /** Restrictions outside all zones (global rules, station-parking default). */
  defaults(vehicleTypeId: string, rc: ReturnConstraint, knownRc: boolean): Restrictions {
    let r: Restrictions = {
      rideStartAllowed: true,
      rideEndAllowed: true,
      rideThroughAllowed: true,
    };
    for (const rule of this.globalRules) {
      if (!ruleApplies(rule, vehicleTypeId)) continue;
      r = {
        rideStartAllowed: rule.rideStartAllowed,
        rideEndAllowed: rule.rideEndAllowed,
        rideThroughAllowed: rule.rideThroughAllowed,
        ...(rule.stationParking !== undefined && { stationParking: rule.stationParking }),
      };
      break;
    }
    if (rc !== "NONE" && (knownRc || this.zoneCount === 0) && r.stationParking === undefined) {
      r.stationParking = true;
    }
    return r;
  }

  /** Restrictions at a point for a vehicle type. */
  at(
    lat: number,
    lon: number,
    vehicleTypeId: string,
    rc: ReturnConstraint,
    knownRc: boolean,
  ): Restrictions {
    const r = this.defaults(vehicleTypeId, rc, knownRc);
    if (this.zones.length === 0) return r;
    const cell = this.cells.get(cellKey(Math.floor(lat / CELL_DEG), Math.floor(lon / CELL_DEG))) as
      | number[]
      | undefined;
    const a = cell ?? [];
    const b = this.large;
    // merge both (sorted) candidate lists so zones are visited in feed order
    for (let i = 0, j = 0; i < a.length || j < b.length; ) {
      let idx: number;
      if (j >= b.length || (i < a.length && (a[i] as number) < (b[j] as number))) {
        idx = a[i++] as number;
      } else {
        idx = b[j++] as number;
      }
      const z = this.zones[idx] as GeofencingZone;
      if (!multiPolygonContains(z.geometry, lat, lon, this.rings)) continue;
      for (const rule of z.rules) {
        if (!ruleApplies(rule, vehicleTypeId)) continue;
        r.rideStartAllowed = rule.rideStartAllowed;
        r.rideEndAllowed = rule.rideEndAllowed;
        r.rideThroughAllowed = rule.rideThroughAllowed;
        if (rule.stationParking !== undefined) r.stationParking = rule.stationParking;
        return r;
      }
    }
    return r;
  }
}

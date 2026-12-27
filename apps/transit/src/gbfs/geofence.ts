// Geometry and geofencing rule resolution, mirroring MOTIS' motis/src/gbfs/geofencing.cc
// (get_default_restrictions, get_restrictions) and osr_mapping.cc (per-node end/through):
//
// - Zones are checked in the order the feed lists them; the first zone containing the point
//   that has a rule for the vehicle type decides (its first applicable rule).
// - A rule applies to a vehicle type when it lists no vehicle types or lists this one.
// - Zones covering the whole world count as global rules (unless they are the only zone), in
//   front of the feed's `global_rules` (3.x). The first applicable global rule gives the
//   defaults; without one everything is allowed.
// - A vehicle that has to go back to a station (`stationParking`, store.ts returnRules) gets
//   station_parking = true by default. (MOTIS: only when the feed states its return constraint
//   or has no zones at all.)
// - A zone rule's station_parking only overrides the default when the rule states it.
// - A free-floating ride end is allowed where ride_end_allowed and not station_parking.
//
// Deviation: MOTIS decides whether a free-floating vehicle can be rented
// (vehicle_is_rentable) with a slightly different loop that also checks world-covering zones
// in list order; we use the resolution above everywhere, so start/end/through always agree.

import { distanceLonLatM } from "@openwebmap/shared/geo";
import type {
  BBox,
  GeofencingRule,
  GeofencingZone,
  GeofencingZones,
  MultiPolygon,
  Polygon,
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

/** Even-odd crossing test over all rings of a polygon (outer + holes). */
function ringCrossings(r: Float64Array, lat: number, lon: number): boolean {
  let inside = false;
  const n = r.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const yi = r[i + 1] as number;
    const yj = r[j + 1] as number;
    if (yi > lat !== yj > lat) {
      const xi = r[i] as number;
      const xj = r[j] as number;
      if (lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

export function multiPolygonContains(mp: MultiPolygon, lat: number, lon: number): boolean {
  return bboxContains(mp.bbox, lat, lon) && mp.polygons.some((p) => polygonContains(p, lat, lon));
}

function polygonContains(p: Polygon, lat: number, lon: number): boolean {
  if (!bboxContains(p.bbox, lat, lon)) return false;
  const [outer, ...holes] = p.rings;
  if (!outer || !ringCrossings(outer, lat, lon)) return false;
  return !holes.some((h) => ringCrossings(h, lat, lon));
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

/**
 * Inside a grid cell are two sizes of smaller ones, ~1 km and ~200 m: a city can have thousands of
 * zones, a zone hundreds of polygons and an outline thousands of corners.
 */
const MIDDLE_DEG = 0.01;
const SMALL_DEG = 0.002;
/** What a feed keeps of them: cells, and polygons and lines in them. At either they start anew. */
const MAX_SMALL_CELLS = 10_000;
export const MAX_SMALL_ENTRIES = 200_000;
/** Lines kept for a polygon in a cell of the middle size: with more, its smaller cells look at all. */
const MAX_LINES = 2_000;

/** A polygon whose outline crosses a cell, and where: the ring and the end of each of its lines. */
interface Crossing {
  polygon: Polygon;
  /** Pairs of numbers; undefined: not known, so any. */
  lines?: number[];
}

/** A zone in a cell: all of the cell is in it, or it is a matter of these polygons. */
interface CellZone {
  zone: GeofencingZone;
  polygons: Crossing[] | "all";
}

/** The lines of a polygon's outline (of those in `lines`) that touch a box. */
function linesIn({ polygon, lines }: Crossing, [x0, y0, x1, y1]: BBox): number[] {
  const found: number[] = [];
  const look = (ring: number, i: number) => {
    const r = polygon.rings[ring] as Float64Array;
    const j = i ? i - 2 : r.length - 2;
    const [xi, yi, xj, yj] = [r[i], r[i + 1], r[j], r[j + 1]] as [number, number, number, number];
    if ((xi < x0 && xj < x0) || (xi > x1 && xj > x1)) return;
    if ((yi < y0 && yj < y0) || (yi > y1 && yj > y1)) return;
    found.push(ring, i);
  };
  if (lines)
    for (let k = 0; k < lines.length; k += 2) look(lines[k] as number, lines[k + 1] as number);
  else
    polygon.rings.forEach((r, ring) => {
      for (let i = 0; i < r.length; i += 2) look(ring, i);
    });
  return found;
}

/** What is left of zones in a smaller cell. Where no outline crosses it, any point says the rest. */
function within(zones: CellZone[], box: BBox, keepLines: boolean): CellZone[] {
  const out: CellZone[] = [];
  const [x0, y0, x1, y1] = box;
  for (const { zone, polygons } of zones) {
    let left: Crossing[] | "all" = [];
    if (polygons === "all") left = "all";
    else
      for (const c of polygons) {
        const [a, b, d, e] = c.polygon.bbox;
        if (a > x1 || b > y1 || d < x0 || e < y0) continue;
        const lines = linesIn(c, box);
        if (lines.length)
          left.push(
            keepLines && lines.length <= 2 * MAX_LINES
              ? { polygon: c.polygon, lines }
              : { polygon: c.polygon },
          );
        else if (polygonContains(c.polygon, (y0 + y1) / 2, (x0 + x1) / 2)) {
          left = "all";
          break;
        }
      }
    if (left.length) out.push({ zone, polygons: left });
    // (the first one with a rule for the vehicle decides)
    if (left === "all" && zone.rules.some((rule) => !rule.vehicleTypeIds.length)) break;
  }
  return out;
}

function cellKey(row: number, col: number): number {
  return (row + 2000) * 10000 + (col + 4000);
}

/** A cell and a little more: which one a point on a border is in is a matter of rounding. */
const boxOf = (row: number, col: number, deg: number, more: number): BBox => [
  col * deg - more,
  row * deg - more,
  (col + 1) * deg + more,
  (row + 1) * deg + more,
];

/** The geofencing zones of one feed with a grid index over the zone bounding boxes. */
export class Geofence {
  /** Zones checked per point, in feed order (world-covering ones moved to the rules). */
  readonly zones: GeofencingZone[];
  readonly globalRules: GeofencingRule[];
  /** All zones of the feed, including world-covering ones. */
  readonly zoneCount: number;
  private readonly cells = new Map<number, number[]>();
  private readonly large: number[] = [];
  /** The zones that some vehicle may not ride through; often none. */
  private readonly noRide: Set<GeofencingZone>;
  /** The smaller cells, made when a point in them is asked for. */
  private readonly middle = new Map<number, CellZone[]>();
  private readonly small = new Map<number, CellZone[]>();
  private smallEntries = 0;

  /** Entries in the smaller cells (`MAX_SMALL_ENTRIES`). */
  get smallCellEntries(): number {
    return this.smallEntries;
  }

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
    this.noRide = new Set(this.zones.filter((z) => z.rules.some((r) => !r.rideThroughAllowed)));
    let entries = 0;
    this.zones.forEach((z, i) => {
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

  /** Whether the feed says somewhere that the vehicle type may be left outside stations. */
  freeParking(vehicleTypeId: string): boolean {
    const free = (rule: GeofencingRule) =>
      rule.stationParking === false && rule.rideEndAllowed && ruleApplies(rule, vehicleTypeId);
    return this.globalRules.some(free) || this.zones.some((z) => z.rules.some(free));
  }

  /** Vehicle types with the same key have the same restrictions everywhere. */
  rulesKey(vehicleTypeId: string): string {
    let key = "";
    for (const rules of [this.globalRules, ...this.zones.map((z) => z.rules)])
      for (const rule of rules)
        if (rule.vehicleTypeIds.length) key += ruleApplies(rule, vehicleTypeId) ? "1" : "0";
    return key;
  }

  /** As `at` says, without a look at the outlines where no zone could forbid it. */
  rideThroughAllowed(lat: number, lon: number, vehicleTypeId: string): boolean {
    if (
      this.defaults(vehicleTypeId, false).rideThroughAllowed &&
      (!this.noRide.size ||
        (Math.abs(lat) <= 90 &&
          Math.abs(lon) <= 180 &&
          !this.zonesNear(lat, lon).some(({ zone }) => this.noRide.has(zone))))
    )
      return true;
    return this.at(lat, lon, vehicleTypeId, false).rideThroughAllowed;
  }

  /** Restrictions outside all zones (global rules, station-parking default). */
  defaults(vehicleTypeId: string, stationParking: boolean): Restrictions {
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
    if (stationParking) r.stationParking ??= true;
    return r;
  }

  /** The zones that may contain a point, in feed order. */
  private zonesNear(lat: number, lon: number): CellZone[] {
    const row = Math.floor(lat / SMALL_DEG);
    const col = Math.floor(lon / SMALL_DEG);
    const key = row * 1e6 + col;
    const known = this.small.get(key);
    if (known) return known;
    // (counted from the small cell: at a border, rounding could name the next one)
    const per = Math.round(MIDDLE_DEG / SMALL_DEG);
    const [mRow, mCol] = [Math.floor(row / per), Math.floor(col / per)];
    const mKey = mRow * 1e6 + mCol;
    let around = this.middle.get(mKey);
    if (!around) {
      around = this.middleZones(boxOf(mRow, mCol, MIDDLE_DEG, 2e-9));
      this.remember(this.middle, mKey, around);
    }
    const zones = within(around, boxOf(row, col, SMALL_DEG, 1e-9), false);
    this.remember(this.small, key, zones);
    return zones;
  }

  private middleZones(box: BBox): CellZone[] {
    const ids = new Set(this.large);
    for (const y of [box[1], box[3]])
      for (const x of [box[0], box[2]]) {
        const key = cellKey(Math.floor(y / CELL_DEG), Math.floor(x / CELL_DEG));
        for (const i of this.cells.get(key) ?? []) ids.add(i);
      }
    const zones = [...ids]
      .sort((a, b) => a - b)
      .map((i) => {
        const zone = this.zones[i] as GeofencingZone;
        return { zone, polygons: zone.geometry.polygons.map((polygon) => ({ polygon })) };
      });
    return within(zones, box, true);
  }

  private remember(cells: Map<number, CellZone[]>, key: number, zones: CellZone[]): void {
    let n = 0;
    for (const { polygons } of zones)
      if (polygons === "all") n++;
      else for (const c of polygons) n += 1 + (c.lines?.length ?? 0);
    // (nothing a real feed has: such a cell is made each time)
    if (n > MAX_SMALL_ENTRIES) return;
    if (this.small.size >= MAX_SMALL_CELLS || this.smallEntries + n > MAX_SMALL_ENTRIES) {
      this.middle.clear();
      this.small.clear();
      this.smallEntries = 0;
    }
    cells.set(key, zones);
    this.smallEntries += n;
  }

  /** A city-wide riding area (even one allowing returns) is not a designated
   * parking pin. Bleeper lists a broad permission before the actual pins.
   * Require both and never override a prohibition with a smaller zone. */
  permitsRack(lat: number, lon: number, type: string): boolean {
    let pin = false;
    for (const { zone, polygons } of this.zonesNear(lat, lon)) {
      if (polygons !== "all" && !polygons.some((c) => polygonContains(c.polygon, lat, lon)))
        continue;
      const rule = zone.rules.find((r) => ruleApplies(r, type));
      if (!rule) continue;
      const [x, y, X, Y] = zone.geometry.bbox;
      if (!rule.rideEndAllowed || !rule.rideThroughAllowed || rule.stationParking) return false;
      if (distanceLonLatM(x, y, X, Y) <= 100) pin = true;
    }
    return pin;
  }

  /** Restrictions at a point for a vehicle type. */
  at(lat: number, lon: number, vehicleTypeId: string, stationParking: boolean): Restrictions {
    const r = this.defaults(vehicleTypeId, stationParking);
    // (no place on earth has a cell of its own beyond these)
    if (!this.zones.length || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return r;
    for (const { zone, polygons } of this.zonesNear(lat, lon)) {
      if (polygons !== "all" && !polygons.some((c) => polygonContains(c.polygon, lat, lon)))
        continue;
      for (const rule of zone.rules) {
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

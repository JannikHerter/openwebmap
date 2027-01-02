import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { boxAround, distanceM, type LatLon, metresPerDegLon, projectOnSegment } from "./geo.ts";
import type { Motis } from "./motis.ts";
import type { Valhalla } from "./valhalla.ts";

/**
 * Airports: search knows one point of each, the middle of its area, which is mostly on the
 * airfield. No public way leads there, so a plan to it found no stop, or one at a staff gate.
 * Whoever picks an airport wants its terminal: a plan to (or from) exactly that point goes to a
 * terminal of it instead. Any other point in an airport stays as it is (a pin at the cargo gate,
 * one's own position). The outlines are those of "At this place" (scripts/data/build-venues.sh).
 * docs/data-sources/transit.md#airports
 */

export interface Terminal {
  name?: string;
  /** The middle of its building. */
  at: LatLon;
  /** The building's walls (the outer rings). */
  walls: Ring[];
}

/** Where a plan to a terminal goes. */
export interface Door extends LatLon {
  name?: string;
}

interface Airport {
  at: LatLon;
  /** The main one first. */
  terminals: Terminal[];
}

export interface DoorDeps {
  motis: Pick<Motis, "stopsNear">;
  valhalla: Pick<Valhalla, "expansion" | "walkSpeed">;
}

type Ring = Array<[lon: number, lat: number]>;
/** Outer ring first, then its holes. */
type Polygon = Ring[];

interface Outline {
  id: string;
  name?: string;
  polygons: Polygon[];
  /** [south, west, north, east] */
  box: [number, number, number, number];
}

/**
 * How far from the search's point a place may be to be the airport itself. The two are the same
 * to the centimetre unless the outline was changed between the two builds.
 */
const SAME_M = 30;
/** Some airports' outlines leave out the terminal: it belongs to one this close to its middle. */
const BESIDE_M = 500;
/** Smaller than this share of the main terminal: general aviation, VIPs, a gate's hut. */
const MIN_SHARE = 0.25;
/** Tried at most, one plan each while they find nothing. */
const MAX_TERMINALS = 4;
/** Stops this close to a terminal are its own. */
const AT_TERMINAL_M = 300;
/** Sides of a building looked at, and how far apart they are at least. */
const MAX_SIDES = 3;
const SIDES_APART_M = 100;
/** Walks to a terminal's own stops, and to the nearest others where none of those is in reach. */
const OWN_WALK_S = 15 * 60;
const FAR_WALK_S = 45 * 60;
/** Stops farther away than that looked at, the nearest ones. */
const FAR_STOPS = 5;
/** A walk this much longer than twice the straight line leads round the airfield. */
const DETOUR_S = 5 * 60;

/**
 * Parts behind security that OSM maps as terminals too, a pier often larger than the hall: tried
 * last. "Terminal 1 Flugsteig B" isn't one of them: where a terminal is only mapped in parts,
 * that is the terminal.
 */
const AIRSIDE =
  /\b(piers?|pir|flugsteig|satellite?|satellit|gates?|connector|link|concourse|jetée|dock|finger|boarding area)\b/i;
const NUMBERED = /\bterminal \S{1,3}(\s|$)/i;
const airside = (name = "") => AIRSIDE.test(name) && !NUMBERED.test(name);

export class Airports {
  private readonly list: Airport[];
  /** Asked once: stops and streets only change with a new import, after which this starts anew. */
  private readonly doors = new Map<Airport, Promise<Door[]>>();

  constructor(list: Airport[] = []) {
    this.list = list;
  }

  get size(): number {
    return this.list.length;
  }

  private airportAt(p: LatLon): Airport | undefined {
    let best: Airport | undefined;
    let bestM = SAME_M;
    for (const a of this.list) {
      if (Math.abs(a.at.lat - p.lat) > 0.001) continue;
      const d = distanceM(a.at, p);
      if (d <= bestM) {
        best = a;
        bestM = d;
      }
    }
    return best;
  }

  /** The terminals of the airport whose point this is, the main one first. None: no airport's. */
  terminalsAt(p: LatLon): Terminal[] {
    return this.airportAt(p)?.terminals ?? [];
  }

  /**
   * Where to go for the airport whose point this is: the terminals with a stop in reach, the main
   * one first. Undefined: no airport's point.
   */
  doorsAt(deps: DoorDeps, p: LatLon): Promise<Door[]> | undefined {
    const airport = this.airportAt(p);
    if (!airport) return undefined;
    let doors = this.doors.get(airport);
    if (!doors) {
      doors = Promise.all(airport.terminals.map((t) => doorOf(deps, t))).then((all) => {
        const found = all.filter((d) => d !== undefined);
        // (`sort` keeps the order otherwise)
        found.sort((a, b) => Number(b.served) - Number(a.served));
        return found.map(({ door }) => door);
      });
      doors.catch(() => this.doors.delete(airport));
      this.doors.set(airport, doors);
    }
    return doors;
  }

  /** Reads the venues' outlines (one GeoJSON polygon per line); missing or unreadable: none. */
  static async load(file: string): Promise<Airports> {
    const airports = new Map<string, Outline>();
    const terminals = new Map<string, Outline>();
    try {
      // (90 MB, of which airports are a tenth: the others are not even parsed)
      for await (const line of createInterface({ input: createReadStream(file) })) {
        if (!line.includes('"aeroway"')) continue;
        const o = outlineOf(line);
        // the region's extract joins several countries': border objects come twice
        if (o) (o.kind === "aerodrome" ? airports : terminals).set(o.outline.id, o.outline);
      }
    } catch {
      return new Airports();
    }
    return new Airports(join([...airports.values()], [...terminals.values()]));
  }
}

function outlineOf(line: string): { kind: "aerodrome" | "terminal"; outline: Outline } | undefined {
  try {
    const { properties: tags, geometry } = JSON.parse(line) as {
      properties: Record<string, string | number>;
      geometry: { type: string; coordinates: Polygon | Polygon[] };
    };
    const kind = tags.aeroway;
    if (kind !== "aerodrome" && kind !== "terminal") return undefined;
    const polygons = (
      geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates
    ) as Polygon[];
    const box: Outline["box"] = [90, 180, -90, -180];
    for (const [outer] of polygons)
      for (const [lon, lat] of outer as Ring) {
        box[0] = Math.min(box[0], lat);
        box[1] = Math.min(box[1], lon);
        box[2] = Math.max(box[2], lat);
        box[3] = Math.max(box[3], lon);
      }
    const name = typeof tags.name === "string" ? { name: tags.name } : {};
    return { kind, outline: { id: `${tags["@type"]}${tags["@id"]}`, ...name, polygons, box } };
  } catch {
    return undefined;
  }
}

/** Each airport with its terminals; those without one are left out. */
function join(airports: Outline[], terminals: Outline[]): Airport[] {
  const of = new Map<Outline, Outline[]>();
  for (const t of terminals) {
    const p = { lat: (t.box[0] + t.box[2]) / 2, lon: (t.box[1] + t.box[3]) / 2 };
    const [south, west, north, east] = boxAround(p, BESIDE_M);
    const near = airports.filter(
      ({ box }) => box[0] <= north && box[2] >= south && box[1] <= east && box[3] >= west,
    );
    let own = near.filter((a) => contains(a, p));
    if (!own.length) {
      const [beside] = near
        .map((a) => ({
          a,
          m: onWalls(
            a.polygons.map(([outer]) => outer as Ring),
            p,
          ).m,
        }))
        .filter(({ m }) => m <= BESIDE_M)
        .sort((a, b) => a.m - b.m);
      own = beside ? [beside.a] : [];
    }
    for (const a of own) of.set(a, [...(of.get(a) ?? []), t]);
  }
  const out: Airport[] = [];
  for (const [a, own] of of) {
    const at = pointInside(a.polygons);
    const sized = own
      .map((t) => ({ t, area: areaM2(t), last: airside(t.name) }))
      .sort((x, y) => Number(x.last) - Number(y.last) || y.area - x.area);
    const main = sized[0]?.area ?? 0;
    const list = sized
      .filter((s) => s.area >= MIN_SHARE * main)
      .slice(0, MAX_TERMINALS)
      .flatMap(({ t }) => {
        const p = pointInside(t.polygons);
        const walls = t.polygons.map(([outer]) => outer as Ring);
        return p ? [{ at: p, walls, ...(t.name ? { name: t.name } : {}) }] : [];
      });
    if (at && list.length) out.push({ at, terminals: list });
  }
  return out;
}

/** Where the rings cross a parallel, from west to east (even-odd rule). */
function crossings(polygon: Polygon, lat: number): number[] {
  const out: number[] = [];
  for (const ring of polygon)
    for (let i = 1; i < ring.length; i++) {
      const [x0, y0] = ring[i - 1] as Ring[number];
      const [x1, y1] = ring[i] as Ring[number];
      if (y0 > lat !== y1 > lat) out.push(x0 + ((lat - y0) / (y1 - y0)) * (x1 - x0));
    }
  return out.sort((a, b) => a - b);
}

const inside = (polygon: Polygon, p: LatLon) =>
  crossings(polygon, p.lat).filter((x) => x > p.lon).length % 2 === 1;
const contains = (o: Outline, p: LatLon) => o.polygons.some((polygon) => inside(polygon, p));

/** The point of the walls closest to `p`; `p` itself if it is inside (a station below the hall). */
function onWalls(walls: Ring[], p: LatLon): { at: LatLon; m: number } {
  if (walls.some((ring) => inside([ring], p))) return { at: { lat: p.lat, lon: p.lon }, m: 0 };
  const kx = metresPerDegLon(p.lat);
  let best = { at: p, m: Number.POSITIVE_INFINITY };
  for (const ring of walls)
    for (let i = 1; i < ring.length; i++) {
      const [lon0, lat0] = ring[i - 1] as Ring[number];
      const [lon1, lat1] = ring[i] as Ring[number];
      const { t, distM } = projectOnSegment(p.lat, p.lon, lat0, lon0, lat1, lon1, kx);
      if (distM < best.m)
        best = { at: { lat: lat0 + t * (lat1 - lat0), lon: lon0 + t * (lon1 - lon0) }, m: distM };
    }
  return best;
}

/**
 * The side of a terminal that people come in at: the one its stops are the shortest walk from.
 * From the middle of the building the nearest way is often one behind security, with no way out
 * or one round the airfield. Not `served`: that is so on every side, as at a pier, or no stop is
 * at the building, as at a terminal no longer in use. Undefined: no stop in reach.
 */
async function doorOf(
  deps: DoorDeps,
  { name, at, walls }: Terminal,
): Promise<{ door: Door; served: boolean } | undefined> {
  const { motis, valhalla } = deps;
  const near = (await motis.stopsNear(at, FAR_WALK_S * valhalla.walkSpeed))
    .map((stop) => ({ stop, ...onWalls(walls, stop) }))
    .sort((a, b) => a.m - b.m);
  const own = near.filter(({ m }) => m <= AT_TERMINAL_M);
  const beside = await bestSide(deps, at, own, OWN_WALK_S);
  const best =
    beside ?? (await bestSide(deps, at, near.slice(own.length).slice(0, FAR_STOPS), FAR_WALK_S));
  if (!best) return undefined;
  const door = { lat: best.p.lat, lon: best.p.lon, ...(name ? { name } : {}) };
  return { door, served: !!beside?.direct };
}

/** The side with the shortest walks to these stops; `at`: the middle of the building. */
async function bestSide(
  { valhalla }: DoorDeps,
  at: LatLon,
  stops: Array<{ stop: LatLon; at: LatLon }>,
  maxS: number,
): Promise<{ p: LatLon; direct: boolean } | undefined> {
  if (!stops.length) return undefined;
  // the points of the walls closest to a stop, those that all the stops are closest to first
  const sums = new Map(
    stops.map((s) => [s.at, stops.reduce((sum, { stop }) => sum + distanceM(s.at, stop), 0)]),
  );
  const sides: LatLon[] = [];
  for (const [p] of [...sums].sort((a, b) => a[1] - b[1]))
    if (sides.length < MAX_SIDES && sides.every((q) => distanceM(p, q) >= SIDES_APART_M))
      sides.push(p);
  const walked = await Promise.all(
    [...sides, at].map(async (p) => {
      const tree = await valhalla.expansion(p, "pedestrian", maxS);
      const walks = stops.map(({ stop }) => ({
        s: Math.min(maxS, tree?.snap(stop.lat, stop.lon)?.timeS ?? maxS),
        straightS: distanceM(p, stop) / valhalla.walkSpeed,
      }));
      return {
        p,
        sum: walks.reduce((sum, { s }) => sum + s, 0),
        reached: walks.some(({ s }) => s < maxS),
        direct: walks.some(({ s, straightS }) => s < DETOUR_S + 2 * straightS),
      };
    }),
  );
  return walked.filter((w) => w.reached).sort((a, b) => a.sum - b.sum)[0];
}

/**
 * The point search has for an area: Nominatim's (whose data Photon's dumps are) is PostGIS'
 * ST_PointOnSurface. That is the middle of the widest part of a parallel inside the area, the
 * parallel halfway between the two corners next above and below the middle of its height.
 */
export function pointInside(polygons: Polygon[]): LatLon | undefined {
  let best: LatLon | undefined;
  let widest = 0;
  for (const polygon of polygons) {
    const lats = polygon.flat().map(([, lat]) => lat);
    const outer = (polygon[0] ?? []).map(([, lat]) => lat);
    // (no spread: an outline can have more corners than a call takes arguments)
    let low = outer.reduce((a, b) => Math.min(a, b), 90);
    let high = outer.reduce((a, b) => Math.max(a, b), -90);
    const middle = (low + high) / 2;
    for (const lat of lats)
      if (lat <= middle) low = Math.max(low, lat);
      else high = Math.min(high, lat);
    const lat = (low + high) / 2;
    const xs = crossings(polygon, lat);
    for (let i = 1; i < xs.length; i += 2) {
      const [a, b] = [xs[i - 1] as number, xs[i] as number];
      if (b - a <= widest) continue;
      widest = b - a;
      best = { lat, lon: (a + b) / 2 };
    }
  }
  return best;
}

/** Roughly, to compare terminals: planar at the outline's latitude. */
function areaM2({ polygons, box }: Outline): number {
  const [south, west] = box;
  const kx = metresPerDegLon(south);
  const ring = (r: Ring) => {
    let sum = 0;
    for (let i = 1; i < r.length; i++) {
      const [x0, y0] = r[i - 1] as Ring[number];
      const [x1, y1] = r[i] as Ring[number];
      sum += (x0 - west) * (y1 - south) - (x1 - west) * (y0 - south);
    }
    return (Math.abs(sum) / 2) * kx * 110_574;
  };
  return polygons.reduce(
    (all, [outer, ...holes]) =>
      all + ring(outer as Ring) - holes.reduce((sum, h) => sum + ring(h), 0),
    0,
  );
}

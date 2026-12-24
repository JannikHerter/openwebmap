import { distanceLonLatM } from "@openwebmap/shared/geo";
import type { Place } from "./facts.ts";
import { kindsOf } from "./places.ts";

/**
 * How near a place is to the traffic one hears: OSM has no tag for quiet, but it has every road
 * and railway. The build writes the answer into a tag of our own (scripts/build-store.ts), for
 * places where the street is what makes them loud: a park or a hotel, not a café's room. Pure.
 */

/** "road 45": 45 m from a road that is too close. "clear": none is near. "some": in between. */
export const TRAFFIC = "owm:traffic";

/** Closer than the first it is beside it, farther than the second one hardly hears it, in metres. */
const REACH: Record<string, [beside: number, away: number]> = {
  motorway: [150, 500],
  trunk: [150, 500],
  primary: [50, 200],
  secondary: [30, 120],
  tertiary: [15, 60],
  rail: [60, 300],
  narrow_gauge: [30, 120],
  light_rail: [30, 120],
  tram: [20, 60],
  subway: [20, 60],
};
const FARTHEST = 500;

const HEARS_IT =
  /^(leisure=(park|garden|nature_reserve|playground|picnic_table|dog_park|bathing_place|swimming_area)|natural=beach|amenity=(bench|biergarten|shelter)|tourism=(viewpoint|picnic_site|camp_site|caravan_site|hotel|hostel|guest_house|apartment|chalet|alpine_hut|wilderness_hut))$/;

export interface Way {
  geometry: { type: string; coordinates: Array<[number, number]> };
  properties: Record<string, string>;
}

const CELL = 0.005;
const M_PER_DEG = 111_320;

interface Segment {
  a: [number, number];
  b: [number, number];
  reach: [number, number];
  rail: boolean;
}

export class Traffic {
  private readonly cells = new Map<string, Segment[]>();
  private readonly area: [number, number, number, number];

  /** `area`: where the roads are complete. */
  constructor(area: [number, number, number, number]) {
    this.area = area;
  }

  add({ geometry, properties: t }: Way) {
    const kind = (t.highway ?? t.railway ?? "").replace(/_link$/, "");
    const reach = REACH[kind];
    if (!reach || geometry.type !== "LineString") return;
    if ((t.tunnel && t.tunnel !== "no") || t.covered === "yes") return;
    const line = geometry.coordinates;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1] as [number, number], line[i] as [number, number]];
      const segment = { a, b, reach, rail: !t.highway };
      const [x0, x1] = [a[0], b[0]].sort((p, q) => p - q).map((v) => Math.floor(v / CELL));
      const [y0, y1] = [a[1], b[1]].sort((p, q) => p - q).map((v) => Math.floor(v / CELL));
      for (let x = x0 as number; x <= (x1 as number); x++)
        for (let y = y0 as number; y <= (y1 as number); y++) {
          const key = `${x} ${y}`;
          const cell = this.cells.get(key);
          if (cell) cell.push(segment);
          else this.cells.set(key, [segment]);
        }
    }
  }

  /** What to write into `TRAFFIC`; undefined where it doesn't matter or nobody can tell. */
  near(place: Place): string | undefined {
    if (!kindsOf(place.tags).some((k) => HEARS_IT.test(k))) return undefined;
    const middle = this.at(place.lon, place.lat);
    const { edge = [] } = place;
    if (middle !== "clear" || !edge.length) return middle;
    // a motorway through a big park is far from its middle, but it crosses the edge somewhere
    const between = gapOf(edge) / 2;
    return edge.every(([x, y]) => this.at(x, y, between) === "clear") ? "clear" : "some";
  }

  /** The same for a point; `more`: metres that every road is heard farther. */
  private at(lon: number, lat: number, more = 0): string | undefined {
    const far = FARTHEST + more;
    const mx = M_PER_DEG * Math.cos((lat * Math.PI) / 180);
    const [w, s, e, n] = this.area;
    if (Math.min((lon - w) * mx, (e - lon) * mx) < far) return undefined;
    if (Math.min(lat - s, n - lat) * M_PER_DEG < far) return undefined;
    const [dx, dy] = [far / mx, far / M_PER_DEG];
    const seen = new Set<Segment>();
    let beside: { m: number; rail: boolean } | undefined;
    let clear = true;
    for (let x = Math.floor((lon - dx) / CELL); x <= Math.floor((lon + dx) / CELL); x++)
      for (let y = Math.floor((lat - dy) / CELL); y <= Math.floor((lat + dy) / CELL); y++)
        for (const segment of this.cells.get(`${x} ${y}`) ?? []) {
          if (seen.has(segment)) continue;
          seen.add(segment);
          const { a, b, reach, rail } = segment;
          const m = toSegment(
            [(a[0] - lon) * mx, (a[1] - lat) * M_PER_DEG],
            [(b[0] - lon) * mx, (b[1] - lat) * M_PER_DEG],
          );
          if (m <= reach[1] + more) clear = false;
          if (m <= reach[0] && (!beside || m < beside.m)) beside = { m, rail };
        }
    if (beside) return `${beside.rail ? "rail" : "road"} ${Math.round(beside.m)}`;
    return clear ? "clear" : "some";
  }
}

/** How far apart the points of an edge are, most of them. */
function gapOf(edge: Array<[number, number]>): number {
  const gaps = edge
    .slice(1)
    .map(([x, y], i) => distanceLonLatM(...(edge[i] as [number, number]), x, y))
    .sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)] ?? 0;
}

/** From the origin to the line between two points. */
function toSegment(a: [number, number], b: [number, number]): number {
  const [x, y] = [b[0] - a[0], b[1] - a[1]];
  const length = x * x + y * y;
  const t = length ? Math.min(1, Math.max(0, -(a[0] * x + a[1] * y) / length)) : 0;
  return Math.hypot(a[0] + t * x, a[1] + t * y);
}

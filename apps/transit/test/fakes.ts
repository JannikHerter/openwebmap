import { encodePolyline } from "@openwebmap/shared/polyline";
import { distanceM, type LatLon } from "../src/geo.ts";
import type { Departure, Motis, MotisPlan, MotisStop, PlanOffset } from "../src/motis.ts";
import { type ExpansionGeoJson, ExpansionTree } from "../src/tree.ts";
import { type Costing, Valhalla } from "../src/valhalla.ts";

/**
 * A "star" network: one straight edge from the origin to each point (travelled the other
 * way in a reverse tree), at `speed`. Snapping a point gives distance/speed.
 */
export function starGeoJson(origin: LatLon, points: LatLon[], speed: number): ExpansionGeoJson {
  return {
    features: points.map((p, i) => {
      const d = distanceM(origin, p);
      // Valhalla lists geometry away from the origin in both directions
      const a = origin;
      const b = p;
      return {
        geometry: {
          coordinates: [
            [a.lon, a.lat],
            [b.lon, b.lat],
          ],
        },
        // pred: an id that is not in the tree, i.e. the edge starts (ends) at the origin
        properties: {
          duration: d / speed,
          distance: d,
          edge_id: 1000 + i,
          pred_edge_id: 70368744177663,
        },
      };
    }),
  };
}

export const star = (origin: LatLon, points: LatLon[], speed: number, reverse = false) =>
  new ExpansionTree(starGeoJson(origin, points, speed), origin, reverse, 1.2);

const SPEED: Record<Costing, number> = { pedestrian: 1.2, wheelchair: 1.2, bicycle: 4.2, auto: 10 };

/** A Valhalla whose trees are stars to `points` (only those within the time limit). */
export class FakeValhalla extends Valhalla {
  readonly points: LatLon[];
  calls: string[] = [];
  constructor(points: LatLon[]) {
    super({ baseUrl: "http://fake", walkSpeed: 1.2, bikeSpeed: 4.2 });
    this.points = points;
  }
  override async status(): Promise<{ tileset_last_modified?: number; version?: string }> {
    return { tileset_last_modified: 1, version: "fake" };
  }
  override async placements() {
    return [false];
  }
  override async expansion(origin: LatLon, costing: Costing, maxSeconds: number, reverse = false) {
    this.calls.push(`expansion ${costing} ${reverse ? "rev" : "fwd"}`);
    const speed = SPEED[costing];
    const pts = this.points.filter(
      (p) => distanceM(origin, p) / speed <= maxSeconds && distanceM(origin, p) > 0,
    );
    return star(origin, pts, speed, reverse);
  }
  override async route(from: LatLon, to: LatLon, costing: Costing) {
    this.calls.push(`route ${costing}`);
    const d = distanceM(from, to);
    // a straight line through the middle, like Valhalla's polyline6 ([lon, lat] for the encoder)
    const mid: [number, number] = [(from.lon + to.lon) / 2, (from.lat + to.lat) / 2];
    return { timeS: d / SPEED[costing], distM: d, shape: encodePolyline([mid], 6) };
  }
  /** Walks (polylines) that have steps on them; `stepsEverywhere`: all of them. */
  steps = new Set<string>();
  stepsEverywhere = false;
  override async stepsOn(polyline: string) {
    this.calls.push("stepsOn");
    return this.stepsEverywhere || this.steps.has(polyline) ? [{ lat: 0, lon: 0 }] : [];
  }
  /** No way round steps, unless a test says otherwise. */
  override async routeAvoiding() {
    this.calls.push("routeAvoiding");
    return undefined;
  }
  override async matrix(sources: LatLon[], targets: LatLon[], costing: Costing) {
    this.calls.push(`matrix ${costing}`);
    return sources.map((s) =>
      targets.map((t) => ({ timeS: distanceM(s, t) / SPEED[costing], distM: distanceM(s, t) })),
    );
  }
}

/** A MOTIS that knows some stops and records the plan request. */
export class FakeMotis {
  readonly stops: MotisStop[];
  lastPlan?: { query: URLSearchParams; from: PlanOffset[]; to: PlanOffset[] };
  answer: (from: PlanOffset[], to: PlanOffset[]) => MotisPlan;
  constructor(stops: MotisStop[], answer: (from: PlanOffset[], to: PlanOffset[]) => MotisPlan) {
    this.stops = stops;
    this.answer = answer;
  }
  async stopsNear(p: LatLon, radiusM: number) {
    return this.stops.filter((s) => distanceM(p, s) <= radiusM);
  }
  async plan(query: URLSearchParams, from: PlanOffset[], to: PlanOffset[]) {
    this.lastPlan = { query, from, to };
    return this.answer(from, to);
  }
  departures(query: URLSearchParams, departures: Departure[], to: PlanOffset[]) {
    return Promise.all(
      departures.map(async (d) => (await this.plan(query, d.fromOffsets, to)).itineraries),
    );
  }
  asMotis(): Motis {
    return this as unknown as Motis;
  }
}

/** A point `m` metres north / east of `p`. */
export function offset(p: LatLon, northM: number, eastM: number): LatLon {
  return {
    lat: p.lat + northM / 110_574,
    lon: p.lon + eastM / (111_320 * Math.cos((p.lat * Math.PI) / 180)),
  };
}

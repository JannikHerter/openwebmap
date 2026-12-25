import { decodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it, vi } from "vitest";
import { distanceM, type LngLat } from "../lib/geo.ts";
import {
  compare,
  exclusionSpots,
  MAX_ROUTES,
  maxAlternativeTimeS,
  minOwnM,
  pickAlternatives,
  prepare,
  progress,
  type RouteGeometry,
  rejection,
  reweighed,
  routeIndex,
} from "./alternatives.ts";
import fixture from "./fixtures/alternatives-geisingen-reutlingen.json" with { type: "json" };
import muenster from "./fixtures/alternatives-muenster-bicycle.json" with { type: "json" };

/** Metres per degree of longitude. */
const lonM = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);
/** … at 48° N (the synthetic routes lie there). */
const LON_M = lonM(48);
const LAT_M = 110_540;

/** A point `x` km east and `y` km north of 9° E, 48° N. */
const km = (x: number, y: number): LngLat => [9 + (x * 1000) / LON_M, 48 + (y * 1000) / LAT_M];

/**
 * A route through the given points at `kmh`, one maneuver per segment (or as `highway` says).
 */
function route(points: LngLat[], kmh = 60, highway: (i: number) => boolean = () => false) {
  const maneuvers: RouteGeometry["maneuvers"] = [];
  let lengthM = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const len = distanceM(points[i] as LngLat, points[i + 1] as LngLat);
    lengthM += len;
    maneuvers.push({
      type: i === 0 ? 1 : 10,
      beginShapeIndex: i,
      endShapeIndex: i + 1,
      lengthM: len,
      timeS: len / (kmh / 3.6),
      ...(highway(i) ? { highway: true } : {}),
    });
  }
  maneuvers.push({
    type: 4,
    beginShapeIndex: points.length - 1,
    endShapeIndex: points.length - 1,
    lengthM: 0,
    timeS: 0,
  });
  const timeS = maneuvers.reduce((s, m) => s + m.timeS, 0);
  return { shape: points, lengthM, timeS, maneuvers };
}

/** 20 km due east. */
const straight = route([km(0, 0), km(5, 0), km(10, 0), km(15, 0), km(20, 0)]);
/** The same, but 2 km north of it between km 6 and km 14. */
const around = route([km(0, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)]);

interface Trip {
  legs: Array<{
    shape: string;
    maneuvers: Array<{
      type: number;
      begin_shape_index: number;
      end_shape_index: number;
      time: number;
      length: number;
      highway?: boolean;
    }>;
  }>;
  summary: { time: number; length: number };
}

/** A route of a recorded Valhalla answer. */
function fromTrip(trip: Trip): RouteGeometry {
  const leg = trip.legs[0];
  if (!leg) throw new Error("no leg");
  return {
    shape: decodePolyline(leg.shape, 6),
    lengthM: trip.summary.length * 1000,
    timeS: trip.summary.time,
    maneuvers: leg.maneuvers.map((m) => ({
      type: m.type,
      beginShapeIndex: m.begin_shape_index,
      endShapeIndex: m.end_shape_index,
      timeS: m.time,
      lengthM: m.length * 1000,
      ...(m.highway ? { highway: true } : {}),
    })),
  };
}

describe("routeIndex", () => {
  it("keeps the first match on a road used twice and includes the cutoff", () => {
    const nearest = routeIndex(
      [
        [0, 0],
        [0.01, 0],
        [0, 0],
      ],
      [0, 1000, 2000],
    );
    expect(nearest([0, 20 / LAT_M], 20)).toEqual({ distanceM: 20, alongM: 0 });
    expect(nearest([0, 20.01 / LAT_M], 20)).toBeUndefined();
  });

  it("files a long ferry only in the cells it runs through, not in all around it", () => {
    const set = vi.spyOn(Map.prototype, "set");
    // 300 km: 800 + 960 cells, in a box of 768,000
    const nearest = routeIndex([km(0, 0), km(200, 240)], [0, 300_000]);
    const filed = set.mock.calls.length;
    set.mockRestore();
    expect(filed).toBeLessThan(2_000);
    // every kilometre is found where the route draws it (straight in longitude and latitude),
    // and nothing 100 m beside it
    const [a, b] = [km(0, 0), km(200, 240)];
    for (let i = 0; i <= 300; i++) {
      const lat = a[1] + ((b[1] - a[1]) * i) / 300;
      const lon = a[0] + ((b[0] - a[0]) * i) / 300;
      const at = (east: number): LngLat => [lon + east / lonM(lat), lat];
      expect(nearest(at(0))?.alongM).toBeCloseTo(i * 1000, 0);
      expect(nearest(at(100))).toBeUndefined();
    }
  });
});

describe("progress", () => {
  it("spreads each maneuver's time over its length", () => {
    const r = route([km(0, 0), km(1, 0), km(3, 0)], 36); // 10 m/s
    const { metres, seconds } = progress(r);
    expect(metres[2]).toBeCloseTo(3000, -1);
    expect(seconds[1]).toBeCloseTo(100, 0);
    expect(seconds[2]).toBeCloseTo(300, 0);
  });
});

describe("limits", () => {
  it("allows 25 % more time, and two minutes on short trips", () => {
    expect(maxAlternativeTimeS(3600)).toBe(4500);
    expect(maxAlternativeTimeS(300)).toBe(420);
  });

  it("asks 15 % of the route as road of its own, between 1 and 10 km", () => {
    expect(minOwnM(40_000)).toBe(6_000);
    expect(minOwnM(3_000)).toBe(1_000);
    expect(minOwnM(800_000)).toBe(10_000);
  });

  it("asks less of a bike route and a fifth of a walk, 300 m to 2 km", () => {
    expect(minOwnM(40_000, "bicycle")).toBe(6_000);
    expect(minOwnM(3_000, "bicycle")).toBe(500);
    expect(minOwnM(3_000, "pedestrian")).toBe(600);
    expect(minOwnM(1_000, "pedestrian")).toBe(300);
    expect(minOwnM(30_000, "pedestrian")).toBe(2_000);
  });
});

describe("rejection on foot", () => {
  /** A 3 km walk east, and one a block north (100 m) between 1 km and 1.6 km: 800 m its own. */
  const walk = route([km(0, 0), km(1, 0), km(1.6, 0), km(3, 0)], 5);
  const block = route([km(0, 0), km(1, 0), km(1, 0.1), km(1.6, 0.1), km(1.6, 0), km(3, 0)], 5);

  it("offers another street for a fifth of the walk, which by car would be too little", () => {
    expect(rejection(prepare(block), [prepare(walk)])).toBe("similar");
    expect(rejection(prepare(block), [prepare(walk)], "pedestrian")).toBeUndefined();
  });

  it("still drops a loop round the spot", () => {
    const loop = route([km(0, 0), km(1, 0), km(1, 0.3), km(1.05, 0.3), km(1.05, 0), km(3, 0)], 5);
    expect(rejection(prepare(loop), [prepare(walk)], "pedestrian")).toBe("detour");
  });
});

describe("compare", () => {
  it("finds no road of its own on the same route", () => {
    expect(compare(prepare(straight), prepare(straight))).toEqual({ ownM: 0, detours: [] });
  });

  it("finds a long, slanted ferry shared, so nearly the same trip is no choice", () => {
    const ferry = route([km(0, 0), km(20, 0), km(200, 240), km(220, 240)]);
    expect(compare(prepare(ferry), prepare(ferry))).toEqual({ ownM: 0, detours: [] });
    // another street for 4 km on the way to the port
    const street = route([
      ...[km(0, 0), km(5, 0), km(5, 1), km(7, 1), km(7, 0)],
      ...[km(20, 0), km(200, 240), km(220, 240)],
    ]);
    expect(Math.abs(compare(prepare(street), prepare(ferry)).ownM - 4_000)).toBeLessThan(50);
    expect(rejection(prepare(street), [prepare(ferry)])).toBe("similar");
  });

  it("finds where a road leaving at a shallow angle parts, not where it is 20 m away", () => {
    // off at 15° at km 10.08 (10,069 m along), back at 15° at km 10.68: still within 20 m of
    // the route for ~75 m after parting, but going another way
    const shallow = route([km(0, 0), km(10.08, 0), km(10.38, 0.0804), km(10.68, 0), km(20, 0)]);
    const parting = prepare(shallow).metres[1] ?? 0;
    const [d] = compare(prepare(shallow), prepare(straight)).detours;
    expect(Math.abs((d?.fromM ?? 0) - parting)).toBeLessThan(12);
  });

  it("measures a stretch on another road, its time and the time it replaces", () => {
    const { ownM, detours } = compare(prepare(around), prepare(straight));
    // 2 + 8 + 2 km apart (less the few metres where the two still lie together)
    expect(ownM).toBeGreaterThan(11_500);
    expect(ownM).toBeLessThan(12_100);
    expect(detours).toHaveLength(1);
    const [d] = detours;
    // 12 km at 60 km/h against the 8 km it replaces
    expect(d?.timeS).toBeCloseTo(720, -1);
    expect(d?.replacedS).toBeCloseTo(480, -1);
  });

  it("sees a road that crosses the other (a bridge) as no rejoin", () => {
    // north of the straight route, then over it at km 10 (on a sample: 16,000 m along, the
    // east-west legs measure 0.2 % longer than their nominal km), south of it, and back onto
    // it at km 16
    const crossing = route([
      km(0, 0),
      km(4, 0),
      km(4, 2.9895),
      km(10, 2.9895),
      km(10, -3),
      km(16, -3),
      km(16, 0),
      km(20, 0),
    ]);
    const { detours } = compare(prepare(crossing), prepare(straight));
    expect(detours).toHaveLength(1);
    expect(detours[0]?.fromM).toBeCloseTo(4_000, -2);
    expect(detours[0]?.toM).toBeCloseTo(28_000, -2);
    expect(detours[0]?.replacedS).toBeCloseTo(12_000 / (60 / 3.6), -1); // 720 s
  });

  it("sees a road that crosses the other at a shallow angle as no rejoin", () => {
    // north of the straight route, then across it at 12° between km 8 and 12 (~190 m within
    // 20 m of it: two samples or more), south of it, and back onto it at km 16
    const shallow = route([
      km(0, 0),
      km(4, 0),
      km(4, 2),
      km(8, 2),
      km(8, 0.425),
      km(12, -0.425),
      km(12, -2),
      km(16, -2),
      km(16, 0),
      km(20, 0),
    ]);
    const { detours } = compare(prepare(shallow), prepare(straight));
    expect(detours).toHaveLength(1);
    expect(detours[0]?.fromM).toBeCloseTo(4_000, -2);
  });

  it("keeps two stretches apart with a short piece of the same road between them", () => {
    // north of it between km 4 and 8, and between km 8.15 and 12: back on it for 150 m
    const twice = route([
      km(0, 0),
      km(4, 0),
      km(4, 1),
      km(8, 1),
      km(8, 0),
      km(8.15, 0),
      km(8.15, 1),
      km(12, 1),
      km(12, 0),
      km(20, 0),
    ]);
    expect(compare(prepare(twice), prepare(straight)).detours).toHaveLength(2);
  });

  it("ignores where two shapes of one road lie a few metres apart", () => {
    // 10 m north for 1 km: a carriageway drawn apart, not another road
    const wobble = route([km(0, 0), km(9, 0), km(9, 0.01), km(10, 0.01), km(10, 0), km(20, 0)]);
    expect(compare(prepare(wobble), prepare(straight)).ownM).toBe(0);
  });
});

describe("rejection", () => {
  const best = prepare(straight);

  it("offers another road for long enough that isn't much slower", () => {
    expect(rejection(prepare(around), [best])).toBeUndefined();
  });

  it("drops a route from or to somewhere else, however quick", () => {
    // 1.2 km from the start: the router took another road there
    const later = route([km(1.2, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)], 90);
    const short = route([km(0, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(18.8, 0)], 90);
    expect(rejection(prepare(later), [best])).toBe("elsewhere");
    expect(rejection(prepare(short), [best])).toBe("elsewhere");
  });

  it("drops a much slower route", () => {
    const slow = route([km(0, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)], 40);
    expect(rejection(prepare(slow), [best])).toBe("slow");
  });

  it("drops a loop round the excluded spot", () => {
    // leaves at km 10, drives 1.5 km north and back, goes on from km 10: 3 km for 0 replaced
    const loop = route([km(0, 0), km(10, 0), km(10.1, 1.5), km(9.9, 1.5), km(10, 0.02), km(20, 0)]);
    expect(rejection(prepare(loop), [best])).toBe("detour");
  });

  it("drops a short exit-and-rejoin too, though it is no road of its own", () => {
    // off the road at km 10 for 40 m out, 40 m along and 40 m back, at 6 km/h (~72 s for ~2 s)
    const fast = route([
      km(0, 0),
      km(10, 0),
      km(10, 0.04),
      km(10.04, 0.04),
      km(10.04, 0),
      km(20, 0),
    ]);
    const maneuvers = fast.maneuvers.map((m, i) =>
      i >= 1 && i <= 3 ? { ...m, timeS: m.lengthM / (6 / 3.6) } : m,
    );
    const exit = { ...fast, maneuvers, timeS: maneuvers.reduce((sum, m) => sum + m.timeS, 0) };
    const { detours } = compare(prepare(exit), prepare(straight));
    expect(detours).toHaveLength(1);
    expect(detours[0]?.ownM).toBeLessThan(150);
    expect(rejection(prepare(exit), [prepare(straight)])).toBe("detour");
  });

  /** `points` with the segments `slow` (indexes) driven at `kmh`. */
  function slowed(points: LngLat[], slow: number[], kmh: number) {
    const fast = route(points);
    const maneuvers = fast.maneuvers.map((m, i) =>
      slow.includes(i) ? { ...m, timeS: m.lengthM / (kmh / 3.6) } : m,
    );
    return { ...fast, maneuvers, timeS: maneuvers.reduce((sum, m) => sum + m.timeS, 0) };
  }

  it("sees a short exit-and-rejoin between two of the regular samples", () => {
    // 25 m out, 10 m along, 25 m back, all between the samples at 10,000 and 10,100 m (the
    // 10.03 km to it measure 10,019 m), at 5 km/h
    const exit = slowed(
      [km(0, 0), km(10.03, 0), km(10.03, 0.025), km(10.04, 0.025), km(10.04, 0), km(20, 0)],
      [1, 2, 3],
      5,
    );
    expect(rejection(prepare(exit), [prepare(straight)])).toBe("detour");
  });

  it("sees a short, shallow loop off the road and back (18°, between two samples)", () => {
    // up at 18° for 30 m and back down: 10 m off at its tip, 10,020–10,080 m along, at
    // 3.6 km/h. At its three corners the direction over 20 m is within 10° of the road's,
    // in the middle of its two pieces it isn't
    const x = 10_020 / 998.88; // km to 10,020 m along at this latitude
    const loop = slowed(
      [km(0, 0), km(x, 0), km(x + 0.03, 0.0097), km(x + 0.06, 0), km(20, 0)],
      [1, 2],
      3.6,
    );
    const { detours } = compare(prepare(loop), prepare(straight));
    expect(detours).toHaveLength(1);
    expect(rejection(prepare(loop), [prepare(straight)])).toBe("detour");
  });

  it("sees a short loop right after a good stretch apart (back on the road for 20 m between)", () => {
    // around the road between km 4 and 8 (6 km for 4: fine), back on it for 20 m, then 40 m
    // out, 40 m along and 40 m back at 6 km/h (~72 s for ~2 s). Joined, the loop's time
    // hides in the good stretch's; each part is checked as well
    const x = 8 + 20 / 998.88; // 20 m after km 8
    const both = slowed(
      [
        km(0, 0),
        km(4, 0),
        km(4, 1),
        km(8, 1),
        km(8, 0),
        km(x, 0),
        km(x, 0.04),
        km(x + 0.04, 0.04),
        km(x + 0.04, 0),
        km(20, 0),
      ],
      [5, 6, 7],
      6,
    );
    const { detours } = compare(prepare(both), prepare(straight));
    expect(detours).toHaveLength(1);
    expect(detours[0]?.parts).toHaveLength(2);
    expect(rejection(prepare(both), [prepare(straight)])).toBe("detour");
    // without the loop it is offered
    const good = route([km(0, 0), km(4, 0), km(4, 1), km(8, 1), km(8, 0), km(20, 0)]);
    expect(rejection(prepare(good), [prepare(straight)])).toBeUndefined();
  });

  it("measures a turn into a side road and back from where it leaves", () => {
    // 18 m into a side road at km 10 and back (within 20 m of the route all the time), slowly
    const stub = slowed([km(0, 0), km(10, 0), km(10, 0.018), km(10, 0), km(20, 0)], [1, 2], 2);
    const { detours } = compare(prepare(stub), prepare(straight));
    expect(detours.reduce((sum, d) => sum + d.ownM, 0)).toBeGreaterThan(30);
    expect(rejection(prepare(stub), [prepare(straight)])).toBe("detour");
  });

  it("drops a choice that drives back along the road for a bit", () => {
    expect(rejection(prepare(around), [prepare(straight)])).toBeUndefined();
    // the same, but turning back for 500 m at km 3 first
    // (a little faster, to stay within the time limit)
    const back = route(
      [km(0, 0), km(3, 0), km(2.5, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)],
      70,
    );
    expect(rejection(prepare(back), [prepare(straight)])).toBe("detour");
  });

  it("drops a detour of more than twice the time of the stretch it replaces", () => {
    // 1 km of the route replaced by 2 + 1 + 2 km
    const far = route([km(0, 0), km(9, 0), km(9, 2), km(10, 2), km(10, 0), km(20, 0)]);
    expect(rejection(prepare(far), [best])).toBe("detour");
  });

  it("drops a route with too little road of its own", () => {
    // 1.4 km apart from the route: less than 15 % of 20 km
    const little = route([km(0, 0), km(9, 0), km(9, 0.2), km(10, 0.2), km(10, 0), km(20, 0)]);
    expect(rejection(prepare(little), [best])).toBe("similar");
  });

  describe("on a long trip", () => {
    // 800 km due east; bumps of the given length, 100 m north of it, at 200, 400 and 600 km
    const long = prepare(route([km(0, 0), km(800, 0)], 100));
    const bumpy = (lengthKm: number) =>
      route(
        [
          km(0, 0),
          ...[200, 400, 600].flatMap((x) => [
            km(x, 0),
            km(x, 0.1),
            km(x + lengthKm, 0.1),
            km(x + lengthKm, 0),
          ]),
          km(800, 0),
        ],
        100,
      );

    it("counts only the road that is really its own (not the samples around it)", () => {
      // three 280 m stretches beside the road: under 1.5 km of its own, not the 10 km asked
      const own = compare(prepare(bumpy(0.28)), long).ownM;
      expect(own).toBeGreaterThan(3 * 280);
      expect(own).toBeLessThan(3 * 500);
      expect(rejection(prepare(bumpy(0.28)), [long])).toBe("similar");
    });

    it("sees a short exit-and-rejoin as a detour", () => {
      // off at km 400, 1 km north and back to km 400.05: 2 km for 50 m
      const loop = route(
        [km(0, 0), km(400, 0), km(400, 1), km(400.05, 1), km(400.05, 0), km(800, 0)],
        100,
      );
      expect(rejection(prepare(loop), [long])).toBe("detour");
    });
  });

  it("compares with every listed route, not only the best", () => {
    const south = route([km(0, 0), km(6, 0), km(6, -2), km(14, -2), km(14, 0), km(20, 0)]);
    expect(rejection(prepare(around), [best, prepare(south)])).toBeUndefined();
    expect(rejection(prepare(around), [best, prepare(around)])).toBe("similar");
  });

  it("measures the time limit from the quickest listed route", () => {
    // the router's best (by cost) is slower than the alternative it gave
    const slowBest = prepare(route([km(0, 0), km(10, 0), km(20, 0)], 40));
    const quick = prepare(
      route([km(0, 0), km(6, 0), km(6, -2), km(14, -2), km(14, 0), km(20, 0)], 90),
    );
    const candidate = prepare(
      route([km(0, 0), km(6, 0), km(6, 2), km(14, 2), km(14, 0), km(20, 0)], 55),
    );
    expect(rejection(candidate, [slowBest])).toBeUndefined();
    expect(rejection(candidate, [slowBest, quick])).toBe("slow");
  });
});

describe("pickAlternatives", () => {
  const south = route([km(0, 0), km(6, 0), km(6, -2), km(14, -2), km(14, 0), km(20, 0)], 58);

  it("keeps the quickest first and drops duplicates", () => {
    expect(pickAlternatives([straight], [south, around, around])).toEqual([around, south]);
  });

  it(`fills the list up to ${MAX_ROUTES} routes`, () => {
    const north3 = route([km(0, 0), km(4, 0), km(4, 3), km(16, 3), km(16, 0), km(20, 0)], 64);
    expect(pickAlternatives([straight, south], [around, north3])).toEqual([around]);
    expect(pickAlternatives([straight, south, around], [north3])).toEqual([]);
  });
});

describe("exclusionSpots", () => {
  it("spreads spots over the middle of the route, in its direction", () => {
    const spots = exclusionSpots(straight);
    expect(spots).toHaveLength(3);
    const xs = spots.map((s) => ((s.lon - 9) * LON_M) / 1000);
    expect(xs[0]).toBeCloseTo(10, 0);
    expect(xs[1]).toBeCloseTo(6, 0);
    expect(xs[2]).toBeCloseTo(14, 0);
    for (const s of spots) {
      expect(s.heading).toBe(90);
      expect(s.heading_tolerance).toBe(45);
    }
  });

  it("moves a spot off the motorway to an ordinary road nearby", () => {
    // motorway from km 2 to km 18, but for a road from km 8 to km 9 (a stretch between two
    // motorways)
    const pts = [km(0, 0), km(2, 0), km(8, 0), km(9, 0), km(18, 0), km(20, 0)];
    const r = route(pts, 100, (i) => i === 1 || i === 3);
    const xs = exclusionSpots(r).map((s) => ((s.lon - 9) * LON_M) / 1000);
    // the middle (km 10) moves to the road, 60 m short of its end (a junction)
    expect(xs[0]).toBeCloseTo(8.94, 1);
  });

  it("uses the motorway when the route has nothing else", () => {
    const r = route([km(0, 0), km(20, 0), km(40, 0)], 120, () => true);
    expect(exclusionSpots(r)).toHaveLength(3);
  });

  it("keeps away from junctions and from the ends", () => {
    // maneuvers every 500 m: all spots lie at least 60 m from them
    const pts = Array.from({ length: 41 }, (_, i) => km(i * 0.5, 0));
    for (const s of exclusionSpots(route(pts))) {
      const x = (s.lon - 9) * LON_M;
      const toJunction = Math.min(x % 500, 500 - (x % 500));
      expect(toJunction).toBeGreaterThanOrEqual(59);
      expect(x).toBeGreaterThan(2_000);
      expect(x).toBeLessThan(18_000);
    }
  });

  it("gives none on a short route", () => {
    expect(exclusionSpots(route([km(0, 0), km(1.5, 0)]))).toEqual([]);
  });

  it("gives a walk of 1.5 km spots, nearer the ends and junctions", () => {
    const pts = Array.from({ length: 16 }, (_, i) => km(i * 0.1, 0));
    const spots = exclusionSpots(route(pts, 5), undefined, "pedestrian");
    expect(spots.length).toBeGreaterThan(0);
    for (const s of spots) {
      const x = (s.lon - 9) * LON_M;
      const toJunction = Math.min(x % 100, 100 - (x % 100));
      expect(toJunction).toBeGreaterThanOrEqual(19);
      expect(x).toBeGreaterThanOrEqual(199);
      expect(x).toBeLessThanOrEqual(1_301);
    }
  });

  it("puts no spot in a roundabout", () => {
    const r = route([km(0, 0), km(9.9, 0), km(10.1, 0), km(20, 0)]);
    const m = r.maneuvers[1];
    if (m) m.type = 26; // enter the roundabout (km 9.9–10.1)
    for (const s of exclusionSpots(r)) {
      const x = ((s.lon - 9) * LON_M) / 1000;
      expect(x < 9.9 || x > 10.1).toBe(true);
    }
  });
});

describe("Geisingen → Reutlingen (recorded)", () => {
  // Valhalla: one route, B 312 over the Honauer Steige. The Holzelfinger Steige (L 387) shares
  // ~80 % of it, more than Valhalla's sharing limit lets through.
  const best = fromTrip(fixture.trip as Trip);
  const holzelfingen = fromTrip(fixture.holzelfingen.trip as Trip);
  const loop = fromTrip(fixture.loop.trip as Trip);
  const trochtelfingen = fromTrip(fixture.trochtelfingen.trip as Trip);

  it("asks with the spots that were recorded", () => {
    expect(exclusionSpots(best)).toEqual([
      ...fixture.trochtelfingen.exclude_locations,
      ...fixture.loop.exclude_locations,
      ...fixture.holzelfingen.exclude_locations,
    ]);
  });

  it("offers the Holzelfinger Steige", () => {
    const own = compare(prepare(holzelfingen), prepare(best)).ownM;
    expect(own).toBeGreaterThan(6_000);
    expect(own).toBeLessThan(9_000);
    expect(rejection(prepare(holzelfingen), [prepare(best)])).toBeUndefined();
  });

  it("drops the way that leaves the B 312 and comes back to almost the same spot", () => {
    expect(rejection(prepare(loop), [prepare(best)])).toBe("detour");
  });

  it("picks the Holzelfinger Steige first, then the way over Trochtelfingen", () => {
    expect(pickAlternatives([best], [trochtelfingen, loop, holzelfingen])).toEqual([
      holzelfingen,
      trochtelfingen,
    ]);
  });
});

describe("Münster Hbf → Schloss by bike (recorded)", () => {
  // Valhalla: one route, along the Promenade. Main roads: over the Ludgeristraße (1.2 km of
  // its own); quiet ways: along the Hafenstraße (0.8 km).
  const best = fromTrip(muenster.trip as Trip);
  const [mainRoads, quiet] = muenster.weighed.map((w) => fromTrip(w.trip as Trip));
  const spotted = muenster.spots.map((s) => fromTrip(s.trip as Trip));

  it("weighs a bike trip twice more, along main roads and quiet ways (walks: paths, streets)", () => {
    expect(muenster.weighed.map((w) => w.weights)).toEqual(reweighed("bicycle"));
    expect(reweighed("pedestrian")).toHaveLength(2);
    expect(reweighed("auto")).toEqual([]);
    // who avoids busy roads isn't offered them, and has the quiet way already
    expect(reweighed("bicycle", true)).toEqual([]);
  });

  it("asks with the spots that were recorded", () => {
    expect(exclusionSpots(best, undefined, "bicycle")).toEqual(
      muenster.spots.flatMap((s) => s.exclude_locations),
    );
  });

  it("offers the way along main roads and the quiet one", () => {
    const picked = pickAlternatives(
      [best],
      [...spotted, quiet, mainRoads] as RouteGeometry[],
      "bicycle",
    );
    expect(picked).toEqual([mainRoads, quiet]);
  });

  it("by the car's limits the quiet way would have too little road of its own", () => {
    expect(rejection(prepare(quiet as RouteGeometry), [prepare(best)])).toBe("similar");
  });
});

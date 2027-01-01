import { expect, test } from "vitest";
import { routeChoices } from "../directions/alternatives.ts";
import type { Maneuver, Route } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import { restOfRoute, wayBack } from "./oldRoute.ts";

/** Metres east along the equator, and north of it. */
const M = 1 / 111_195;
const at = (east: number, north = 0): LngLat => [east * M, north * M];
const place = (name: string, lngLat: LngLat) => ({ id: name, name, lngLat });

const maneuver = (from: number, to: number, more: Partial<Maneuver> = {}): Maneuver => ({
  type: 10,
  instruction: `at vertex ${from}`,
  streetNames: [],
  lengthM: (to - from) * 1000,
  timeS: (to - from) * 100,
  beginShapeIndex: from,
  endShapeIndex: to,
  ...more,
});

/** East for 5 km, a vertex per kilometre, with stops at 2 and 4 km. */
const old: Route = {
  id: "old",
  costing: "auto",
  shape: [0, 1, 2, 3, 4, 5].map((km) => at(km * 1000)),
  maneuvers: [
    maneuver(0, 1, { type: 1 }),
    maneuver(1, 2),
    maneuver(2, 2, { type: 4, stop: 1, instruction: "Stop 1" }),
    maneuver(2, 4, { type: 1 }),
    maneuver(4, 4, { type: 4, stop: 2, instruction: "Stop 2" }),
    maneuver(4, 5, { type: 1 }),
    maneuver(5, 5, { type: 4 }),
  ],
  lengthM: 5000,
  timeS: 500,
  legTimesS: [200, 200, 100],
  mph: [
    [0, 1],
    [2, 4],
  ],
  hasToll: false,
  crossesBorder: false,
  hasHighway: false,
  hasFerry: false,
  via: [],
};

test("the rest of a route begins where the car is", () => {
  const rest = restOfRoute(old, 1500, 0, 700) as Route;
  expect(rest.shape).toHaveLength(5);
  expect(rest.shape[0]?.[0]).toBeCloseTo(at(1500)[0], 6);
  expect(rest.lengthM).toBeCloseTo(3500, 1);
  expect(rest.timeS).toBe(700);
  // half of the piece the car is on, all times twice as long as planned
  expect(
    rest.maneuvers.map((m) => [
      m.beginShapeIndex,
      m.endShapeIndex,
      m.stop,
      Math.round(m.lengthM),
      Math.round(m.timeS),
    ]),
  ).toEqual([
    [0, 1, undefined, 500, 100],
    [1, 1, 1, 0, 0],
    [1, 3, undefined, 2000, 400],
    [3, 3, 2, 0, 0],
    [3, 4, undefined, 1000, 200],
    [4, 4, undefined, 0, 0],
  ]);
  expect(rest.legTimesS?.map((s) => Math.round(s ?? 0))).toEqual([100, 400, 200]);
  expect(rest.mph).toEqual([[1, 3]]);
});

test("a stop that is behind is gone from the rest, and the others are counted anew", () => {
  const rest = restOfRoute(old, 2500, 1, 250) as Route;
  expect(rest.maneuvers.map((m) => m.stop)).toEqual([undefined, 1, undefined, undefined]);
  expect(rest.maneuvers[1]?.instruction).toBe("Stop 1");
  expect(rest.legTimesS?.map((s) => Math.round(s ?? 0))).toEqual([150, 100]);
  // told as reached a little before it
  const near = restOfRoute(old, 1980, 1, 302) as Route;
  expect(near.maneuvers.flatMap((m) => m.stop ?? [])).toEqual([1]);
  expect(restOfRoute(old, 5001, 1, 0)).toBeUndefined();
});

test("the way back is there until the two routes part", () => {
  // from 1500 m on, off the old road at 3000 m
  const faster: Route = {
    ...old,
    id: "faster",
    shape: [at(1500), at(2000), at(3000), at(3000, 800), at(5000)],
    maneuvers: [
      maneuver(0, 1),
      maneuver(1, 1, { type: 4, stop: 1 }),
      maneuver(1, 2),
      maneuver(2, 3),
      maneuver(3, 3, { type: 4, stop: 2 }),
      maneuver(3, 4),
      maneuver(4, 4, { type: 4 }),
    ],
    legTimesS: [50, 200, 100],
    mph: [],
  };
  const waypoints = ["start", "stop", "stop 2", "goal"].map((name, i) => place(name, at(i * 2000)));
  const before = { route: old, waypoints, reached: 0, alongM: 1500, instead: faster.shape };
  const back = (alongM: number, reached = 0, speedMps = 20, route = faster) =>
    wayBack(before, 120, {
      route,
      alongM,
      remainingS: 300,
      reached,
      here: place("here", at(1500 + alongM)),
      speedMps,
    });

  const way = back(100);
  expect(way?.waypoints.map((w) => w?.name)).toEqual(["here", "stop", "stop 2", "goal"]);
  // as much slower as the switch had saved, so the same way isn't taken again at once
  expect(way?.among.map((r) => r.timeS)).toEqual([420, 300]);
  expect(way?.route).toBe(way?.among[0]);
  // also when a stretch of the old route could not be timed: what is left has a time of its own
  const vague = { ...before, route: { ...old, speedIncomplete: true } };
  const now100 = { route: faster, alongM: 100, remainingS: 300, reached: 0, speedMps: 20 };
  const among = wayBack(vague, 120, { ...now100, here: place("here", at(1600)) })?.among ?? [];
  expect(routeChoices(among).fastest).toBe(1);
  // with the stop reached on the way
  expect(back(700, 1)?.waypoints.map((w) => w?.name)).toEqual(["here", "stop 2", "goal"]);
  // the turn-off is 10 s away
  expect(back(1290, 1)).toBeDefined();
  expect(back(1320, 1)).toBeUndefined();
  // the car is on a ramp beside the old road
  const ramp = { ...faster, shape: faster.shape.map(([e, n]): LngLat => [e, n + 8 * M]) };
  const now = { route: ramp, alongM: 100, remainingS: 300, reached: 0, speedMps: 20 };
  const here = place("here", at(1600, 8));
  expect(wayBack({ ...before, instead: ramp.shape }, 120, { ...now, here })).toBeUndefined();
  // rerouted since
  expect(back(100, 0, 20, { ...faster, shape: [...faster.shape] })).toBeUndefined();
});

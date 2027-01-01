import { describe, expect, it } from "vitest";
import type { Route } from "../directions/valhalla.ts";
import { cumulative, type LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import {
  firstSnap,
  passedStops,
  passedStopsOf,
  remainingTime,
  rerouteWaypoints,
  snapAhead,
  stopPositions,
  stopsReached,
  type TraveledLine,
  traveledLine,
  tripFrom,
} from "./progress.ts";

const at = (lon: number, name = `p${lon}`): Place => ({ id: name, name, lngLat: [lon, 52] });
// a straight route east along 52° N, about 685 m per 0.01°
const shape: LngLat[] = Array.from({ length: 11 }, (_, i) => [13 + i * 0.01, 52]);

describe("passedStops", () => {
  it("counts the stops behind the position", () => {
    const trip = [at(13), at(13.02, "via1"), at(13.08, "via2"), at(13.1)];
    expect(passedStops(shape, trip, 2000)).toEqual([1]);
    expect(passedStops(shape, trip, 100)).toEqual([]);
  });

  it("a stop visited twice a few metres apart is placed by the router's legs", () => {
    const m = 1 / 68_500;
    const line: LngLat[] = [
      [13, 52],
      [13 + 100 * m, 52],
      [13 + 120 * m, 52],
      [13 + 100 * m, 52],
      [13 + 90 * m, 52],
    ];
    const arrive = (stop: number | undefined, at: number) => ({
      type: 4,
      instruction: "",
      streetNames: [],
      lengthM: 0,
      timeS: 0,
      beginShapeIndex: at,
      endShapeIndex: at,
      ...(stop ? { stop } : {}),
    });
    const legs = {
      id: "r",
      costing: "auto",
      shape: line,
      maneuvers: [arrive(1, 1), arrive(2, 2), arrive(3, 3), arrive(undefined, 4)],
      lengthM: 150,
      timeS: 30,
      hasToll: false,
      hasHighway: false,
      hasFerry: false,
      via: [],
    } as unknown as Route;
    const trip = [
      at(13, "A"),
      at(13 + 100 * m, "B"),
      at(13 + 120 * m, "C"),
      at(13 + 100 * m, "B"),
      at(13 + 90 * m, "D"),
    ];
    // 40 m before the first B: reached (told, and left out of a reroute)
    expect(passedStopsOf(legs, trip, 60)).toEqual([1]);
    expect(rerouteWaypoints(at(13 + 60 * m, "here"), legs, trip, 60).map((p) => p?.name)).toEqual([
      "here",
      "C",
      "B",
      "D",
    ]);
    // at the first B: C and the second B, 20 and 40 m on, are still ahead
    expect(passedStopsOf(legs, trip, 100)).toEqual([1]);
    expect(rerouteWaypoints(at(13 + 100 * m, "here"), legs, trip, 100).map((p) => p?.name)).toEqual(
      ["here", "C", "B", "D"],
    );
    expect(passedStopsOf(legs, trip, 140)).toEqual([1, 2, 3]);
  });

  it("a stop visited twice is passed once at each visit", () => {
    // east to C and back the same road: A, B, C, B again, D
    const outAndBack: LngLat[] = [
      ...Array.from({ length: 7 }, (_, i): LngLat => [13 + i * 0.01, 52]),
      ...Array.from({ length: 6 }, (_, i): LngLat => [13.05 - i * 0.01, 52]),
    ];
    const trip = [at(13, "A"), at(13.03, "B"), at(13.06, "C"), at(13.03, "B"), at(13, "D")];
    // just after the first visit of B: only that one
    expect(passedStops(outAndBack, trip, 2_300)).toEqual([1]);
    expect(
      rerouteWaypoints(at(13.035, "here"), outAndBack, trip, 2_300).map((p) => p?.name),
    ).toEqual(["here", "C", "B", "D"]);
    expect(passedStops(outAndBack, trip, 4_300)).toEqual([1, 2]);
    expect(passedStops(outAndBack, trip, 6_400)).toEqual([1, 2, 3]);
  });
});

describe("rerouteWaypoints", () => {
  it("leaves out a stop told as reached (its car park 30 m before it)", () => {
    const trip = [at(13), at(13.02, "via"), at(13.1, "goal")];
    const stopAt = 1369;
    expect(passedStops(shape, trip, stopAt - 30)).toEqual([1]);
    expect(
      rerouteWaypoints(at(13.019, "here"), shape, trip, stopAt - 30).map((p) => p?.name),
    ).toEqual(["here", "goal"]);
    expect(
      rerouteWaypoints(at(13.019, "here"), shape, trip, stopAt - 60).map((p) => p?.name),
    ).toEqual(["here", "via", "goal"]);
  });

  it("counts the stops reached in order, on the route or close to them", () => {
    const line: LngLat[] = Array.from({ length: 11 }, (_, i): LngLat => [13 + i * 0.01, 52]);
    const route = {
      id: "r",
      costing: "auto",
      shape: line,
      maneuvers: [],
      lengthM: 6850,
      timeS: 600,
    } as unknown as Route;
    const trip = [at(13, "A"), at(13.02, "B"), at(13.025, "C"), at(13.1, "D")];
    const positions = stopPositions(route, trip);
    expect(stopsReached(positions, trip, 0, 1369 - 30, undefined)).toBe(1);
    expect(stopsReached(positions, trip, 0, undefined, [13.02, 52 + 30 / 110_540])).toBe(1);
    expect(stopsReached(positions, trip, 0, undefined, [13.025, 52 + 300 / 110_540])).toBe(0);
    expect(stopsReached(positions, trip, 1, 100, undefined)).toBe(1);
    expect(tripFrom(at(13.03, "here"), trip, 1).map((p) => p?.name)).toEqual(["here", "C", "D"]);
    // on the route 500 m before B, 30 m beside it (the other carriageway): not B; from 100 m before: B
    expect(stopsReached(positions, trip, 0, 1369 - 500, [13.02, 52 + 30 / 110_540])).toBe(0);
    expect(stopsReached(positions, trip, 0, 1369 - 100, [13.02, 52 + 30 / 110_540])).toBe(1);
    // after a reroute the trip starts where the car was: the first stop's radius is the full 40 m
    const m = 1 / 68_500;
    const fromHere = [at(13.02 - 50 * m, "here"), at(13.02, "B"), at(13.1, "D")];
    expect(
      stopsReached(
        stopPositions(route, fromHere),
        fromHere,
        0,
        undefined,
        [13.02 + 30 * m, 52],
        true,
      ),
    ).toBe(1);
    // … but on the planned trip a shop 35 m from its start is not reached before the car moves
    const shop = [at(13, "A"), at(13 + 35 * m, "shop"), at(13.1, "D")];
    expect(stopsReached(stopPositions(route, shop), shop, 0, 0, [13, 52])).toBe(0);
  });

  it("drops the stops already passed and keeps the destination", () => {
    const trip = [at(13), at(13.02, "via1"), at(13.08, "via2"), at(13.1, "goal")];
    const here = at(13.03, "here");
    expect(rerouteWaypoints(here, shape, trip, 2100).map((p) => p?.name)).toEqual([
      "here",
      "via2",
      "goal",
    ]);
  });
});

describe("snapAhead", () => {
  it("uses the same travel window with precomputed distances, including duplicate points", () => {
    const turn: LngLat = [13.05, 52];
    const loop = [...shape.slice(0, 5), turn, turn, turn, ...shape.slice(0, 5).reverse()];
    const cum = cumulative(loop);
    const stop = cum[5] as number;
    for (const delta of [-2000, -40, 0, 40, 100, 101, 2000]) {
      for (const heading of [90, 270]) {
        const last = stop + delta;
        expect(snapAhead(loop, turn, last, 50, heading, [stop], cum)).toEqual(
          snapAhead(loop, turn, last, 50, heading, [stop]),
        );
      }
    }
  });

  // out and back on the same street: the way back runs 10 m north of the way out
  const outAndBack: LngLat[] = [
    [13, 52],
    [13.01, 52],
    [13.02, 52],
    [13.02, 52.0001],
    [13.01, 52.0001],
    [13, 52.0001],
  ];
  // ~686 m per 0.01° of longitude here; the turn is at ~1372 m
  it("stays on the way back, though the way out is closer", () => {
    const onTheWayBack: LngLat = [13.0105, 52.00004];
    expect(snapAhead(outAndBack, onTheWayBack, 1500, 50)?.index).toBe(3);
  });
  it("stays on the way out, though the way back is closer", () => {
    expect(snapAhead(outAndBack, [13.0105, 52.00007], 700, 50)?.index).toBe(1);
  });
  it("follows the way back after turning round at a stop on the same road", () => {
    // to a stop at the end of a road and back the same way (Valhalla's line both ways)
    const turn: LngLat[] = [
      [13, 52],
      [13.01, 52],
      [13, 52],
    ];
    const steps = [...Array(11).keys()];
    const fixes = [...steps, ...steps.slice(0, 10).reverse()].map(
      (i): LngLat => [13 + i * 0.001, 52],
    );
    let last: number | undefined;
    // (the stop at the turn)
    const stop = [cumulative(turn)[1] ?? 0];
    for (const p of fixes) last = snapAhead(turn, p, last, 50, undefined, stop)?.alongM;
    // at the end of the way back, not at its start
    expect(last).toBeCloseTo(cumulative(turn).at(-1) ?? 0, 0);
  });
  it("follows the way back after turning round with no position at the turn", () => {
    // 100 m out and back; positions up to 70 m out, then from 68 m back (none at the turn)
    const at = (m: number): LngLat => [13 + m / 68_640, 52];
    const turn: LngLat[] = [at(0), at(100), at(0)];
    let last: number | undefined;
    // (the stop at the turn, 100 m along)
    for (const m of [0, 10, 20, 30, 40, 50, 60, 70])
      last = snapAhead(turn, at(m), last, 50, 90, [100])?.alongM;
    for (const m of [68, 60, 52, 40, 30, 20, 10, 0])
      last = snapAhead(turn, at(m), last, 50, 270, [100])?.alongM;
    expect(Math.abs((last ?? 0) - 200)).toBeLessThan(1.5);
  });
  it("does not reach a stop 35 m ahead when pulling away the other way from the start", () => {
    const at = (m: number): LngLat => [13 + m / 68_640, 52];
    const turn: LngLat[] = [at(0), at(35), at(0)];
    const first = snapAhead(turn, at(0), undefined, 50, 270, [35])?.alongM;
    // 10 m the other way (behind the start, beside the route's line)
    const next = snapAhead(turn, at(-10), first, 50, 270, [35]);
    expect(next?.alongM ?? 0).toBeLessThan(35);
  });
  it("does not pass the second of two stops on one road when turning just past the first", () => {
    // out past a stop at 200 m to one at 260 m, and back; turned round at 218 m
    const at = (m: number): LngLat => [13 + m / 68_640, 52];
    const turn: LngLat[] = [at(0), at(260), at(0)];
    for (const heading of [270, undefined]) {
      const back = snapAhead(turn, at(195), 218, 50, heading, [200, 260]);
      // behind on the way out, not on the way back beyond the second stop
      expect(Math.abs((back?.alongM ?? 0) - 195)).toBeLessThan(1.5);
    }
  });
  it("drives through stops close together, and turns at a dead end after them", () => {
    const at = (m: number): LngLat => [13 + m / 68_640, 52];
    const drive = (
      shape: LngLat[],
      stops: number[],
      fixes: number[],
      heading: (i: number) => number | undefined,
    ) => {
      let last: number | undefined;
      fixes.forEach((m, i) => {
        last = snapAhead(shape, at(m), last, 50, heading(i), stops)?.alongM;
      });
      return last ?? 0;
    };
    // a straight road with stops at 200 m and 230 m (and two at the same spot): on to 280 m
    const straight = [at(0), at(400)];
    const on = [...Array(29).keys()].map((i) => i * 10);
    expect(Math.abs(drive(straight, [200, 230], on, () => 90) - 280)).toBeLessThan(1.5);
    expect(Math.abs(drive(straight, [200, 200], on, () => 90) - 280)).toBeLessThan(1.5);
    // a stop at 200 m, one 30 m on at the end of a dead end, and back the same road
    const deadEnd = [at(0), at(230), at(0)];
    const outAndBack = [
      ...[...Array(24).keys()].map((i) => i * 10),
      ...[...Array(18).keys()].map((i) => (22 - i) * 10),
    ];
    for (const heading of [(i: number) => (i <= 23 ? 90 : 270), () => undefined]) {
      expect(Math.abs(drive(deadEnd, [200, 230], outAndBack, heading) - 410)).toBeLessThan(1.5);
    }
  });
  it("does not reach the second of two close stops at a dead end when turning back", () => {
    // stops at 200 m and 224 m (the end of the road); turned back at 210 m
    const at = (m: number): LngLat => [13 + m / 68_640, 52];
    const turn: LngLat[] = [at(0), at(224), at(0)];
    for (const heading of [270, undefined]) {
      const back = snapAhead(turn, at(199), 210, 50, heading, [200, 224]);
      expect(back?.alongM ?? 0).toBeLessThan(212);
    }
  });
  it("drives through stops out of order along the route (a fallback position)", () => {
    const at = (m: number): LngLat => [13 + m / 68_640, 52];
    let last: number | undefined;
    for (const m of [...Array(29).keys()].map((i) => i * 10))
      last = snapAhead([at(0), at(400)], at(m), last, 50, 90, [200, 150])?.alongM;
    expect(Math.abs((last ?? 0) - 280)).toBeLessThan(1.5);
  });
  it("puts a position on a long route as far along as its stops and turns are", () => {
    // 200 km to the north-east, in 2 km steps: the stops are measured along it (cumulative)
    const long = [...Array(101).keys()].map((i): LngLat => [6 + i * 0.014, 50 + i * 0.009]);
    const cum = cumulative(long);
    const p = long[80] as LngLat;
    const snap = snapAhead(long, p, (cum[80] ?? 0) - 20, 50);
    expect(Math.abs((snap?.alongM ?? 0) - (cum[80] ?? 0))).toBeLessThan(2);
    // … also for the first position, and after a gap (the whole line is searched then)
    const p90 = long[90] as LngLat;
    expect(
      Math.abs((snapAhead(long, p90, cum[50], 50)?.alongM ?? 0) - (cum[90] ?? 0)),
    ).toBeLessThan(2);
    expect(
      Math.abs((snapAhead(long, p90, undefined, 50)?.alongM ?? 0) - (cum[90] ?? 0)),
    ).toBeLessThan(2);
  });
  it("does not match a car turned round early after a gap past the next stop", () => {
    // out past stops at 200 m and 300 m to 400 m, back on a road 15 m beside it
    const at = (m: number, side = 0): LngLat => [13 + m / 68_640, 52 + side / 110_540];
    const road = [at(0), at(400), at(400, 15), at(0, 15)];
    // at the first stop; the next fix 170 m back, on the road beside (a gap between)
    const snap = snapAhead(road, at(30, 15), 200, 50, undefined, [200, 300]);
    // off the route (a new route to the second stop), not beyond it on the way back
    expect(snap?.alongM ?? 0).toBeLessThan(300);
  });
  it("keeps a car that turns round 45 m short of its stop behind on the way out", () => {
    // 200 m out to the stop and back; the last fix out 45 m short of it, the next 30 m back
    const at = (m: number): LngLat => [13 + m / 68_640, 52];
    const turn: LngLat[] = [at(0), at(200), at(0)];
    const back = snapAhead(turn, at(125), 155, 50, undefined, [200]);
    expect(Math.abs((back?.alongM ?? 0) - 125)).toBeLessThan(1.5);
  });
  it("keeps a car that turns round long before its stop on the way out", () => {
    // 200 m out to the stop and back; turned round at 120 m, 80 m short of it
    const at = (m: number): LngLat => [13 + m / 68_640, 52];
    const turn: LngLat[] = [at(0), at(200), at(0)];
    let last: number | undefined;
    for (const m of [0, 40, 80, 120]) last = snapAhead(turn, at(m), last, 50, 90, [200])?.alongM;
    const back = snapAhead(turn, at(105), last, 50, 270, [200]);
    // behind on the way out (a wrong way, to be rerouted to the stop), not beyond the stop
    expect(Math.abs((back?.alongM ?? 0) - 105)).toBeLessThan(1.5);
  });
  it("keeps the stop ahead when a loop starts backwards, but accepts a return after a gap", () => {
    const xy = (x: number, y: number): LngLat => [13 + x / 68_457, 52 + y / 111_195];
    const home = xy(0, 0);
    const stop = xy(300, 300);
    const loop = [home, xy(300, 0), stop, xy(0, 300), home];
    const cum = cumulative(loop);
    const stops = [cum[2]];
    const trip = [at(13), { ...at(13, "via"), lngLat: stop }, at(13)];
    const last = firstSnap(loop, home, 50, 5, 0)?.snap.alongM;
    const check = (p: LngLat, heading: number | undefined, expected: number, reached: number) => {
      const along = snapAhead(loop, p, last, 50, heading, stops, cum)?.alongM;
      expect(stopsReached(stops, trip, 0, along, p)).toBe(reached);
      expect(along).toBeCloseTo(expected, 0);
    };
    check(xy(0, 40), 0, 0, 0);
    check(xy(0, 45), 180, 0, 0); // correcting the wrong start
    check(xy(0, 150), undefined, 0, 0);
    // No fix at the stop. Far along the next street, or heading home on the last one.
    check(xy(150, 300), undefined, 750, 1);
    check(xy(0, 150), 180, 1050, 1);
  });
  it("does not match a car that drives away from its stop beyond it on the way back", () => {
    const at = (m: number, side = 0): LngLat => [13 + m / 68_640, 52 + side / 110_540];
    // a new route: 200 m to the stop and back past where it was asked for
    const turn = [at(0), at(200), at(-3000)];
    const behind = (m: number, reached = 0) =>
      snapAhead(turn, at(-m), 0, 50, 270, [200], undefined, reached);
    expect(behind(30)?.alongM).toBeCloseTo(0, 0);
    // further on it is off the route (and gets a new one)
    expect(behind(80)?.alongM).toBeCloseTo(0, 0);
    expect(behind(80)?.distanceM).toBeCloseTo(80, -1);
    // … but once the stop is reached the way back is the car's
    expect(behind(80, 1)?.alongM).toBeCloseTo(480, -1);
    // turned round 150 m short of the stop, the way back being the other carriageway
    const divided = [at(0), at(400), at(400, 15), at(0, 15)];
    expect(snapAhead(divided, at(240, 15), 250, 50, 270, [400])?.alongM).toBeCloseTo(240, -1);
    // a stop passed in a gap between two positions, on a road straight on
    const on = snapAhead([at(0), at(1000)], at(300), 100, 50, 90, [200]);
    expect(on?.alongM).toBeCloseTo(300, -1);
  });
  it("is not beyond a stop still ahead after a gap of kilometres, unless the car drives back", () => {
    // 12 km out to the stop and back on the same road, the way back 3 m beside the way out
    const at = (m: number, side = 0): LngLat => [13 + m / 68_460, 52 + side / 111_195];
    const road = [at(0), at(12_000), at(12_000, 3), at(0, 3)];
    const after = (p: LngLat, heading?: number, last = 7000, reached = 0) =>
      snapAhead(road, p, last, 50, heading, [12_000], undefined, reached, 8)?.alongM ?? 0;
    // no position for 3 km; GPS puts the car nearer to the way back
    expect(Math.abs(after(at(10_000, 4)) - 10_000)).toBeLessThan(5);
    expect(Math.abs(after(at(10_000, 4), 90) - 10_000)).toBeLessThan(5);
    // it was at the stop meanwhile
    expect(Math.abs(after(at(10_000, -1), 270) - 14_003)).toBeLessThan(5);
    // on the way back from the stop it goes on there, though the way out is nearer
    expect(Math.abs(after(at(6000, -1), undefined, 14_003, 1) - 18_003)).toBeLessThan(5);
    // turned back before the stop, past where the signal was lost: not beyond the stop
    expect(after(at(4000, 4), 270)).toBeLessThan(12_000);
    // the last position was at a stop before that one
    const both = (p: LngLat, heading?: number) =>
      snapAhead(road, p, 7000, 50, heading, [7000, 12_000], undefined, 1, 8);
    expect(Math.abs((both(at(10_000, -1), 270)?.alongM ?? 0) - 14_003)).toBeLessThan(5);
    // a guess without a direction along the road (a bend), but not where only one part fits
    expect(both(at(10_000))?.unsure).toBe(true);
    expect(both(at(10_000), 0)?.unsure).toBe(true);
    expect(both(at(12_000))?.unsure).toBe(false);
  });
  it("does not go back to a street the route used before a stop it has reached", () => {
    // 3 km east, 500 m north and back west to the stop, then on north
    const xy = (x: number, y: number): LngLat => [13 + x / 68_457, 52 + y / 111_195];
    const route = [xy(0, 0), xy(3000, 0), xy(3000, 500), xy(1000, 500), xy(1000, 4000)];
    const cum = cumulative(route);
    const [stop, last] = [cum[3] ?? 0, (cum[3] ?? 0) + 200];
    // a wrong turn after the stop, onto the street of the way there
    const wrong = (reached: number) =>
      snapAhead(route, xy(700, 0), last, 50, 90, [stop], cum, reached);
    // off the route, for a new one to what is still ahead
    expect(wrong(1)?.distanceM).toBeGreaterThan(50);
    expect(wrong(1)?.alongM).toBeGreaterThan(stop - 100);
    // (without a stop in between it is a way back like any other)
    expect(wrong(0)?.alongM).toBeCloseTo(700, 0);
    // nor little by little: turned round after it, and back the way it came
    let snap = snapAhead(route, xy(1000, 520), stop, 50, 0, [stop], cum, 1);
    for (let x = 1020; x <= 1200; x += 20)
      snap = snapAhead(route, xy(x, 500), snap?.alongM, 50, 90, [stop], cum, 1);
    expect(snap?.distanceM).toBeCloseTo(200, 0);
    // (at the stop, but on the way on from it: what comes next isn't the stop)
    expect(snap?.index).toBe(3);
  });
  it("searches the whole route when nothing near the last spot fits", () => {
    expect(snapAhead(outAndBack, [13.005, 52], 2700, 50)?.index).toBe(0);
  });
});

describe("firstSnap", () => {
  // 3 km out and back on one road, to a door 10 m short of the start
  const at = (m: number, side = 0): LngLat => [13 + m / 68_460, 52 + side / 111_195];
  const road = [at(0), at(3000), at(-10)];
  const along = (p: LngLat, accuracyM?: number, headingDeg?: number) => {
    const first = firstSnap(road, p, 50, accuracyM, headingDeg);
    return [Math.round((first?.snap.alongM ?? Number.NaN) / 10) * 10, first?.unsure];
  };
  it("is at the start, though the way back is nearer", () => {
    expect(along(at(-6))).toEqual([0, false]);
    // … also when the car pulls away the other way
    expect(along(at(-6), 8, 270)).toEqual([0, false]);
  });
  it("goes by the direction further along, and is unsure without one", () => {
    expect(along(at(1000, 5))).toEqual([1000, true]);
    expect(along(at(1000, 5), 5, 90)).toEqual([1000, false]);
    expect(along(at(1000, 5), 5, 270)).toEqual([5000, false]);
    // still pulling out of a car park beside the road
    expect(along(at(1000, 5), 5, 0)).toEqual([1000, true]);
  });
  it("is the nearest spot where only one part of the route fits, and off the route", () => {
    const loop = [at(0), at(3000), at(3000, 40), at(0, 40)];
    expect(firstSnap(loop, at(1000, 35), 50, 8)).toMatchObject({ snap: { index: 2 } });
    expect(firstSnap(loop, at(1000, 900), 50, 2000)).toMatchObject({
      snap: { index: 2 },
      unsure: false,
    });
  });
});

describe("remainingTime", () => {
  // 10 km of motorway in 5 min, then 2 km of town in 6 min
  const route = {
    timeS: 660,
    maneuvers: [
      { lengthM: 10_000, timeS: 300 },
      { lengthM: 2_000, timeS: 360 },
      { lengthM: 0, timeS: 0 },
    ],
  } as unknown as Parameters<typeof remainingTime>[0];

  it("uses each stretch's own time", () => {
    // half way down the motorway: 2.5 min left of it, plus the town
    expect(remainingTime(route, 1, 5_000, 7_000, 12_000)).toBe(510);
    // by distance it would have said 385 s
    expect(Math.round(660 * (7_000 / 12_000))).toBe(385);
  });
  it("falls back to the distance share before the first maneuver", () => {
    expect(remainingTime(route, 0, 0, 12_000, 12_000)).toBe(660);
  });
});

describe("traveledLine", () => {
  it("runs from the start of the route to the position on it", () => {
    const snap = snapAhead(shape, [13.025, 52.001], undefined, 50);
    expect(snap?.index).toBe(2);
    expect(traveledLine(shape, snap as NonNullable<typeof snap>).end[0]).toEqual([
      [13, 52],
      [13.01, 52],
      [13.02, 52],
      [13.025, 52],
    ]);
  });

  it("is only the start point at the start", () => {
    expect(traveledLine(shape, { index: 0, point: [13, 52] }).end[0]).toEqual([
      [13, 52],
      [13, 52],
    ]);
  });

  const long = Array.from({ length: 6000 }, (_, i): LngLat => [13 + i / 10000, 52]);
  const fix = (index: number) => ({ index, point: [13 + (index + 0.5) / 10000, 52] as LngLat });

  it("leaves the return visible even where the way out is in the long prefix", () => {
    const out = long.slice(0, 501);
    const route = [...out, ...out.slice(0, -1).reverse()];
    const there = traveledLine(route, fix(450));
    expect(there.prefix).toEqual([]);
    expect(there.end).toEqual([]);
    const point = fix(449).point;
    const back = traveledLine(route, { index: 550, point }, there);
    expect(back.cuts).toBe(there.cuts);
    expect(back.prefix).toBe(there.prefix);
    expect(back.end).toEqual([[...route.slice(500, 551), point]]);
  });

  it("leaves separate grey stretches when the return ends part way along a segment", () => {
    const a: LngLat = [13, 52];
    const home: LngLat = [13.0002, 52];
    const b: LngLat = [13.001, 52];
    const point = fix(5).point;
    expect(traveledLine([a, b, home], { index: 1, point }).end).toEqual([
      [a, home],
      [b, point],
    ]);
  });

  it("follows a shared segment through stops that divide just one pass", () => {
    const route = [0, 1, 2, 3, 6, 3, 0].map((i) => long[i] as LngLat);
    const point = fix(5).point;
    expect(traveledLine(route, { index: 4, point }).end).toEqual([[long[6], point]]);
    expect(traveledLine(route.reverse(), { index: 1, point }).end).toEqual([]);
  });

  it("a loop can pass its start between two vertices on the way home", () => {
    const loop: LngLat[] = [fix(6).point, [13, 52], [13, 52.01], [13.001, 52], fix(3).point];
    const line = traveledLine(loop, { index: 3, point: fix(8).point });
    expect(line.end[0]?.[0]).toEqual(loop[4]);
    // Pass home once more before ending there. The second pass is the last one past home.
    const lap = loop.slice(1, 4);
    const twice = [fix(6).point, ...lap, ...lap, fix(6).point];
    expect(traveledLine(twice, { index: 3, point: fix(2).point }).end).toEqual([
      [twice[0], fix(2).point],
    ]);
  });

  it("only replaces the long prefix occasionally, with one shared vertex and no missing segments", () => {
    let line: TraveledLine | undefined;
    let submitted = 0;
    for (let i = 5500; i < 5800; i++) {
      const snap = fix(i);
      const next = traveledLine(long, snap, line);
      const prefix = next.prefix?.[0] ?? [];
      const end = next.end[0] ?? [];
      if (next.prefix !== line?.prefix) submitted += prefix.length;
      submitted += end.length;
      line = next;
      expect(prefix.at(-1)).toBe(end[0]);
      expect(end.at(-1)).toBe(snap.point);
      expect(prefix.length + end.length - 1).toBe(i + 2);
    }
    expect(submitted).toBeLessThan(100_000);
  });

  it("allows jitter at a split and retreats even past it", () => {
    const before = traveledLine(long, fix(500));
    const after = traveledLine(long, fix(628), before);
    expect(after.prefix).not.toBe(before.prefix);
    const back = traveledLine(long, fix(627), after);
    expect(back.prefix).toBe(after.prefix);
    for (const i of [627, 499, 10]) {
      const { prefix, end } = traveledLine(long, fix(i), back);
      expect([...(prefix?.[0]?.slice(0, -1) ?? []), ...end.flat()]).toEqual([
        ...long.slice(0, i + 1),
        fix(i).point,
      ]);
    }
  });
});

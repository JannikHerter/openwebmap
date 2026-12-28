import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ROUTE_OPTIONS } from "../directions/travelOptions.ts";
import type { Route } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import type { TransitItinerary, TransitQuery } from "../transit/motis.ts";
import {
  bestItinerary,
  chooseParking,
  din33466S,
  endOfDay,
  type OutingDeps,
  type OutingInput,
  planOuting,
  tourDuration,
} from "./outing.ts";

const H = 3_600_000;
/** The clock at HOME, whatever zone the machine is in. */
const AT_HOME = "Europe/Berlin";
const T0 = Date.UTC(2026, 11, 12, 7, 0); // Saturday 08:00 in Germany

const route = (shape: LngLat[], timeS: number, extra: Partial<Route> = {}): Route =>
  ({
    id: "r",
    costing: "pedestrian",
    shape,
    lengthM: 10_000,
    timeS,
    maneuvers: [],
    via: [],
    roads: [],
    hasTolls: false,
    hasHighways: false,
    hasFerry: false,
    ...extra,
  }) as unknown as Route;

const itinerary = (start: number, end: number, transit = true): TransitItinerary => ({
  id: `${start}`,
  start,
  end,
  durationS: (end - start) / 1000,
  transfers: 0,
  realTime: false,
  cancelled: false,
  legs: transit ? [{ kind: "transit" } as TransitItinerary["legs"][number]] : [],
});

const HOME: LngLat = [6.9583, 50.9413];
const START: LngLat = [6.4166, 50.5397];
const END: LngLat = [6.5, 50.6];
const tour = route([START, END], 3 * 3600, {
  lengthM: 12_000,
  elevation: { distancesM: [], heightsM: [], ascentM: 600, descentM: 400 },
});

describe("din33466S", () => {
  it("adds half the shorter of flat and vertical time to the longer", () => {
    // 12 km = 3 h flat; 600 m up + 400 m down = 2 h + 0.8 h = 2.8 h; 3 + 1.4 = 4.4 h
    expect(din33466S(12_000, 600, 400)).toBe(Math.round(4.4 * 3600));
    // flat land: the distance alone
    expect(din33466S(8_000, 0, 0)).toBe(2 * 3600);
    // Schierke → Brocken (7.5 km, ~540 m up): ~2 h 47 min, Valhalla walks it in 2 h 17 min
    expect(Math.round(din33466S(7_510, 540, 0) / 60)).toBe(167);
  });
  it("is the Tour's time on foot with heights, the router's otherwise", () => {
    expect(tourDuration(tour, "pedestrian")).toEqual({ seconds: 15_840, din: true });
    expect(tourDuration(tour, "bicycle")).toEqual({ seconds: 3 * 3600, din: false });
    expect(tourDuration(route([START, END], 999), "pedestrian")).toEqual({
      seconds: 999,
      din: false,
    });
  });
});

describe("bestItinerary and endOfDay", () => {
  it("arrives first when leaving at a time, leaves last when arriving by one", () => {
    const its = [
      itinerary(T0, T0 + 3 * H),
      itinerary(T0 + H, T0 + 2 * H),
      itinerary(T0 + 2 * H, T0 + 4 * H),
    ];
    expect(bestItinerary(its, false)?.end).toBe(T0 + 2 * H);
    expect(bestItinerary(its, true)?.start).toBe(T0 + 2 * H);
    expect(bestItinerary([{ ...itinerary(T0, T0 + H), cancelled: true }], false)).toBeUndefined();
  });
  it("is 23:59 of the same local day", () => {
    expect(endOfDay(T0, AT_HOME)).toBe(Date.UTC(2026, 11, 12, 22, 59));
  });
});

/** Fakes: public transport answers by question, the router by the mode and its ends. */
function fakes(
  plan: (q: TransitQuery) => TransitItinerary[],
  routes: Partial<Record<string, Route>>,
  parkings: LngLat[] = [],
) {
  const asked: TransitQuery[] = [];
  const deps: OutingDeps = {
    plan: async (q) => {
      asked.push(q);
      return { itineraries: plan(q) };
    },
    route: async (waypoints, mode) => {
      const r = routes[mode];
      return r ? [{ ...r, shape: [waypoints[0] as LngLat, waypoints.at(-1) as LngLat] }] : [];
    },
    parkings: async () => parkings.map((p, i) => ({ id: `p${i}`, name: `P${i}`, lngLat: p })),
  };
  return { deps, asked };
}

describe("planOuting by public transport", () => {
  it("leaves at the time, starts the Return at the Tour's estimated end, knows the last one", async () => {
    const { deps, asked } = fakes((q) => {
      if (q.to === START)
        return [itinerary(T0 + 0.25 * H, T0 + 2 * H), itinerary(T0 + H, T0 + 2.5 * H)];
      if (!q.arriveBy) return [itinerary((q.time ?? 0) + 0.5 * H, (q.time ?? 0) + 2.5 * H)];
      return [itinerary(T0 + 10 * H, T0 + 12 * H), itinerary(T0 + 11 * H, T0 + 13 * H)];
    }, {});
    const plan = await planOuting(
      {
        home: HOME,
        tour,
        tourMode: "pedestrian",
        approach: "transit",
        time: { arriveBy: false, time: T0 },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    expect(plan.approach.end).toBe(T0 + 2 * H);
    expect(plan.tourEnd).toBe(T0 + 2 * H + 15_840_000);
    // the Return is asked for from the Tour's end at its estimated end
    const back = asked.find((q) => q.from === END && !q.arriveBy);
    expect(back?.time).toBe(plan.tourEnd);
    expect(plan.ret?.start).toBe(plan.tourEnd + 0.5 * H);
    expect(plan.lastReturn?.start).toBe(T0 + 11 * H);
    expect(plan.late).toBe(false);
  });

  it("warns when the Tour ends after the last Return has left", async () => {
    const { deps } = fakes((q) => {
      if (q.to === START) return [itinerary(T0, T0 + 6 * H)];
      if (!q.arriveBy) return [];
      return [itinerary(T0 + 9 * H, T0 + 10 * H)];
    }, {});
    const plan = await planOuting(
      {
        home: HOME,
        tour,
        tourMode: "pedestrian",
        approach: "transit",
        time: { arriveBy: false, time: T0 },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    expect(plan.ret).toBeUndefined();
    expect(plan.late).toBe(true);
  });
});

describe("the last train during a slow Approach", () => {
  const morning = Date.UTC(2026, 9, 24, 6); // 08:00 at HOME, the clocks change the night after
  const input: OutingInput = {
    home: HOME,
    tour,
    tourMode: "pedestrian",
    approach: "transit",
    time: { arriveBy: false, time: morning },
    options: DEFAULT_ROUTE_OPTIONS,
  };
  afterEach(() => vi.useRealTimers());

  function holdApproach(retry?: "approach" | "return" | "failedLast") {
    vi.useFakeTimers();
    const { deps, asked } = fakes(() => [], {});
    let release!: (it?: TransitItinerary) => void;
    const outward = new Promise<TransitItinerary | undefined>((resolve) => {
      release = resolve;
    });
    let releaseReturn!: () => void;
    const firstReturn = new Promise<void>((resolve) => {
      releaseReturn = resolve;
    });
    const retries: TransitQuery[] = [];
    deps.plan = async (q, signal, beforeLongWalk) => {
      asked.push(q);
      if (q.from === HOME) {
        if (retry === "approach") await beforeLongWalk?.();
        const it = await outward;
        return { itineraries: it ? [it] : [] };
      }
      if (q.arriveBy) {
        if (retry === "failedLast" && asked.length === 2) throw new Error("503");
        await beforeLongWalk?.();
        signal?.throwIfAborted();
        retries.push(q);
        const end = q.time as number;
        return { itineraries: [itinerary(end - H, end)] };
      }
      if (retry === "return") {
        await firstReturn;
        await beforeLongWalk?.();
        retries.push(q);
      }
      return { itineraries: [itinerary(q.time as number, (q.time as number) + H)] };
    };
    return { deps, asked, release, releaseReturn, retries };
  }

  it("overlaps only the last train and lets the two Returns retry longer walks together", async () => {
    const { deps, asked, release, releaseReturn, retries } = holdApproach("return");
    const result = planOuting(input, undefined, deps);
    await vi.runAllTimersAsync();
    expect(asked).toHaveLength(2);
    expect(asked[1]).toMatchObject({
      from: END,
      to: HOME,
      time: endOfDay(morning, AT_HOME),
      arriveBy: true,
    });
    expect(retries).toHaveLength(0);
    release(itinerary(morning, morning + H));
    await vi.runAllTimersAsync();
    expect(asked).toHaveLength(3);
    expect(retries).toHaveLength(0);
    releaseReturn();
    const plan = await result;
    expect(asked[2]?.time).toBe(plan.tourEnd);
    expect(retries).toHaveLength(2);
    expect(plan.lastReturn?.start).toBe(endOfDay(morning, AT_HOME) - H);
  });

  it("still asks at the usual time if the early last train request already failed", async () => {
    const { deps, release, asked } = holdApproach("failedLast");
    const result = planOuting(input, undefined, deps);
    await vi.runAllTimersAsync();
    release(itinerary(morning, morning + H));
    expect((await result).lastReturn?.start).toBe(endOfDay(morning, AT_HOME) - H);
    expect(asked.filter((q) => q.arriveBy)).toHaveLength(2);
  });

  it("drops the early request and its retry if the first connection leaves tomorrow", async () => {
    const { deps, asked, release, retries } = holdApproach();
    const result = planOuting(input, undefined, deps);
    await vi.runAllTimersAsync();
    const next = Date.UTC(2026, 9, 25, 7);
    release(itinerary(next, next + H));
    const plan = await result;
    expect(asked.filter((q) => q.arriveBy).map((q) => q.time)).toEqual([
      endOfDay(morning, AT_HOME),
      endOfDay(next, AT_HOME),
    ]);
    expect(retries.map((q) => q.time)).toEqual([endOfDay(next, AT_HOME)]);
    expect(plan.lastReturn?.start).toBe(endOfDay(next, AT_HOME) - H);
  });

  it("doesn't start a search home while the Approach retries with a longer walk", async () => {
    const { deps, asked, release } = holdApproach("approach");
    const result = planOuting(input, undefined, deps);
    await vi.runAllTimersAsync();
    expect(asked).toHaveLength(1);
    release();
    await expect(result).rejects.toMatchObject({ part: "approach" });
  });

  it("doesn't retry or publish a superseded plan even if the Approach still arrives", async () => {
    const { deps, asked, release, retries } = holdApproach();
    const cancel = new AbortController();
    const result = planOuting(input, cancel.signal, deps);
    await vi.runAllTimersAsync();
    cancel.abort();
    release(itinerary(morning, morning + H));
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(asked).toHaveLength(2);
    expect(retries).toHaveLength(0);
  });

  it("never looks ahead for park and ride, arrive by, or a late departure", async () => {
    for (const change of [
      { approach: "parkride" as const },
      { time: { arriveBy: true, time: morning } },
      { time: { arriveBy: false, time: endOfDay(morning, AT_HOME) - 60_000 } },
    ]) {
      const { deps, asked, release } = holdApproach();
      const result = planOuting({ ...input, ...change }, undefined, deps);
      await vi.runAllTimersAsync();
      expect(asked).toHaveLength(1);
      release();
      await expect(result).rejects.toMatchObject({ part: "approach" });
    }
  });
});

describe("the day of an Outing", () => {
  it("takes no connection the next morning as the way back", async () => {
    const { deps } = fakes((q) => {
      if (q.to === START) return [itinerary(T0, T0 + 2 * H)];
      if (!q.arriveBy) return [itinerary(T0 + 24 * H, T0 + 26 * H)];
      return [itinerary(T0 + 9 * H, T0 + 10 * H)];
    }, {});
    const plan = await planOuting(
      {
        home: HOME,
        tour,
        tourMode: "pedestrian",
        approach: "transit",
        time: { arriveBy: false, time: T0 },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    expect(plan.ret).toBeUndefined();
    expect(plan.late).toBe(true);
  });
  it("in a wheelchair the Tour takes the router's time, not a hiker's", () => {
    expect(tourDuration(tour, "pedestrian", true)).toEqual({ seconds: 3 * 3600, din: false });
  });
});

describe("planOuting by car", () => {
  const routes = {
    auto: route([], 3600, { costing: "auto" }),
    pedestrian: route([], 600),
  };

  it("drives to the nearest car park, walks to the start, and back to the car by the quicker way", async () => {
    const near: LngLat = [6.42, 50.542];
    const { deps } = fakes(
      (q) => [itinerary((q.time ?? 0) + 0.1 * H, (q.time ?? 0) + 0.5 * H)],
      routes,
      [[6.43, 50.55], near],
    );
    const plan = await planOuting(
      {
        home: HOME,
        tour,
        tourMode: "pedestrian",
        approach: "car",
        time: { arriveBy: false, time: T0 },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    expect(plan.parking?.lngLat).toEqual(near);
    expect(plan.approach.drive?.shape.at(-1)).toEqual(near);
    // drive 1 h, walk 10 min to the start
    expect(plan.tourStart).toBe(T0 + H + 600_000);
    // the end is far from the car: walking (10 min in the fake) beats the bus (30 min)
    expect(plan.ret?.walk).toBeDefined();
    expect(plan.ret?.itinerary).toBeUndefined();
    expect(plan.ret?.end).toBe(plan.tourEnd + 600_000 + H);
    expect(plan.late).toBe(false);
  });

  it("takes the bus back to the car when it is quicker, and knows the last one", async () => {
    const { deps } = fakes(
      (q) =>
        q.arriveBy
          ? [itinerary(T0 + 12 * H, T0 + 12.5 * H)]
          : [itinerary((q.time ?? 0) + 0.1 * H, (q.time ?? 0) + 0.2 * H)],
      { ...routes, pedestrian: route([], 2 * 3600) },
    );
    const plan = await planOuting(
      {
        home: HOME,
        tour,
        tourMode: "pedestrian",
        approach: "car",
        time: { arriveBy: false, time: T0 },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    expect(plan.ret?.itinerary).toBeDefined();
    expect(plan.ret?.walk).toBeUndefined();
    expect(plan.lastReturn?.start).toBe(T0 + 12 * H);
    expect(plan.late).toBe(false);
  });

  it("warns of a long walk back to the car after the last bus", async () => {
    const { deps } = fakes((q) => (q.arriveBy ? [itinerary(T0 + 3 * H, T0 + 3.5 * H)] : []), {
      ...routes,
      pedestrian: route([], 4 * 3600),
    });
    const plan = await planOuting(
      {
        home: HOME,
        tour,
        tourMode: "pedestrian",
        approach: "car",
        time: { arriveBy: false, time: T0 },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    expect(plan.ret?.walk).toBeDefined();
    expect(plan.late).toBe(true);
  });

  it("doesn't warn when the walk back is only a little slower than the missed bus", async () => {
    // the last bus (34 min) left before the Tour's end, the walk takes 43 min
    const { deps } = fakes(
      (q) => (q.arriveBy ? [itinerary(T0 + 3 * H, T0 + 3 * H + 34 * 60_000)] : []),
      { ...routes, pedestrian: route([], 43 * 60) },
    );
    const plan = await planOuting(
      {
        home: HOME,
        tour,
        tourMode: "pedestrian",
        approach: "car",
        time: { arriveBy: false, time: T0 },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    expect(plan.ret?.walk).toBeDefined();
    expect(plan.lastReturn).toBeDefined();
    expect(plan.late).toBe(false);
  });

  it("arriving by a time leaves as much earlier as the drive and the walk take", async () => {
    const { deps } = fakes(() => [], routes);
    const at = T0 + 3 * H;
    const plan = await planOuting(
      {
        home: HOME,
        tour: { ...tour, shape: [START, START] },
        tourMode: "pedestrian",
        approach: "car",
        time: { arriveBy: true, time: at },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    // no car park nearby: the car route ends at the start, no walk
    expect(plan.parking).toBeUndefined();
    expect(plan.approach.start).toBe(at - H);
    expect(plan.tourStart).toBe(at);
    // a round Tour ends at the car: drive home at once
    expect(plan.ret?.end).toBe(plan.tourEnd + H);
  });
});

describe("an Outing by bike", () => {
  it("takes the bike on public transport, and rides back to the car", async () => {
    const asked: TransitQuery[] = [];
    const modes: string[] = [];
    const deps: OutingDeps = {
      plan: async (q) => {
        asked.push(q);
        return { itineraries: [itinerary((q.time ?? 0) + 0.1 * H, (q.time ?? 0) + H)] };
      },
      route: async (waypoints, mode) => {
        modes.push(mode);
        const r = route([waypoints[0] as LngLat, waypoints.at(-1) as LngLat], 600, {
          costing: mode === "auto" ? "auto" : mode,
        });
        return [r];
      },
      parkings: async () => [{ id: "p", name: "P", lngLat: [6.42, 50.54] as LngLat }],
    };
    const input = {
      home: HOME,
      tour: { ...tour, costing: "bicycle" },
      tourMode: "bicycle" as const,
      approach: "transit" as const,
      time: { arriveBy: false, time: T0 },
      options: DEFAULT_ROUTE_OPTIONS,
    };
    await planOuting(input, undefined, deps);
    expect(asked.length).toBe(3);
    expect(asked.every((q) => q.bike)).toBe(true);
    const byCar = await planOuting({ ...input, approach: "car" }, undefined, deps);
    // from the car park to the Tour and back to the car: ridden
    expect(byCar.approach.walk?.costing).toBe("bicycle");
    expect(byCar.ret?.walk?.costing).toBe("bicycle");
    expect(modes).not.toContain("pedestrian");
    // a hike leaves the bike at home, even when the bike option was last left on
    asked.length = 0;
    await planOuting(
      {
        ...input,
        tour,
        tourMode: "pedestrian",
        options: { ...DEFAULT_ROUTE_OPTIONS, bikeOnBoard: true },
      },
      undefined,
      deps,
    );
    expect(asked.length).toBe(3);
    expect(asked.some((q) => q.bike)).toBe(false);
  });
});

describe("an Outing by park and ride", () => {
  it("drives to the car park the plan chose, and comes back to it before driving home", async () => {
    const carPark: LngLat = [6.6, 50.7];
    const asked: TransitQuery[] = [];
    const deps: OutingDeps = {
      plan: async (q) => {
        asked.push(q);
        const t = q.time ?? 0;
        const it = itinerary(t + 0.1 * H, t + H);
        // there: a drive to the car park first (only when asked for park and ride)
        if (q.parkRide)
          it.legs = [
            {
              kind: "car",
              to: { name: "P+R Euskirchen", lngLat: carPark },
            } as TransitItinerary["legs"][number],
            ...it.legs,
          ];
        return { itineraries: [it] };
      },
      route: async (waypoints, mode) => [
        route([waypoints[0] as LngLat, waypoints.at(-1) as LngLat], 1800, { costing: mode }),
      ],
      parkings: async () => [],
    };
    const plan = await planOuting(
      {
        home: HOME,
        tour,
        tourMode: "pedestrian",
        approach: "parkride",
        time: { arriveBy: false, time: T0 },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    // asked once with park and ride (there), twice back to the car park without
    expect(asked.map((q) => q.parkRide ?? false)).toEqual([true, false, false]);
    expect(asked[1]?.to).toEqual(carPark);
    expect(plan.parking).toMatchObject({ name: "P+R Euskirchen", lngLat: carPark });
    // the Return: public transport to the car park, then 30 min home
    expect(plan.ret?.drive?.shape).toEqual([carPark, HOME]);
    expect(plan.ret?.end).toBe((plan.ret?.itinerary?.end ?? 0) + 1800 * 1000);
  });

  it("comes back home by public transport when the plan didn't drive", async () => {
    const { deps, asked } = fakes(
      (q) => [itinerary((q.time ?? 0) + 0.1 * H, (q.time ?? 0) + H)],
      {},
    );
    const plan = await planOuting(
      {
        home: HOME,
        tour,
        tourMode: "pedestrian",
        approach: "parkride",
        time: { arriveBy: false, time: T0 },
        options: DEFAULT_ROUTE_OPTIONS,
      },
      undefined,
      deps,
    );
    expect(asked[1]?.to).toEqual(HOME);
    expect(plan.parking).toBeUndefined();
    expect(plan.ret?.drive).toBeUndefined();
  });
});

describe("chooseParking", () => {
  const at: LngLat = [6.4166, 50.5397];
  const place = (name: string, lngLat: LngLat, hiking?: boolean) => ({
    id: name,
    name,
    lngLat,
    ...(hiking ? { hiking } : {}),
  });
  it("takes a car park for hikers over a nearer one, else the nearest", () => {
    const near = place("Edeka", [6.4167, 50.5398]);
    const tagged = place("Hikers' car park", [6.42, 50.542], true);
    const named = place("Wanderparkplatz Hohe Acht", [6.425, 50.545]);
    expect(chooseParking([near, named, tagged], at)?.name).toBe("Hikers' car park");
    expect(chooseParking([near, named], at)?.name).toBe("Wanderparkplatz Hohe Acht");
    expect(chooseParking([named, near].slice(1), at)?.name).toBe("Edeka");
    expect(chooseParking([], at)).toBeUndefined();
  });
});

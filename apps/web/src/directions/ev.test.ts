import type { ChargeLocation } from "@openwebmap/shared";
import { EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cumulative, type LngLat } from "../lib/geo.ts";
import {
  type Battery,
  batteryOf,
  ChargersUnavailableError,
  chargePlan,
  pickCharger,
  planChargingStops,
  rangeCovers,
  stoppedMinutes,
} from "./ev.ts";
import type { Span, Use } from "./evUse.ts";
import { DEFAULT_ROUTE_OPTIONS, type RouteOptions } from "./travelOptions.ts";

// a straight 100 km route east from Cologne
const shape: LngLat[] = Array.from({ length: 101 }, (_, i) => [6.96 + i * 0.0142, 50.94]);
const cum = cumulative(shape);
const charger = (id: string, lon: number, kw: number, dc = true): ChargeLocation => ({
  id,
  lngLat: [lon, 50.945],
  connectors: [{ plug: dc ? "ccs" : "type2", powerKw: kw, dc, total: 2 }],
  source: "bnetza",
});

describe("pickCharger", () => {
  it("includes both ends of the window and keeps the first visit on a tie", () => {
    const route = [...shape, ...shape.toReversed()];
    const distances = cumulative(route);
    const station = charger("twice", 6.96 + 20 * 0.0142, 150);
    const first = distances[20] as number;
    const last = distances[181] as number;
    expect(pickCharger([station], route, distances, first, last)?.alongM).toBe(first);
    expect(pickCharger([station], route, distances, first + 1, last)?.alongM).toBe(last);
    expect(pickCharger([station], route, distances, first, first)?.alongM).toBe(first);
    expect(pickCharger([station], route, distances, first + 1, first + 2)).toBeUndefined();
  });

  it("accepts exactly 1500 m of detour after a skip, but no more", () => {
    const route: LngLat[] = [
      [0, -1],
      [0, 0],
    ];
    const distances = cumulative(route);
    const pick = (lat: number) =>
      pickCharger([{ ...charger("edge", 0, 150), lngLat: [0, lat] }], route, distances, 0, 120_000);
    const limit = 1500 / EARTH_RADIUS_M / (Math.PI / 180);
    expect(pick(limit)?.alongM).toBe(distances[1]);
    expect(pick(limit + 1e-12)).toBeUndefined();
  });

  it("skips distant stretches even inside the search window", () => {
    const route: LngLat[] = Array.from({ length: 5000 }, (_, i) => [6 + i * 0.001, 50.94]);
    const distances = cumulative(route);
    let reads = 0;
    const counted = new Proxy(route, {
      get(target, key) {
        if (key !== "length") reads++;
        return Reflect.get(target, key);
      },
    });
    const stop = pickCharger([charger("near", 9, 150)], counted, distances, 100_000, 300_000);
    expect(stop?.alongM).toBe(distances[3000]);
    expect(reads).toBeLessThan(200);
  });

  it("takes a high-power charger over a slower one further along, near the route", () => {
    const stop = pickCharger(
      [
        charger("slow", 7.6, 22, false),
        charger("early", 7.4, 150),
        charger("late", 7.8, 50),
        charger("too-late", 8.3, 300),
        { ...charger("far-off", 7.85, 300), lngLat: [7.85, 51.1] },
      ],
      shape,
      cum,
      30_000,
      70_000,
    );
    expect(stop?.location.id).toBe("early");
  });

  it("among chargers of one class, the one furthest along; for the last stop, the middle", () => {
    const options = [charger("a", 7.4, 150), charger("b", 7.6, 175), charger("c", 7.8, 150)];
    expect(pickCharger(options, shape, cum, 30_000, 70_000)?.location.id).toBe("c");
    expect(pickCharger(options, shape, cum, 30_000, 70_000, "middle")?.location.id).toBe("b");
  });
});

describe("pickCharger: plugs and occupancy", () => {
  it("skips CHAdeMO-only stations and prefers one with a free point", () => {
    const chademo: ChargeLocation = {
      ...charger("chademo", 7.8, 100),
      connectors: [{ plug: "chademo", powerKw: 100, dc: true, total: 1 }],
    };
    const full: ChargeLocation = {
      ...charger("full", 7.7, 150),
      connectors: [{ plug: "ccs", powerKw: 150, dc: true, total: 2, available: 0 }],
    };
    const free: ChargeLocation = {
      ...charger("free", 7.4, 50),
      connectors: [{ plug: "ccs", powerKw: 50, dc: true, total: 2, available: 1 }],
    };
    expect(pickCharger([chademo, full, free], shape, cum, 30_000, 70_000)?.location.id).toBe(
      "free",
    );
    // a full one is still better than nothing
    expect(pickCharger([chademo, full], shape, cum, 30_000, 70_000)?.location.id).toBe("full");
  });

  it("takes only chargers with a plug of the car", () => {
    const at = (plug: "type2" | "ccs" | "chademo", powerKw: number, km: number) => ({
      ...charger(plug, 6.96 + km * 0.0142, powerKw),
      connectors: [{ plug, powerKw, dc: plug !== "type2", total: 2 }],
    });
    const all = [at("ccs", 300, 60), at("chademo", 50, 50), at("type2", 22, 40)];
    const pick = (...plugs: RouteOptions["evPlugs"]) =>
      pickCharger(all, shape, cum, 30_000, 70_000, "far", plugs)?.location.id;
    expect(pick("ccs")).toBe("ccs");
    expect(pick("chademo", "type2")).toBe("chademo");
    // slow charging only for a car that can't do better
    expect(pick("type2")).toBe("type2");
  });
});

const battery = (
  evRangeKm: number,
  evStartPct = 100,
  evReservePct = 20,
  own: Partial<RouteOptions> = {},
) => batteryOf({ ...DEFAULT_ROUTE_OPTIONS, evRangeKm, evStartPct, evReservePct, ...own });
/** A drive of this length that uses exactly the range the driver typed. */
const steady = (totalM: number): Use => ({ cum: [0, totalM], low: [0, totalM], high: [0, totalM] });
/** Shares as percent, as the plan shows them after a drive that used much. */
const percent = ({ stops, arrive }: ReturnType<typeof chargePlan>) => ({
  stops: stops.map((s) => [
    Math.round(s.arrive[0] * 100),
    Math.round(s.leave * 100),
    s.minutes?.[1],
  ]),
  arrive: Math.round(arrive[0] * 100),
});

describe("stoppedMinutes", () => {
  const charge = { suggested: true, minutes: [15, 15] as Span };
  const legs = [1800, 1800];
  const leave = { arriveBy: false };

  it("counts a suggested charge against the wait at a later pickup", () => {
    const pickup = { visit: { leaveAfter: 90 * 60_000 } };
    expect(stoppedMinutes([charge, pickup], legs, leave, 0)).toEqual([60, 60]);
    expect(stoppedMinutes([pickup, charge], legs, leave, 0)).toEqual([75, 75]);
    expect(stoppedMinutes([charge, pickup], [undefined, 1800], leave, 0)).toBeUndefined();
    expect(stoppedMinutes([charge, pickup], legs, leave, undefined)).toBeUndefined();
  });

  it("works backwards from an arrival time, allowing for an earlier appointment", () => {
    const arrive = { time: 150 * 60_000, arriveBy: true };
    const appointment = { visit: { arriveBy: 60 * 60_000 } };
    expect(stoppedMinutes([charge, appointment], legs, arrive, 0)).toEqual([75, 75]);
    expect(stoppedMinutes([appointment, charge], legs, arrive, 0)).toEqual([60, 60]);
  });
});

describe("chargePlan", () => {
  it("only credits what fits in a stay and carries it to the next charger", () => {
    const plan = (stayMin: number, powerKw?: number) =>
      chargePlan(
        [
          { alongM: 200_000, powerKw, stayMin },
          { alongM: 300_000, powerKw: 150 },
        ],
        steady(400_000),
        battery(250, 100, 20, { evBatteryKwh: 50 }),
      );
    // At 50 kW the 20 kWh take 28.24 minutes. Five minutes add only 3.54 kWh.
    const short = plan(5, 50);
    expect(short.stops[0]?.extraMin).toBe(24);
    expect(short.stops[0]?.leave).toBeCloseTo(0.271);
    expect(short.stops[1]?.arrive).toEqual([0, 0]);
    const long = plan(45, 50);
    expect(long.stops[0]?.extraMin).toBeUndefined();
    expect(long.stops[0]?.leave).toBe(0.6);
    expect(long.stops[1]?.arrive).toEqual([0.2, 0.2]);
    const unknown = plan(45);
    expect(unknown.stops[0]?.minutes).toBeUndefined();
    expect(unknown.stops[0]?.leave).toBe(0.2);
    expect(unknown.stops[1]?.arrive).toEqual([0, 0]);
  });

  it("checks the unrounded time including slower charging past 80%", () => {
    // 75 to 85% needs 2.5 kWh at each rate, just over 5 min combined.
    const plan = chargePlan(
      [{ alongM: 62_500, powerKw: 200, stayMin: 5 }],
      steady(225_000),
      battery(250, 100, 20, { evBatteryKwh: 50, evMaxKw: 150 }),
    );
    expect(plan.stops[0]?.extraMin).toBe(1);
    expect(plan.stops[0]?.leave).toBeCloseTo(0.847, 3);
    expect(plan.arrive[0]).toBeLessThan(0.2);
  });

  it("uses a manual stop for the next leg without inventing its charging time", () => {
    const plan = chargePlan(
      [{ alongM: 100_000 }, { alongM: 180_000, powerKw: 150 }],
      steady(280_000),
      battery(150, 100, 20, { evBatteryKwh: 30 }),
    );
    // the last 10 km above 80 % are slow: 18 kWh at 127.5 kW and 2 at 42.5
    expect(percent(plan)).toEqual({
      stops: [
        [33, 73, undefined],
        [20, 87, 10],
      ],
      arrive: 20,
    });
  });

  it("charges what the next leg needs", () => {
    // 400 km with 250: 50 left at 200 km, the next 100 km need 20 kWh at 127.5 kW
    // ≈ 9 min; 50 left again at 300 km, 100 km more at 50 kW (42.5 kW) ≈ 28 min
    const stops = [
      { alongM: 200_000, powerKw: 150 },
      { alongM: 300_000, powerKw: 50 },
    ];
    expect(
      percent(chargePlan(stops, steady(400_000), battery(250, 100, 20, { evBatteryKwh: 50 }))),
    ).toEqual({
      stops: [
        [20, 60, 10],
        [20, 60, 30],
      ],
      arrive: 20,
    });
    // the last stop 8 km short: a short top-up, not a full charge
    const topUp = chargePlan([{ alongM: 195_000, powerKw: 150 }], steady(208_000), battery(250));
    expect(topUp.stops[0]?.minutes).toEqual([5, 5]);
    // enough left for the rest: nothing to charge
    const enough = chargePlan([{ alongM: 50_000, powerKw: 150 }], steady(100_000), battery(250));
    expect(percent(enough)).toEqual({ stops: [[80, 80, 0]], arrive: 60 });
  });

  it("starts with the charge the car has and keeps the reserve asked for", () => {
    const plan = chargePlan(
      [{ alongM: 100_000, powerKw: 150 }],
      steady(200_000),
      battery(250, 50, 10),
    );
    expect(percent(plan)).toEqual({ stops: [[10, 50, 5]], arrive: 10 });
  });

  it("counts with an own vehicle's battery and charging", () => {
    const stops = [{ alongM: 200_000, powerKw: 150 }];
    const minutes = (own: Partial<RouteOptions>) =>
      chargePlan(stops, steady(350_000), battery(250, 100, 20, own)).stops[0]?.minutes?.[1];
    // from 20 to 80 %: 23 kWh without knowing the car, at 127.5 kW
    expect(minutes({})).toBe(10);
    // 0.6 of 77 kWh, at 0.7 of 100 kW and 85 % of that
    expect(minutes({ evBatteryKwh: 77, evMaxKw: 100 })).toBe(45);
    // a car faster than the charger: the charger decides
    expect(minutes({ evBatteryKwh: 77, evMaxKw: 250 })).toBe(20);
    // only alternating current: 11 kW unless the car's own is known
    expect(minutes({ evPlugs: ["type2"] })).toBe(150);
    expect(minutes({ evPlugs: ["type2"], evMaxKw: 22 })).toBe(75);
  });

  it("never shows less than an empty battery", () => {
    const plan = chargePlan([{ alongM: 300_000, powerKw: 150 }], steady(700_000), battery(250));
    expect(plan.stops[0]).toMatchObject({ arrive: [0, 0], leave: 1 });
    expect(plan.arrive).toEqual([0, 0]);
  });

  it("charges for a drive that uses much, and says what is left after one that doesn't", () => {
    const use = { cum: [0, 300_000], low: [0, 270_000], high: [0, 330_000] };
    const plan = chargePlan([{ alongM: 150_000, powerKw: 50 }], use, battery(250));
    const [stop] = plan.stops;
    expect(stop?.arrive[0]).toBeCloseTo(0.34);
    expect(stop?.arrive[1]).toBeCloseTo(0.46);
    // 165 km and the reserve
    expect(stop?.leave).toBeCloseTo(0.86);
    expect(stop?.minutes).toEqual([20, 30]);
    expect(plan.arrive[0]).toBeCloseTo(0.2);
    expect(plan.arrive[1]).toBeCloseTo(0.32);
  });
});

describe("rangeCovers", () => {
  it("counts the charge at the start and the reserve", () => {
    expect(rangeCovers(200_000, battery(250))).toBe(true);
    expect(rangeCovers(200_001, battery(250))).toBe(false);
    expect(rangeCovers(100_000, battery(250, 60))).toBe(true);
    expect(rangeCovers(100_001, battery(250, 60))).toBe(false);
    expect(rangeCovers(225_000, battery(250, 100, 10))).toBe(true);
  });

  it("lets a car that is below the reserve already use half of what it has", () => {
    expect(rangeCovers(26_000, battery(250, 30))).toBe(false);
    expect(rangeCovers(18_000, battery(250, 15))).toBe(true);
    expect(rangeCovers(20_000, battery(250, 15))).toBe(false);
  });
});

describe("planChargingStops", () => {
  // 300 km straight east
  const long: LngLat[] = Array.from({ length: 301 }, (_, i) => [6 + i * 0.0142, 50.94]);
  /** The service has chargers at these kilometres. Returns the stretches asked about. */
  function chargersAt(...kms: number[]) {
    const asked: number[][] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const line = decodePolyline(new URL(url, "http://x").searchParams.get("line") ?? "", 5);
      const km = ([lon]: number[]) => Math.round(((lon as number) - 6) / 0.0142);
      const [from, to] = [km(line[0] as LngLat), km(line.at(-1) as LngLat)];
      asked.push([from, to]);
      const locations = kms
        .filter((k) => k >= from && k <= to)
        .map((k) => charger(`km${k}`, 6 + k * 0.0142, 150));
      return Response.json({ locations, fetched: {} });
    });
    return asked;
  }
  afterEach(() => vi.unstubAllGlobals());
  /** Every km takes as much of the range, unless told otherwise. */
  const flat = (shape: LngLat[]): Use => {
    const cum = cumulative(shape);
    return { cum, low: cum, high: cum };
  };
  const ids = async (shape: LngLat[], battery: Battery, chargedAt?: number[], use = flat(shape)) =>
    (await planChargingStops(shape, use, battery, undefined, chargedAt))?.map((s) => s.location.id);

  it("charges at stations already on the route instead of suggesting new ones", async () => {
    const asked = chargersAt();
    expect(await ids(long, battery(250), [150_000])).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("looks where the charge at the start runs out", async () => {
    const asked = chargersAt(60, 180);
    expect(await ids(long, battery(250))).toEqual(["km180"]);
    expect(asked).toEqual([[150, 201]]);
    // half full: 75 km to the first one, where 80 % isn't enough for the other 240
    asked.length = 0;
    expect(await ids(long, battery(250, 50))).toEqual(["km60", "km180"]);
    expect(asked[0]).toEqual([46, 75]);
  });

  it("stops earlier where the way there takes more", async () => {
    // the first 100 km take twice as much: 200 km of range end at km 100
    const asked = chargersAt(90, 180);
    const { cum } = flat(long);
    const uphill = { cum, low: cum, high: cum.map((m) => m + Math.min(m, 100_000)) };
    expect(await ids(long, battery(250), undefined, uphill)).toEqual(["km90", "km180"]);
    expect(asked[0]).toEqual([61, 100]);
  });

  it("goes on above 80 % or stops early only where there is no other charger", async () => {
    // from km 60: fast charging reaches km 210, a full battery km 260
    chargersAt(60, 250);
    const far: LngLat[] = Array.from({ length: 401 }, (_, i) => [6 + i * 0.0142, 50.94]);
    expect(await ids(far, battery(250, 50))).toEqual(["km60", "km250"]);
    // nothing in the last 40 % of the way it gets: an earlier one
    chargersAt(20, 150);
    expect(await ids(long, battery(250, 50))).toEqual(["km20", "km150"]);
    chargersAt(20);
    expect(await ids(long, battery(250, 50))).toBeUndefined();
  });

  it("keeps the reserve on the way to the first charger where it can", async () => {
    chargersAt(20, 35, 180);
    expect((await ids(long, battery(250, 30)))?.[0]).toBe("km20");
    chargersAt(10, 35, 180);
    expect((await ids(long, battery(250, 30)))?.[0]).toBe("km10");
    chargersAt(35);
    expect((await ids(long.slice(0, 101), battery(250, 30)))?.[0]).toBe("km35");
  });

  it("does not charge at the same place again and again", async () => {
    const asked = chargersAt(0);
    expect(await ids(long, battery(250))).toBeUndefined();
    expect(asked.length).toBeLessThan(10);
  });

  it("tells a service that doesn't answer from a stretch without chargers", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 502 }));
    await expect(planChargingStops(long, flat(long), battery(250))).rejects.toThrow(
      ChargersUnavailableError,
    );
  });
});

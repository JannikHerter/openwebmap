import { RateLimiter } from "@openwebmap/shared/limits";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, it } from "vitest";
import { distanceM, type LatLon } from "../src/geo.ts";
import { HikingRoutes } from "../src/hikes.ts";
import type { MotisStop } from "../src/motis.ts";
import { type Reached, reachedStops, thinned, timetableRange } from "../src/reach.ts";
import { createApp } from "../src/server.ts";
import { Calls } from "./calls.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const HOME = { lat: 48.4, lon: 10 };
const at = (stopId: string, north: number, east = 0): MotisStop => ({
  ...{ stopId, name: stopId, modes: ["REGIONAL_RAIL"] },
  ...offset(HOME, north, east),
});
const [STATION, NEAR, FAR] = [at("station", 300), at("near", 20_000), at("far", 60_000)];
const START = Date.parse("2027-01-13T08:00:00Z");
const MIN = 60_000;

/** One train an hour, at half past: 20 minutes to the near stop, 40 to the far one. */
class Trains extends FakeMotis {
  searched: number[] = [];
  modes: Array<string | undefined> = [];
  trains = [START + 30 * MIN];
  constructor(stops = [STATION]) {
    super(stops, () => ({ itineraries: [], direct: [] }));
  }
  async stopTimes(query: string) {
    const from = Date.parse(new URLSearchParams(query).get("time") ?? "");
    const stopId = new URLSearchParams(query).get("stopId") ?? "";
    return {
      stopTimes: this.trains
        .filter((t) => t >= from)
        .map((t) => ({
          ...{ mode: "REGIONAL_RAIL", routeShortName: "RE 5", headsign: "Far", realTime: false },
          place: { stopId, scheduledDeparture: new Date(t).toISOString() },
        })),
    };
  }
  async reachedPlaces(_id: string, time: Date, maxMinutes: number, modes?: string) {
    this.searched.push(time.getTime());
    this.modes.push(modes);
    const train = this.trains.find((t) => t >= time.getTime());
    if (train === undefined) return [];
    const wait = (train - time.getTime()) / MIN;
    return [
      { ...NEAR, minutes: wait + 20 },
      { ...FAR, minutes: wait + 40 },
    ].filter(({ minutes }) => minutes <= maxMinutes);
  }
}
const setup = (motis = new Trains()) => {
  const valhalla = new FakeValhalla([STATION]);
  return { motis, valhalla, deps: { motis: motis.asMotis(), valhalla } };
};
const query = { from: HOME, time: START, maxS: 3600 };
const serve = (motis = new Trains(), more = {}) => {
  const app = createApp({ ...setup(motis).deps, maxPrePostS: 1800, maxDirectS: 7200, ...more });
  return (params: string) => app.request(`/api/v1/reach?lat=48.4&lon=10&time=${START}&${params}`);
};

it("leaves just in time for the train, and counts the walk to it", async () => {
  const { motis, deps } = setup();
  const reached = (await reachedStops(deps, query)) as Reached[];
  // the walk of 250 s is 5 min, as in a plan
  expect(reached.map((r) => r.travelS / 60)).toEqual([25, 45]);
  expect(motis.searched).toEqual([START + 30 * MIN]);
});

it("searches from some departures of every line, far apart, a few dozen at most", async () => {
  const motis = new Trains();
  motis.trains = Array.from({ length: 80 }, (_, i) => START + i * MIN);
  await reachedStops(setup(motis).deps, query);
  expect(motis.searched).toHaveLength(24);
  // all within the hour in which one leaves, and over all of it
  const leave = motis.searched.map((t) => (t - START) / MIN - 5);
  expect(Math.min(...leave)).toBeLessThan(5);
  expect(Math.min(...leave)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...leave)).toBeGreaterThan(54);
  expect(Math.max(...leave)).toBeLessThan(60);
});

it("boards a line at the nearest of its stops", async () => {
  const motis = new Trains([at("next one", 900), STATION]);
  const boarded: string[] = [];
  const search = motis.reachedPlaces.bind(motis);
  motis.reachedPlaces = (id, ...rest) => {
    boarded.push(id);
    return search(id, ...rest);
  };
  await reachedStops(setup(motis).deps, query);
  expect(boarded).toEqual(["station"]);
});

it("says why nothing is in reach", async () => {
  expect(await reachedStops(setup(new Trains([FAR])).deps, query)).toBe("no-stops");
  const night = new Trains();
  night.trains = [START + 90 * MIN];
  expect(await reachedStops(setup(night).deps, query)).toBe("no-departures");
  expect(night.searched).toEqual([]);
  // trains only, and there are only buses
  const bus = { ...query, modes: "BUS,TRAM" };
  expect(await reachedStops(setup().deps, bus)).toBe("no-departures");
});

it("waits for its turn before every search, and asks no more when the client is gone", async () => {
  const motis = new Trains();
  motis.trains = [START + 10 * MIN, START + 30 * MIN, START + 50 * MIN];
  const gone = new AbortController();
  let turns = 0;
  const turn = <T>(ask: () => Promise<T>) => {
    if (++turns === 2) gone.abort();
    return ask();
  };
  await expect(
    reachedStops({ ...setup(motis).deps, turn }, query, gone.signal),
  ).rejects.toThrowError(/abort/i);
  expect(turns).toBe(2);
  expect(motis.searched).toHaveLength(2);
});

it("becomes coarser instead of longer, and keeps the stop with the most time left", () => {
  const stops = Array.from({ length: 400 }, (_, i) => ({
    ...offset(HOME, (i % 20) * 300, Math.floor(i / 20) * 300),
    travelS: 3600 - i,
  }));
  const all = thinned(stops, 3600, 1.3, 1000);
  const few = thinned(stops, 3600, 1.3, 50);
  expect(all.length).toBeGreaterThan(300);
  expect(few.length).toBeLessThanOrEqual(50);
  expect(few.length).toBeGreaterThan(5);
  const best = few.reduce((a, b) => (a[2] > b[2] ? a : b));
  expect(best[2]).toBe(399);
  const last = stops[399] as Reached;
  expect(distanceM({ lon: best[0], lat: best[1] }, last)).toBeLessThan(5);
});

it("knows from MOTIS' settings which days there are", () => {
  const config = "server:\n  port: 8080\ntimetable:\n  first_day: 2026-12-25\n  num_days: 60\n";
  expect(timetableRange(config)).toEqual({
    from: Date.parse("2026-12-25"),
    until: Date.parse("2027-02-23"),
  });
  expect(timetableRange("")).toBeUndefined();
});

it("the endpoint answers the stops, with the metres one can still walk", async () => {
  const res = await serve()("max=3600");
  expect(res.status).toBe(200);
  const { stops } = (await res.json()) as { stops: number[][] };
  // never more than 20 minutes on foot, however much time is left
  const most = Math.round((1200 * 1.2) / 1.3);
  expect(stops.map((s) => s[2])).toEqual([most, Math.round((900 * 1.2) / 1.3)]);
  expect(await (await serve(new Trains([]))("max=3600")).json()).toEqual({
    stops: [],
    none: "no-stops",
  });
});

it("the endpoint answers areas, the largest first, and searches once for the same question", async () => {
  const motis = new Trains();
  const ask = serve(motis);
  const res = await ask("contours=20,40,60&transitModes=REGIONAL_RAIL");
  const areas = (await res.json()) as {
    features: Array<{ properties: { contour: number }; geometry: { coordinates: unknown[] } }>;
  };
  // the start alone; with the near stop; with both
  expect(areas.features.map((f) => [f.properties.contour, f.geometry.coordinates.length])).toEqual([
    [60, 3],
    [40, 2],
    [20, 1],
  ]);
  expect(await (await ask("contours=20,40,60&transitModes=REGIONAL_RAIL")).json()).toEqual(areas);
  expect(motis.modes).toEqual(["REGIONAL_RAIL"]);
});

it("the endpoint says that a day is outside the timetable, without a search", async () => {
  const motis = new Trains();
  const timetable = { from: START - 86_400_000 * 30, until: START };
  const res = await serve(motis, { timetable })("contours=30");
  expect(await res.json()).toMatchObject({
    ...{ type: "FeatureCollection", features: [], none: "outside-timetable" },
    timetable,
  });
  expect(motis.searched).toEqual([]);
});

it("the endpoint refuses what it can't answer, and too much of it", async () => {
  const limits = { plans: new RateLimiter(30, 0.5), sharing: new RateLimiter(1, 0.001) };
  const ask = serve(new Trains(), { limits });
  for (const bad of ["max=99999", "contours=30,900", "contours=x", "contours=5,6,7,8,9"])
    expect((await ask(bad)).status, bad).toBe(400);
  expect((await ask("max=3600&transitModes=a%26b")).status).toBe(400);
  const app = createApp({ ...setup().deps, maxPrePostS: 1800, maxDirectS: 7200 });
  expect((await app.request("/api/v1/reach?lat=x&lon=10&max=3600")).status).toBe(400);
  expect((await app.request("/api/v1/reach?max=3600")).status).toBe(400);
  expect((await ask("max=3600")).status).toBe(200);
  // (known already: costs nothing)
  expect((await ask("max=3600")).status).toBe(200);
  expect((await ask("max=1800")).status).toBe(429);
});

it("the endpoints keep two areas and two hikes per client, and a hike of somebody else waits for one area", async () => {
  const held: Array<() => void> = [];
  const calls = new Calls();
  class Held extends Trains {
    override async stopsNear(p: LatLon, radiusM: number) {
      await new Promise<void>((go) => {
        held.push(go);
        calls.record();
      });
      return super.stopsNear(p, radiusM);
    }
  }
  const trail = [HOME, FAR].map((p): [number, number] => [p.lon, p.lat]);
  const hikingRoutes = new HikingRoutes([
    { id: "r1", name: "Trail", lengthM: 60_000, line: encodePolyline(trail, 5) },
  ]);
  const { deps } = setup(new Held());
  const app = createApp({ ...deps, maxPrePostS: 1800, maxDirectS: 7200, hikingRoutes });
  const done: string[] = [];
  const ask = async (name: string, path: string, client: string) => {
    const res = await app.request(`/api/v1/${path}`, { headers: { "x-client-ip": client } });
    done.push(`${name} ${res.status}`);
  };
  const area = (max: number) => `reach?lat=48.4&lon=10&time=${START}&max=${max}`;
  // (one network's addresses are one client)
  const first = ask("first", area(1800), "2001:db8:1:2::1");
  await calls.waitFor();
  const second = ask("second", area(2400), "2001:db8:1:2::2");
  const third = ask("third", area(3000), "2001:db8:1:2::3");
  // (there is no such route: it is enough to see that they had their turn)
  const hike = "hikes/route?id=r9&lat=48&lon=10";
  const hikes = [1, 2, 3].map((n) => ask(`hike ${n}`, hike, "198.51.100.7"));
  await Promise.all([second, hikes[0]]);
  // (503 for a hike would tell the apps that there are none here)
  expect(done).toEqual(["second 503", "hike 1 429"]);
  held.shift()?.();
  await Promise.all([first, hikes[1], calls.waitFor(2)]);
  expect(done.slice(2).sort()).toEqual(["first 200", "hike 2 404"]);
  held.shift()?.();
  await Promise.all([third, hikes[2]]);
  expect(done.slice(4).sort()).toEqual(["hike 3 404", "third 200"]);
});

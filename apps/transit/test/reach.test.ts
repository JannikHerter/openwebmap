import { expect, it } from "vitest";
import { distanceM } from "../src/geo.ts";
import type { MotisStop } from "../src/motis.ts";
import { thinned, transitReach } from "../src/reach.ts";
import { createApp } from "../src/server.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const HOME = { lat: 48.4, lon: 10 };
const at = (stopId: string, north: number): MotisStop => ({
  ...{ stopId, name: stopId, modes: ["REGIONAL_RAIL"] },
  ...offset(HOME, north, 0),
});
const [STATION, NEAR, FAR] = [at("station", 300), at("near", 20_000), at("far", 60_000)];
const START = new Date("2027-01-13T08:00:00Z");

/** A train at half past: the later one leaves, the sooner one is there (the far stop, late). */
class Trains extends FakeMotis {
  left: number[] = [];
  constructor() {
    super([STATION], () => ({ itineraries: [], direct: [] }));
  }
  async oneToAll(_id: string, time: Date, maxMinutes: number) {
    this.left.push(time.getTime());
    const wait = (30 - ((time.getTime() / 60_000) % 60) + 60) % 60;
    return [
      { stop: NEAR, minutes: wait + 20 },
      { stop: FAR, minutes: wait + 40 },
    ].filter(({ minutes }) => minutes <= maxMinutes);
  }
}
const setup = () => {
  const [motis, valhalla] = [new Trains(), new FakeValhalla([STATION])];
  return { motis, valhalla, deps: { motis: motis.asMotis(), valhalla } };
};

it("leaves some time in the hour, and says how far one can still walk from the stops", async () => {
  const { motis, deps } = setup();
  const reach = await transitReach(deps, HOME, START, 3600, 100);
  expect(motis.left).toHaveLength(4);
  // the walk of 250 s to the station comes first
  expect(new Date(motis.left[0] as number).getTime()).toBeGreaterThan(START.getTime() + 240_000);
  const near = reach.find(([, lat]) => Math.abs(lat - NEAR.lat) < 1e-3);
  // never more than 20 minutes on foot, however much time is left
  expect(near?.[2]).toBe(Math.round((1200 * 1.2) / 1.3));
  // (only the departure shortly before the train gets that far)
  expect(reach.some(([, lat]) => Math.abs(lat - FAR.lat) < 1e-3)).toBe(true);
  const short = await transitReach(deps, HOME, START, 1500, 100);
  expect(short).toEqual([]);
});

it("becomes coarser instead of longer, and keeps the stop with the most time left", () => {
  const stops = Array.from({ length: 400 }, (_, i) => ({
    ...offset(HOME, (i % 20) * 300, Math.floor(i / 20) * 300),
    leftS: i,
  }));
  const all = thinned(stops, (s) => s, 1000);
  const few = thinned(stops, (s) => s, 50);
  expect(all.length).toBeGreaterThan(300);
  expect(few.length).toBeLessThanOrEqual(50);
  expect(few.length).toBeGreaterThan(5);
  const best = few.reduce((a, b) => (a[2] > b[2] ? a : b));
  expect(best[2]).toBe(399);
  expect(distanceM({ lon: best[0], lat: best[1] }, stops[399] as (typeof stops)[0])).toBeLessThan(
    5,
  );
});

it("the endpoint answers stops and refuses what it can't answer", async () => {
  const { deps } = setup();
  const app = createApp({ ...deps, maxPrePostS: 1800, maxDirectS: 7200 });
  const ask = (more: string) => app.request(`/api/v1/reach?lat=48.4&lon=10&${more}`);
  const ok = await ask(`time=${START.getTime()}&max=3600`);
  expect(ok.status).toBe(200);
  expect(((await ok.json()) as { stops: unknown[] }).stops.length).toBeGreaterThan(0);
  expect((await ask("max=99999")).status).toBe(400);
  expect((await app.request("/api/v1/reach?lat=x&lon=10&max=3600")).status).toBe(400);
});

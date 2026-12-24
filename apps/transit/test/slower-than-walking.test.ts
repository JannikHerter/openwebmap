import { describe, expect, it } from "vitest";
import type { MotisItinerary, MotisPlan } from "../src/motis.ts";
import { plan } from "../src/plan.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const T0 = Date.parse("2026-12-28T22:30:00Z");
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

/** A bus from stop A to stop B, without the walks. */
function trip(minutes: number): MotisItinerary {
  const at = { startTime: iso(T0), endTime: iso(T0 + minutes * 60_000), duration: minutes * 60 };
  const stop = (id: string) => ({ name: id, stopId: id, lat: 0, lon: 0 });
  const leg = {
    mode: "BUS",
    from: stop("A"),
    to: stop("B"),
    ...at,
    scheduledStartTime: at.startTime,
    scheduledEndTime: at.endTime,
    realTime: false,
    legGeometry: { points: "", precision: 7, length: 0 },
  };
  return { ...at, transfers: 0, legs: [leg] };
}

/** Plans a trip as the apps do, with MOTIS answering trips of these minutes. */
async function ask(km: number, minutes: number[], extra: Record<string, string> = {}) {
  const from = { lat: 48.88, lon: 2.35 };
  const to = offset(from, 0, km * 1000);
  const a = { stopId: "A", name: "A", ...offset(from, 0, 200), modes: ["BUS"] };
  const b = { stopId: "B", name: "B", ...offset(to, 0, -200), modes: ["BUS"] };
  const answer = (): MotisPlan => ({ direct: [], itineraries: minutes.map(trip) });
  const valhalla = new FakeValhalla([a, b]);
  const motis = new FakeMotis([a, b], answer).asMotis();
  const res = await plan(
    { motis, valhalla, maxPrePostS: 1800, maxDirectS: 7200 },
    new URLSearchParams({
      fromPlace: `${from.lat},${from.lon}`,
      toPlace: `${to.lat},${to.lon}`,
      time: iso(T0),
      directModes: "WALK",
      maxDirectTime: "3600",
      numItineraries: "1",
      ...extra,
    }),
  );
  return {
    trips: res.itineraries.map((i) => i.duration / 60),
    walks: res.direct.map((d) => Math.round(d.duration / 60)),
    routes: valhalla.calls.filter((c) => c === "route pedestrian").length,
  };
}

// (the fake walks 5 km in 69 min)
describe("trips that take three times as long as walking", () => {
  it("shows the walk instead", async () => {
    expect(await ask(5, [280, 295])).toMatchObject({ trips: [], walks: [69] });
  });

  it("drops them next to better ones, without a walk that is slower than those", async () => {
    expect(await ask(5, [45, 846])).toMatchObject({ trips: [45], walks: [] });
    expect(await ask(5, [90, 846])).toMatchObject({ trips: [90], walks: [69] });
  });

  it("keeps the only bus where the walk is long", async () => {
    // slower than walking, but one may want to sit
    expect(await ask(5, [180])).toMatchObject({ trips: [180], walks: [] });
    // 12 km are 167 min on foot: more than anyone is told to walk
    expect(await ask(12, [600])).toMatchObject({ trips: [600], walks: [] });
  });

  it("looks for a walk only when a trip could be that slow", async () => {
    expect((await ask(5, [45, 60])).routes).toBe(0);
  });

  it("drops them on later pages too, where no direct way is shown", async () => {
    const later = { pageCursor: "LATER|1798500000" };
    expect(await ask(5, [45, 846], later)).toMatchObject({ trips: [45], walks: [] });
    expect(await ask(5, [846], later)).toMatchObject({ trips: [], walks: [] });
  });

  it("leaves wheelchair plans alone: nobody checked the walk for steps", async () => {
    const chair = { pedestrianProfile: "WHEELCHAIR" };
    expect(await ask(5, [280], chair)).toMatchObject({ trips: [280], walks: [] });
  });
});

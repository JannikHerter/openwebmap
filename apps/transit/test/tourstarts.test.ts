import { describe, expect, it } from "vitest";
import type { LatLon } from "../src/geo.ts";
import { CarParks } from "../src/parkride.ts";
import { createApp } from "../src/server.ts";
import { hikingOptions, tourStarts } from "../src/tourstarts.ts";
import type { Costing } from "../src/valhalla.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const GOAL = { lat: 51.7991, lon: 10.6156 }; // the Brocken

/** A Valhalla that records the costing options of its matrices. */
class OptionsValhalla extends FakeValhalla {
  options: Array<Record<string, unknown> | undefined> = [];
  override async matrix(
    sources: LatLon[],
    targets: LatLon[],
    costing: Costing,
    _signal?: AbortSignal,
    _pairs?: number,
    options?: Record<string, unknown>,
  ) {
    this.options.push(options);
    return super.matrix(sources, targets, costing);
  }
}

function setup() {
  // walking at 1.2 m/s: 2 km = 28 min, 6 km = 83 min, 12 km = 168 min, 14 km = 194 min
  const near = { stopId: "a1", name: "Schierke", ...offset(GOAL, 0, 6000), modes: ["BUS"] };
  const platform = { stopId: "a2", name: "Schierke", ...offset(GOAL, 0, 6050), modes: ["BUS"] };
  const summit = { stopId: "b", name: "Brocken", ...offset(GOAL, 0, 100), modes: ["RAIL"] };
  const far = { stopId: "c", name: "Torfhaus", ...offset(GOAL, 12_000, 0), modes: ["BUS"] };
  const tooFar = { stopId: "d", name: "Bad Harzburg", ...offset(GOAL, 14_000, 0), modes: ["BUS"] };
  const carParks = new CarParks([
    { id: "w1", name: "Wanderparkplatz", ...offset(GOAL, -2000, 0), parkRide: false, hiking: true },
    { id: "w2", name: "P+R", ...offset(GOAL, -2100, 0), parkRide: true, hiking: false },
  ]);
  const motis = new FakeMotis([near, platform, summit, far, tooFar], () => ({
    direct: [],
    itineraries: [],
  }));
  const valhalla = new OptionsValhalla([]);
  return { deps: { motis: motis.asMotis(), valhalla, carParks }, valhalla };
}

describe("tourStarts", () => {
  it("times the stops (one per name) and hikers' car parks within the hike, quickest first", async () => {
    const { deps, valhalla } = setup();
    const found = await tourStarts(deps, GOAL, 3 * 3600, 4);
    expect(found.stops.map((s) => [s.name, s.id, Math.round(s.timeS / 60)])).toEqual([
      ["Brocken", "b", 1],
      ["Schierke", "a1", 83],
      ["Torfhaus", "c", 168],
    ]);
    expect(found.carParks.map((c) => c.id)).toEqual(["w1"]);
    // with a hike's costing at the chosen SAC level
    expect(valhalla.options[0]).toEqual(hikingOptions(4, 1.2));
    expect(hikingOptions(9, 1.2)).toMatchObject({ pedestrian: { max_hiking_difficulty: 6 } });
  });

  it("is served with the hiking level checked", async () => {
    const { deps } = setup();
    const app = createApp({ ...deps, maxPrePostS: 1800, maxDirectS: 7200 });
    const res = await app.request(`/api/v1/tour-starts?lat=${GOAL.lat}&lon=${GOAL.lon}&sac=2`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { stops: unknown[] }).stops).toHaveLength(3);
    // a stop at the goal is no start: left out before the quickest are chosen
    const min = await app.request(`/api/v1/tour-starts?lat=${GOAL.lat}&lon=${GOAL.lon}&min=1200`);
    expect(((await min.json()) as { stops: Array<{ id: string }> }).stops.map((s) => s.id)).toEqual(
      ["a1", "c"],
    );
    expect((await app.request(`/api/v1/tour-starts?lat=1&lon=1&min=99999`)).status).toBe(400);
    expect((await app.request(`/api/v1/tour-starts?lat=1&lon=1&sac=7`)).status).toBe(400);
    expect((await app.request(`/api/v1/tour-starts?lat=1&lon=1&max=99999`)).status).toBe(400);
  });
});

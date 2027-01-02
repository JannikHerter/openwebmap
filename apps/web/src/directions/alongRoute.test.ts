import type { ChargeLocation } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as charging from "../charging/charging.ts";
import { type LngLat, lineLength, snapToLine } from "../lib/geo.ts";
import * as facilities from "../place/facilities.ts";
import type { Place } from "../search/photon.ts";
import * as photon from "../search/photon.ts";
import {
  type AlongPlace,
  alongTheLine,
  insertIndex,
  lineToSend,
  namedStopsAhead,
  samplePoints,
  searchAlongRoute,
} from "./alongRoute.ts";
import { findDetours, groupAlong } from "./detours.ts";
import * as planning from "./stopPlanning.ts";
import type { Maneuver, RouteOptions } from "./valhalla.ts";
import * as router from "./valhalla.ts";

// a 22 km straight line north (0.2° latitude)
const line: LngLat[] = Array.from({ length: 21 }, (_, i) => [7, 50 + i * 0.01]);
const place = (id: string, lngLat: LngLat): Place => ({ id, name: id, lngLat });

describe("search along the route", () => {
  it("samples overlapping circles along the whole route", () => {
    const { points, radiusKm } = samplePoints(line);
    expect(points[0]).toEqual(line[0]);
    expect(points.at(-1)?.[1]).toBeCloseTo(50.2, 6);
    // spacing between samples is covered by two radii
    const spacingKm = 22.2 / (points.length - 1);
    expect(radiusKm * 2).toBeGreaterThanOrEqual(spacingKm);
  });

  it("keeps places near the line, once, in route order", () => {
    const result = alongTheLine(line, [
      place("late", [7.001, 50.15]),
      place("early", [6.999, 50.02]),
      place("early", [6.999, 50.02]),
      place("far", [7.1, 50.1]), // ~7 km east
    ]);
    expect(result.map((p) => p.id)).toEqual(["early", "late"]);
    expect(result[0]?.offRouteM).toBeLessThan(100);
  });

  it("keeps a top name match ahead of the car even with four earlier, lower-ranked matches", async () => {
    const planned = place("via", [7, 50.14]);
    const lookup = vi.spyOn(photon, "search").mockResolvedValue({
      places: [
        place("behind", [7, 50.09]),
        place("far", [7.2, 50.14]),
        planned,
        place("store", [7.04, 50.17]),
        place("a", [7, 50.11]),
        place("b", [7, 50.12]),
        place("c", [7, 50.13]),
        place("d", [7, 50.15]),
      ],
    });
    try {
      const snap = snapToLine(line, [7, 50.1]);
      if (!snap) throw new Error("Missing start");
      const found = await namedStopsAhead(
        "store",
        line,
        snap,
        [planned],
        new AbortController().signal,
      );
      expect(found.map((p) => p.id)).toEqual(["a", "b", "c", "store"]);
      expect(found.at(-1)?.alongM).toBeGreaterThan(18_000);
    } finally {
      lookup.mockRestore();
    }
  });

  it("skips the register for long routes, names and filtered toilet searches", async () => {
    const index = vi
      .spyOn(photon, "placesAlong")
      .mockResolvedValue({ places: [], total: 0, complete: true });
    const feed = vi.spyOn(facilities, "fetchFacilities").mockResolvedValue([]);
    onTestFinished(() => {
      index.mockRestore();
      feed.mockRestore();
    });
    const osmTags = ["amenity:toilets"];
    await searchAlongRoute(
      [
        [7, 45],
        [7, 50],
      ],
      { osmTags },
    );
    await searchAlongRoute(line, { osmTags, name: "Station" });
    await searchAlongRoute(line, { osmTags, extra: ["fee:no"] });
    expect(index).toHaveBeenCalledTimes(3);
    expect(feed).not.toHaveBeenCalled();
  });

  it("inserts a stop before the first later waypoint", () => {
    const waypoints: LngLat[] = [
      [7, 50],
      [7, 50.1],
      [7, 50.2],
    ];
    expect(insertIndex(line, waypoints, 5_000)).toBe(1);
    expect(insertIndex(line, waypoints, 15_000)).toBe(2);
  });

  it("sends a line that fits into a request and says how far off it may be", () => {
    expect(lineToSend(line).offM).toBe(50);
    // 3,000 km of bends every kilometre
    const long: LngLat[] = Array.from({ length: 6000 }, (_, i) => [
      i * 0.007,
      50 + 0.002 * Math.sin(i) + Math.sin(i / 100),
    ]);
    const sent = lineToSend(long);
    expect(encodeURIComponent(sent.line).length).toBeLessThanOrEqual(5500);
    expect(sent.offM).toBeGreaterThan(50);
    const near = decodePolyline(sent.line, 5) as LngLat[];
    for (const p of long.filter((_, i) => i % 50 === 0))
      expect(snapToLine(near, p)?.distanceM).toBeLessThanOrEqual(sent.offM * 1.5);
  });
});

describe("charging along the route", () => {
  const query = { osmTags: ["amenity:charging_station"] };
  const station = (id: string, lat: number): ChargeLocation => ({
    id,
    name: id,
    lngLat: [7, lat],
    source: "bnetza",
    connectors: [],
  });

  it("searches long stretches once each and lists the closest sites across the whole trip", async () => {
    const far: LngLat[] = [
      [7, 45],
      [7, 50],
    ];
    const index = vi
      .spyOn(photon, "placesAlong")
      .mockResolvedValue({ places: [], total: 0, complete: true });
    const feed = vi.spyOn(charging, "fetchChargingAlong").mockImplementation(async (points) => {
      const start = points[0]?.[1] === 45;
      const sites = start
        ? Array.from({ length: 60 }, (_, i) => station(String(i), 45.01 + i * 0.001))
        : [station("Last", 50)];
      return { locations: [...sites, station("Shared", 47.55)], fetched: {} };
    });
    onTestFinished(() => {
      index.mockRestore();
      feed.mockRestore();
    });
    const answer = await searchAlongRoute(far, query);
    const parts = feed.mock.calls.map(([points]) => points);
    expect(index).toHaveBeenCalledTimes(1);
    expect(parts).toHaveLength(18);
    expect(parts.every((part) => part.length <= 2000 && lineLength(part) <= 300_000)).toBe(true);
    expect(parts.slice(1).map((part) => part[0])).toEqual(parts.slice(0, -1).map((p) => p.at(-1)));
    expect(answer.total).toBe(62);
    expect(answer.complete).toBe(true);
    expect(answer.places).toHaveLength(40);
    expect(answer.places.at(-1)?.name).toBe("Last");
    expect(answer.places.filter((p) => p.name === "Shared")).toHaveLength(1);
    expect(answer.places).toEqual(answer.places.toSorted((a, b) => a.alongM - b.alongM));
  });

  it("keeps a working source on partial failure, and never adds sites to a filtered search", async () => {
    const index = vi.spyOn(photon, "placesAlong").mockResolvedValue({
      places: [place("Mapped", [7, 50.1])],
      total: 1,
      complete: true,
    });
    const feed = vi.spyOn(charging, "fetchChargingAlong").mockRejectedValue(new Error("offline"));
    onTestFinished(() => {
      index.mockRestore();
      feed.mockRestore();
    });
    const mapped = await searchAlongRoute(line, query);
    expect(mapped.places.map((p) => p.name)).toEqual(["Mapped"]);
    expect(mapped.complete).toBe(false);
    await searchAlongRoute(line, { ...query, extra: ["fee:no"] });
    await searchAlongRoute(line, { name: "Hub" });
    expect(feed).toHaveBeenCalledTimes(1);
    feed.mockResolvedValue({ locations: [station("Extra", 50.15)], fetched: {} });
    index.mockRejectedValue(new Error("unavailable"));
    const extra = await searchAlongRoute(line, query);
    expect(extra.places.map((p) => p.name)).toEqual(["Extra"]);
    expect(extra.complete).toBe(false);
  });
});

describe("what a stop costs", () => {
  const at = (alongM: number): AlongPlace => ({
    ...place(`${alongM}`, [7, 50 + alongM / 111_195]),
    ...{ alongM, offRouteM: 0 },
  });

  it("asks for places near each other together, never across a stop", () => {
    const places = [1, 2, 3, 30, 60, 61].map((km) => at(km * 1000));
    const groups = (stopsM: number[]) =>
      groupAlong(places, 50_000, stopsM).map((g) => g.map((p) => p.alongM / 1000));
    expect(groups([])).toEqual([
      [1, 2, 3, 30],
      [60, 61],
    ]);
    expect(groups([2_500])).toEqual([
      [1, 2],
      [3, 30],
      [60, 61],
    ]);
    // a matrix of 10 × 10 is the most the router answers
    const many = Array.from({ length: 20 }, (_, i) => at(i));
    expect(groupAlong(many, 50_000, []).map((g) => g.length)).toEqual([9, 9, 2]);
  });

  const maneuver = (from: number, to: number, timeS: number, stop?: number) =>
    ({ beginShapeIndex: from, endShapeIndex: to, timeS, stop }) as Maneuver;

  /** 1,000 s to each place and on from it, `straight` without one; no way from source `missed`. */
  async function detours(
    ms: Maneuver[],
    alongM: number[],
    straight: number,
    {
      missed,
      own = {},
      walk,
      alternative = false,
    }: {
      missed?: number;
      own?: Partial<RouteOptions>;
      walk?: LngLat[];
      alternative?: boolean;
    } = {},
  ) {
    const ends: string[] = [];
    const matrix = vi.spyOn(planning, "travelTimes").mockImplementation(async (from, to) => {
      ends.push(`${from[0]?.[1].toFixed(2)} - ${to.at(-1)?.[1].toFixed(2)}`);
      const time = (i: number, j: number) => (!i && j === to.length - 1 ? straight : 1000);
      return from.map((_, i) => to.map((_, j) => (i === missed ? null : time(i, j))));
    });
    const seconds: Array<number | null> = [];
    try {
      await findDetours(
        { shape: walk ?? line, maneuvers: ms, alternative },
        alongM.map(at),
        { mode: walk ? "pedestrian" : "auto", options: own as RouteOptions, live: true },
        (_, s) => void seconds.push(s),
        new AbortController().signal,
      );
    } finally {
      matrix.mockRestore();
    }
    return { seconds, ends };
  }

  it("is the way there and on, minus the way without it", async () => {
    const { seconds, ends } = await detours([maneuver(0, 20, 1500)], [5_000], 1500);
    expect(seconds).toEqual([500]);
    expect(ends).toEqual(["50.00 - 50.18"]);
  });

  it("starts and ends at the trip's stops: going to them costs nothing more", async () => {
    const trip = [maneuver(0, 10, 900), maneuver(10, 10, 0, 1), maneuver(10, 20, 900)];
    const { ends } = await detours(trip, [9_000, 13_000], 1500);
    expect(ends).toEqual(["50.00 - 50.10", "50.10 - 50.20"]);
  });

  it("allows a different street all the way to the end of a short walk", async () => {
    const walk = line.slice(0, 4); // 3.3 km
    // The default walk can avoid a busy road both before and after the stop. The matrix ignores it.
    const start = await detours([maneuver(0, 3, 1620)], [0, 400], 1500, { walk });
    expect(start.ends).toEqual(["50.00 - 50.03"]);
    expect(start.seconds).toEqual([500, 500]);
    // The two extra minutes of a chosen alternative don't count against the stop.
    const end = await detours([maneuver(0, 3, 1620)], [3200], 1500, { walk, alternative: true });
    expect(end.ends).toEqual(["50.00 - 50.03"]);
    expect(end.seconds).toEqual([380]);
    // On a longer walk the matrix stays local.
    expect((await detours([maneuver(0, 20, 15000)], [0], 1500, { walk: line })).ends).toEqual([
      "50.00 - 50.01",
    ]);
  });

  it("compares with the chosen route where that is slower than the router's", async () => {
    expect((await detours([maneuver(0, 20, 1900)], [12_000], 1500)).seconds).toEqual([100]);
    // (a little is only timed differently)
    expect((await detours([maneuver(0, 20, 1600)], [12_000], 1500)).seconds).toEqual([500]);
  });

  it("asks for a route where the matrix misses the way to a service area", async () => {
    const trip = vi.spyOn(router, "tripTime").mockResolvedValue(2100);
    const missed = await detours([maneuver(0, 20, 1500)], [5_000, 6_000], 1500, { missed: 1 });
    expect(missed.seconds).toEqual([600, 500]);
    expect(trip.mock.calls.map(([points]) => points[1])).toEqual([at(5_000).lngLat]);
    trip.mockRestore();
  });

  it("compares like with like for a driver with a motorway speed of their own", async () => {
    // the route's time has it, the matrix doesn't: 400 s slower is the driver, not the route
    const own = { vehicle: "car", speeds: { auto: 90 } } as const;
    const { seconds } = await detours([maneuver(0, 20, 1900)], [5_000], 1500, { own });
    expect(seconds).toEqual([500]);
  });
});

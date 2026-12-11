import { describe, expect, it } from "vitest";
import { DEFAULT_ROUTE_OPTIONS, type Route } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import type { TransitTime } from "../state.tsx";
import type { TransitItinerary, TransitQuery } from "../transit/motis.ts";
import { type DesignDeps, designTour, hikingDay, type StartDto, spread } from "./design.ts";

const H = 3_600_000;
const M = 60;
const T0 = Date.UTC(2026, 11, 12, 7, 0);
const HOME: LngLat = [10.0, 52.0];
const GOAL: Place = { id: "peak", name: "Brocken", lngLat: [10.6156, 51.7991] };

const stop = (id: string, timeS: number, lon = 10.6, lat = 51.8): StartDto => ({
  id,
  name: id,
  lat,
  lon,
  timeS,
});
const itinerary = (start: number, end: number): TransitItinerary => ({
  id: `${start}`,
  start,
  end,
  durationS: (end - start) / 1000,
  transfers: 0,
  realTime: false,
  cancelled: false,
  legs: [{ kind: "transit" } as TransitItinerary["legs"][number]],
});
const route = (timeS: number) => ({ timeS, shape: [] }) as unknown as Route;

function deps(
  stops: StartDto[],
  carParks: StartDto[],
  plan: (q: TransitQuery, stopId: string) => TransitItinerary[],
  hike: (from: string, to: string) => number,
): DesignDeps & { queries: TransitQuery[] } {
  const queries: TransitQuery[] = [];
  const idAt = (p: LngLat | undefined) =>
    [...stops, ...carParks].find((x) => x.lon === p?.[0] && x.lat === p?.[1])?.id ?? "";
  return {
    queries,
    starts: async () => ({ stops, carParks }),
    plan: async (q) => {
      queries.push(q);
      return { itineraries: plan(q, idAt(q.from === HOME ? q.to : q.from)) };
    },
    drive: async (_from, to) => route(to[1] > 51.85 ? 2 * 3600 : 3600),
    hike: async (points) => route(hike(idAt(points[0]), idAt(points[points.length - 1]))),
  };
}

const input = (approach: "transit" | "car", time: TransitTime = { arriveBy: false }) => ({
  goal: GOAL,
  home: HOME,
  approach,
  time,
  options: { ...DEFAULT_ROUTE_OPTIONS, hikeDifficulty: 3, sharing: true, parkRide: true },
});

describe("hikingDay", () => {
  it("starts now in the morning, else at 08:00 (the next day after 10:00)", () => {
    const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
    expect(hikingDay(at(12, 7, 30))).toBe(at(12, 7, 30));
    expect(hikingDay(at(12, 18, 20))).toBe(at(13, 8));
    expect(hikingDay(at(12, 0, 30))).toBe(at(12, 8));
  });
});

describe("spread", () => {
  it("takes the quickest hikes of at least 20 min, one per place", () => {
    const list = [
      stop("summit", 5 * M, 10.6),
      stop("Königswinter Bf", 33 * M, 7.2),
      stop("Königswinter Fähre", 39 * M, 7.201),
      stop("Rhöndorf", 50 * M, 7.22),
    ];
    expect(spread(list, "stop").map((s) => s.place.name)).toEqual(["Königswinter Bf", "Rhöndorf"]);
  });
});

describe("designTour", () => {
  it("by public transport, pairs a start with an end only when the way back priced is caught", async () => {
    // A: 1 h there, 2 h hike; B: 2.5 h there, 1 h hike. The ways back are asked for from
    // when the quickest (via A) reaches the goal: 3 h, so from A at 5 h and from B at 4 h
    const a = stop("A", 2 * 3600, 10.5);
    const b = stop("B", 3600, 10.7);
    const d = deps(
      [stop("S", 5 * M), a, b],
      [],
      (q, id) => {
        const t = q.time ?? 0;
        if (q.from === HOME) return [itinerary(t, t + (id === "A" ? 1 : 2.5) * H)];
        return [itinerary(t, t + (id === "A" ? 2 : 0.5) * H)];
      },
      // with heights, A → B takes 4 h instead of 3 h: B's way back at 4 h is missed
      (from, to) => (from === "A" && to === "B" ? 4 * 3600 : 4 * 3600),
    );
    const found = await designTour(input("transit"), undefined, d, T0);
    expect(found.map((s) => [s.start.place.name, s.end.place.name, s.totalS / 3600])).toEqual([
      ["A", "B", 5.5],
      ["A", "A", 7],
    ]);
    expect(found[0]?.hikeS).toBe(4 * 3600);
    expect(found[0]?.leave).toBe(T0);
    // a stop at the summit is no start; B's way back asked from the quickest arrival (via A),
    // then again after the longer hike
    expect(d.queries.some((q) => q.to[0] === 10.6 || q.from[0] === 10.6)).toBe(false);
    expect(d.queries.filter((q) => q.from[0] === 10.7).map((q) => q.time)).toEqual([
      T0 + 4 * H,
      T0 + 5 * H,
    ]);
    // no sharing, P+R or bike on a hike's public transport
    expect(d.queries.every((q) => !q.sharing && !q.parkRide && !q.bike)).toBe(true);
  });

  it("by public transport, offers nothing when no start is reached, and fails when no plan came", async () => {
    const none = deps(
      [stop("A", 2 * 3600)],
      [],
      () => [],
      () => 0,
    );
    expect(await designTour(input("transit"), undefined, none, T0)).toEqual([]);
    const broken = { ...none, plan: () => Promise.reject(new Error("429")) };
    await expect(designTour(input("transit"), undefined, broken, T0)).rejects.toThrow();
  });

  it("by car, comes back to the same hikers' car park, the quickest drive and hike first", async () => {
    const near = stop("P1", 2 * 3600, 10.6, 51.8);
    const far = stop("P2", 3600, 10.6, 51.9);
    const d = deps(
      [],
      [far, near],
      () => [],
      (from) => (from === "P1" ? 5 * 3600 : 2 * 3600),
    );
    const found = await designTour(input("car"), undefined, d, T0);
    expect(found.map((s) => [s.start.place.name, s.end.place.name, s.totalS / 3600])).toEqual([
      ["P2", "P2", 2 * 2 + 2],
      ["P1", "P1", 2 * 1 + 5],
    ]);
    expect(found[0]?.start.place).toMatchObject({ category: "amenity=parking", hiking: true });
    // arriving by a time: leave one drive earlier
    const by = await designTour(input("car", { time: T0, arriveBy: true }), undefined, d, T0);
    expect(by[0]?.leave).toBe(T0 - 2 * H);
  });
});

import { describe, expect, it } from "vitest";
import { DEFAULT_ROUTE_OPTIONS } from "../directions/travelOptions.ts";
import type { Route } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import type { TransitTime } from "../state.tsx";
import type { TransitItinerary, TransitQuery } from "../transit/motis.ts";
import { type DesignDeps, designTour, hikingDay, type StartDto, spread } from "./design.ts";

const H = 3_600_000;
const M = 60;
const DEVICE = Intl.DateTimeFormat().resolvedOptions().timeZone;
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
    expect(hikingDay(at(12, 7, 30), DEVICE)).toBe(at(12, 7, 30));
    expect(hikingDay(at(12, 18, 20), DEVICE)).toBe(at(13, 8));
    expect(hikingDay(at(12, 0, 30), DEVICE)).toBe(at(12, 8));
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
  // A: 1 h there, 2 h hike; B: 2.5 h there, 1 h hike. The ways back are asked for from when
  // the quickest (via A) reaches the goal, 3 h: from A at 5 h (2 h home), from B at 4 h (½ h)
  const a = stop("A", 2 * 3600, 10.5);
  const b = stop("B", 3600, 10.7);
  const ride = (q: TransitQuery, id: string) => {
    const t = q.time ?? 0;
    if (q.from === HOME) return [itinerary(t, t + (id === "A" ? 1 : 2.5) * H)];
    return [itinerary(t, t + (id === "A" ? 2 : 0.5) * H)];
  };
  const flat = (from: string, to: string) =>
    [from, to].reduce((sum, id) => sum + (id === "A" ? 2 : 1) * 3600, 0);

  it("by public transport, pairs every start with every end, door to door, waits included", async () => {
    const d = deps([stop("S", 5 * M), a, b], [], ride, flat);
    const found = await designTour(input("transit"), undefined, d, T0);
    // B and back misses B's way back priced at 4 h (at the end at 4.5 h): asked again
    expect(
      found.suggestions.map((s) => [s.start.place.name, s.end.place.name, s.totalS / 3600]),
    ).toEqual([
      ["A", "B", 4.5],
      ["B", "B", 5],
      ["A", "A", 7],
    ]);
    expect(found.starts).toBe(2);
    expect(found.suggestions[0]?.leave).toBe(T0);
    // a stop at the summit is no start
    expect(d.queries.some((q) => q.to[0] === 10.6 || q.from[0] === 10.6)).toBe(false);
    expect(d.queries.filter((q) => q.from[0] === 10.7).map((q) => q.time)).toEqual([
      T0 + 4 * H,
      T0 + 4.5 * H,
    ]);
    // no sharing, P+R or bike on a hike's public transport
    expect(d.queries.every((q) => !q.sharing && !q.parkRide && !q.bike)).toBe(true);
  });

  it("by public transport, asks for the next way back when the hike with heights is longer", async () => {
    // A → B takes 4 h with heights, not 3 h: home from B at 5 h
    const d = deps([a, b], [], ride, (from, to) =>
      from === "A" && to === "B" ? 4 * 3600 : flat(from, to),
    );
    const found = await designTour(input("transit"), undefined, d, T0);
    expect(
      found.suggestions.map((s) => [s.start.place.name, s.end.place.name, s.totalS / 3600]),
    ).toEqual([
      ["B", "B", 5],
      ["A", "B", 5.5],
      ["A", "A", 7],
    ]);
    expect(found.suggestions[1]?.hikeS).toBe(4 * 3600);
  });

  it("by public transport, a Tour that falls out makes room for the next best", async () => {
    // with heights every hike to B is 2 h longer: B's last bus at 4.5 h is missed, the next is
    // the next morning. A → B and B and back fall out; B → A, fourth, takes their place
    const d = deps(
      [a, b],
      [],
      (q, id) =>
        q.from !== HOME && id === "B" && (q.time ?? 0) > T0 + 4.5 * H
          ? [itinerary(T0 + 24 * H, T0 + 25 * H)]
          : ride(q, id),
      (from, to) => flat(from, to) + (to === "B" ? 2 * 3600 : 0),
    );
    const found = await designTour(input("transit"), undefined, d, T0);
    expect(
      found.suggestions.map((s) => [s.start.place.name, s.end.place.name, s.totalS / 3600]),
    ).toEqual([
      ["A", "A", 7],
      ["B", "A", 7.5],
    ]);
  });

  it("by public transport, offers nothing when no start is reached or home is only the next day", async () => {
    const none = deps([a], [], () => [], flat);
    expect(await designTour(input("transit"), undefined, none, T0)).toEqual({
      suggestions: [],
      starts: 1,
    });
    const nextDay = deps(
      [a],
      [],
      (q, id) => (q.from === HOME ? ride(q, id) : [itinerary(T0 + 24 * H, T0 + 26 * H)]),
      flat,
    );
    expect(await designTour(input("transit"), undefined, nextDay, T0)).toEqual({
      suggestions: [],
      starts: 1,
    });
  });

  it("by public transport, fails when the plans there or back failed", async () => {
    const there = { ...deps([a], [], ride, flat), plan: () => Promise.reject(new Error("429")) };
    await expect(designTour(input("transit"), undefined, there, T0)).rejects.toThrow();
    const ok = deps([a], [], ride, flat);
    const back = {
      ...ok,
      plan: (q: TransitQuery) => (q.from === HOME ? ok.plan(q) : Promise.reject(new Error("429"))),
    };
    await expect(designTour(input("transit"), undefined, back, T0)).rejects.toThrow();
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
    const found = (await designTour(input("car"), undefined, d, T0)).suggestions;
    expect(found.map((s) => [s.start.place.name, s.end.place.name, s.totalS / 3600])).toEqual([
      ["P2", "P2", 2 * 2 + 2],
      ["P1", "P1", 2 * 1 + 5],
    ]);
    expect(found[0]?.start.place).toMatchObject({ category: "amenity=parking", hiking: true });
    // arriving by a time: leave one drive earlier
    const by = await designTour(input("car", { time: T0, arriveBy: true }), undefined, d, T0);
    expect(by.suggestions[0]?.leave).toBe(T0 - 2 * H);
  });
});

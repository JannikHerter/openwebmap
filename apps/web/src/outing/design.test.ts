import { describe, expect, it } from "vitest";
import { DEFAULT_ROUTE_OPTIONS, type Route } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import type { TransitTime } from "../state.tsx";
import type { TransitItinerary, TransitQuery } from "../transit/motis.ts";
import { type DesignDeps, designTour, hikingDay } from "./design.ts";

const H = 3_600_000;
const M = 60;
const T0 = Date.UTC(2026, 11, 12, 7, 0);
const HOME: LngLat = [10.0, 52.0];
const GOAL: Place = { id: "peak", name: "Brocken", lngLat: [10.6156, 51.7991] };

const stop = (id: string, timeS: number) => ({ id, name: id, lat: 51.8, lon: 10.6, timeS });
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

function deps(
  stops: ReturnType<typeof stop>[],
  carParks: ReturnType<typeof stop>[],
  plan: (q: TransitQuery, stopId: string) => TransitItinerary[],
): DesignDeps & { queries: TransitQuery[] } {
  const queries: TransitQuery[] = [];
  return {
    queries,
    starts: async () => ({ stops, carParks }),
    plan: async (q) => {
      queries.push(q);
      const at = q.from === HOME ? q.to : q.from;
      const s = stops.find((x) => x.lon === at[0] && x.lat === at[1]);
      return { itineraries: plan(q, s?.id ?? "") };
    },
    drive: async (_from, to) => ({ timeS: to[1] > 51.85 ? 2 * 3600 : 3600 }) as Route,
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
  it("starts now in the morning, else the next morning at 08:00", () => {
    const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
    expect(hikingDay(at(12, 7, 30))).toBe(at(12, 7, 30));
    expect(hikingDay(at(12, 18, 20))).toBe(at(13, 8));
  });
});

describe("designTour", () => {
  it("by public transport, pairs every start with every end by the time door to door", async () => {
    // A: 1 h there, 2 h hike; B: 2 h there, 1 h hike; the way back from B is quick
    const a = { ...stop("A", 2 * 3600), lon: 10.5 };
    const b = { ...stop("B", 3600), lon: 10.7 };
    const summit = { ...stop("S", 5 * M), lon: 10.6 };
    const d = deps([summit, a, b], [], (q, id) => {
      if (q.from === HOME) return [itinerary(T0, T0 + (id === "A" ? 1 : 2) * H)];
      const t = q.time ?? 0;
      return [itinerary(t, t + (id === "A" ? 2 : 0.5) * H)];
    });
    const found = await designTour(input("transit"), undefined, d, T0);
    expect(found.map((s) => [s.start.place.name, s.end.place.name, s.totalS / 3600])).toEqual([
      ["A", "B", 1 + 2 + 1 + 0.5],
      ["B", "B", 2 + 1 + 1 + 0.5],
      ["A", "A", 1 + 2 + 2 + 2],
    ]);
    expect(found[0]?.leave).toBe(T0);
    // a stop at the summit is no start; the way back is asked for from the earliest arrival
    expect(d.queries.some((q) => q.to[0] === 10.6 || q.from[0] === 10.6)).toBe(false);
    const back = d.queries.find((q) => q.from[0] === 10.7);
    expect(back?.time).toBe(T0 + 3 * H + 3600 * 1000);
    // no sharing, P+R or bike on a hike's public transport
    expect(d.queries.every((q) => !q.sharing && !q.parkRide && !q.bike)).toBe(true);
  });

  it("by public transport, offers nothing when no start can be reached", async () => {
    const d = deps([stop("A", 2 * 3600)], [], () => []);
    expect(await designTour(input("transit"), undefined, d, T0)).toEqual([]);
  });

  it("by car, comes back to the same hikers' car park, the quickest drive and hike first", async () => {
    const near = { ...stop("P1", 2 * 3600), lat: 51.8 };
    const far = { ...stop("P2", 3600), lat: 51.9 };
    const d = deps([], [far, near], () => []);
    const found = await designTour(input("car"), undefined, d, T0);
    expect(found.map((s) => [s.start.place.name, s.end.place.name, s.totalS / 3600])).toEqual([
      ["P2", "P2", 2 * (2 + 1)],
      ["P1", "P1", 2 * (1 + 2)],
    ]);
    expect(found[0]?.start.place).toMatchObject({ category: "amenity=parking", hiking: true });
    // arriving by a time: leave one drive earlier
    const by = await designTour(input("car", { time: T0, arriveBy: true }), undefined, d, T0);
    expect(by[0]?.leave).toBe(T0 - 2 * H);
  });
});

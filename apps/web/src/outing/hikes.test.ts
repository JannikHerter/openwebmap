import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import { HikesError, hikesUrl, type Stage, stageTrip } from "./hikes.ts";

const stage: Stage = {
  route: { id: "r1", name: "Eifelsteig" },
  from: { stopId: "a", name: "Kerpen", lat: 50.3, lon: 6.7 },
  to: { stopId: "b", name: "Roth", lat: 50.2, lon: 6.6 },
  lengthM: 16_000,
  ascentM: 360,
  descentM: 330,
  hikeS: 5 * 3600,
  shape: encodePolyline(
    [
      [6.701, 50.301],
      [6.65, 50.25],
      [6.601, 50.201],
    ],
    5,
  ),
};

describe("hikes", () => {
  it("asks for discovery from home, or for one route's Stages around a point", () => {
    expect(hikesUrl({ home: [7, 50.5], time: 5, travelS: 7200, minS: 10_800, maxS: 21_600 })).toBe(
      "/api/transit/v1/hikes?min=10800&max=21600&lat=50.500000&lon=7.000000&time=5&travel=7200",
    );
    expect(hikesUrl({ route: "r1", at: [6.6, 50.2], minS: 7200, maxS: 14_400 })).toBe(
      "/api/transit/v1/hikes/route?min=7200&max=14400&lat=50.200000&lon=6.600000&id=r1",
    );
  });

  it("tells a route the service doesn't know apart from a service without routes", () => {
    expect([new HikesError(404).unknownRoute, new HikesError(404).unavailable]).toEqual([
      true,
      false,
    ]);
    expect([new HikesError(503).unknownRoute, new HikesError(503).unavailable]).toEqual([
      false,
      true,
    ]);
  });

  it("makes a Stage a trip from its first stop along the route to its last", () => {
    const trip = stageTrip(stage);
    expect(trip.waypoints.map((w) => [w.id, w.name])).toEqual([
      ["stop:a", "Kerpen"],
      ["stop:b", "Roth"],
    ]);
    // the stops at both ends of the track: the trip follows it (state.ts activeTrack)
    expect(trip.track.stageName).toBe("Eifelsteig");
    expect(trip.track.points[0]).toEqual([6.7, 50.3]);
    expect(trip.track.points[1]).toEqual([6.701, 50.301]);
    expect(trip.track.points.at(-1)).toEqual([6.6, 50.2]);
    expect(trip.track.points).toHaveLength(5);
  });
});

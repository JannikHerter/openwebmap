import { describe, expect, it } from "vitest";
import type { Place } from "./search/photon.ts";
import { activeTrack, initialState, isLoop, reducer } from "./state.tsx";

const place = (lon: number, name = `p${lon}`): Place => ({ id: name, name, lngLat: [lon, 51] });

describe("reducer", () => {
  it("setting a waypoint opens directions and clears old routes", () => {
    const s = reducer(
      { ...initialState, routes: [{} as never], routeStatus: "ready" },
      { type: "setWaypoint", index: 1, place: place(7) },
    );
    expect(s.view).toBe("directions");
    expect(s.routes).toEqual([]);
    expect(s.waypoints[1]?.name).toBe("p7");
  });

  it("keeps navigating when the start is replaced during a reroute", () => {
    const s = reducer(
      { ...initialState, view: "navigating", waypoints: [place(6), place(7)] },
      { type: "setWaypoint", index: 0, place: place(6.5) },
    );
    expect(s.view).toBe("navigating");
  });

  it("'Try again' asks for the same trip once more", () => {
    const once = reducer(initialState, { type: "retryRoutes" });
    const twice = reducer(once, { type: "retryRoutes" });
    expect(twice.routeAttempt).toBe(2);
    expect(twice.waypoints).toBe(initialState.waypoints);
  });
});

describe("GPX tracks", () => {
  const track: Array<[number, number]> = [
    [6, 51],
    [6.5, 51.1],
    [7, 51],
  ];
  const withTrack = reducer(initialState, {
    type: "setTrack",
    track,
    waypoints: [
      { id: "a", name: "start", lngLat: [6, 51] },
      { id: "b", name: "end", lngLat: [7, 51] },
    ],
  });

  it("is followed while the trip runs between its ends", () => {
    expect(activeTrack(withTrack)).toBe(track);
  });
  it("stops counting once the trip changes", () => {
    const changed = reducer(withTrack, { type: "setWaypoint", index: 1, place: place(8) });
    expect(activeTrack(changed)).toBeUndefined();
  });
  it("is removed by 'Stop'", () => {
    expect(reducer(withTrack, { type: "clearTrack" }).track).toBeUndefined();
  });
});

describe("isLoop", () => {
  it("is true for a round trip only", () => {
    expect(isLoop([place(6, "a"), place(6.1), place(6.2), place(6, "a")])).toBe(true);
    expect(isLoop([place(6), place(7)])).toBe(false);
    expect(isLoop([place(6), place(6.1), place(6.2), place(7)])).toBe(false);
  });
});

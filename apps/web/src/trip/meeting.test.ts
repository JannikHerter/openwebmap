import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import { meetingCentre, meetingRadiusKm, rankMeetingPlaces } from "./meeting.ts";

const place = (id: string): Place => ({ id, name: id, lngLat: [7, 51] });

describe("meetingCentre", () => {
  it("is the middle of everyone", () => {
    expect(
      meetingCentre([
        [6, 50],
        [8, 52],
      ]),
    ).toEqual([7, 51]);
  });
});

describe("meetingRadiusKm", () => {
  it("stays small for neighbours and is capped for far-apart people", () => {
    const near: LngLat[] = [
      [7, 51],
      [7.001, 51],
    ];
    expect(meetingRadiusKm(near, meetingCentre(near))).toBe(1.5);
    const far: LngLat[] = [
      [4, 52],
      [13, 52],
    ];
    expect(meetingRadiusKm(far, meetingCentre(far))).toBe(12);
  });
});

describe("rankMeetingPlaces", () => {
  it("prefers the place that is fair over the one with the lowest total", () => {
    const ranked = rankMeetingPlaces(
      [place("unfair"), place("fair")],
      [
        [60, 900],
        [1800, 1000],
      ],
    );
    expect(ranked.map((r) => r.place.id)).toEqual(["fair", "unfair"]);
    expect(ranked[0]?.timesS).toEqual([900, 1000]);
  });

  it("breaks ties by the total", () => {
    const ranked = rankMeetingPlaces(
      [place("a"), place("b")],
      [
        [600, 300],
        [600, 600],
      ],
    );
    expect(ranked.map((r) => r.place.id)).toEqual(["b", "a"]);
  });

  it("drops places someone can't reach", () => {
    const ranked = rankMeetingPlaces(
      [place("island"), place("ok")],
      [
        [100, 200],
        [null, 300],
      ],
    );
    expect(ranked.map((r) => r.place.id)).toEqual(["ok"]);
  });
});

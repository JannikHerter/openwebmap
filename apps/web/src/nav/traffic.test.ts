import type { TrafficEvent } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  avoidsClosures,
  eventsAhead,
  minSavingS,
  overlapShare,
  worthSwitching,
} from "./traffic.ts";

// a straight road east along 50.9° N, ~70 m per 0.001°
const road: LngLat[] = Array.from({ length: 201 }, (_, i) => [6.9 + i * 0.001, 50.9]);
const detour: LngLat[] = [
  [6.9, 50.9],
  [6.9, 50.92],
  [7.1, 50.92],
  [7.1, 50.9],
];

function event(id: string, from: number, to: number): TrafficEvent {
  return {
    id,
    source: "autobahn",
    kind: "jam",
    title: "A4 – Stau",
    description: [],
    active: true,
    blocking: false,
    geometry: { type: "LineString", coordinates: [road[from] as LngLat, road[to] as LngLat] },
    updatedAt: "2026-11-27T12:00:00Z",
  };
}

describe("eventsAhead", () => {
  it("lists reports ahead, nearest first, and drops those behind", () => {
    const along = 50 * 70.2; // at point 50
    const out = eventsAhead(
      [event("far", 150, 160), event("near", 80, 90), event("behind", 10, 20)],
      road,
      along,
    );
    expect(out.map((e) => e.event.id)).toEqual(["near", "far"]);
    expect(out[0]?.aheadM).toBeGreaterThan(2000);
    expect(out[0]?.aheadM).toBeLessThan(2200);
  });

  it("keeps a report we are in at 0 m", () => {
    const out = eventsAhead([event("in", 40, 60)], road, 50 * 70.2);
    expect(out[0]?.aheadM).toBe(0);
  });
});

describe("avoidsClosures", () => {
  it("takes a way round a short closure on a long route, not one through it", () => {
    // closed: 2 points (~140 m) in the middle of the 14 km road
    const closure = event("bridge", 100, 102);
    const around: LngLat[] = [
      ...road.slice(0, 99),
      [6.999, 50.901],
      [7.003, 50.901],
      ...road.slice(104),
    ];
    // the way round shares nearly all of the road
    expect(overlapShare(around, road)).toBeGreaterThan(0.9);
    expect(avoidsClosures([closure], around)).toBe(true);
    expect(avoidsClosures([closure], road)).toBe(false);
    // the closure on the other carriageway (drawn the other way) doesn't count
    const opposite = {
      ...closure,
      geometry: {
        type: "LineString" as const,
        coordinates: [road[102] as LngLat, road[100] as LngLat],
      },
    };
    expect(avoidsClosures([opposite], road)).toBe(true);
  });
});

describe("worthSwitching", () => {
  it("switches only to another way that saves enough", () => {
    expect(overlapShare(road, road)).toBe(1);
    expect(overlapShare(detour, road)).toBeLessThan(0.5);
    const base = { remainingS: 3600, remainingShape: road, chosenGapS: 0 };
    expect(minSavingS(3600)).toBe(360);
    // another way, 10 min faster
    expect(worthSwitching({ ...base, candidateTimeS: 3000, candidateShape: detour })).toBe(600);
    // another way, only 2 min faster
    expect(
      worthSwitching({ ...base, candidateTimeS: 3480, candidateShape: detour }),
    ).toBeUndefined();
    // the same road with lighter traffic: nothing to switch to
    expect(worthSwitching({ ...base, candidateTimeS: 3000, candidateShape: road })).toBeUndefined();
    // an alternative the driver chose that was 8 min slower: 10 min isn't enough
    expect(
      worthSwitching({ ...base, candidateTimeS: 3000, candidateShape: detour, chosenGapS: 480 }),
    ).toBeUndefined();
  });
});

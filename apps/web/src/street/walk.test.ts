import type { StreetLink, StreetPicture } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import {
  angleBetween,
  compassPoint,
  initialYaw,
  otherDates,
  visibleTiles,
  walkTargets,
  wayToward,
} from "./walk.ts";

const C = "c0000000-0000-4000-8000-000000000000";
const here: [number, number] = [4.8929, 52.372];
/** A point `m` metres from here towards `bearing`. */
const at = (bearing: number, m: number): [number, number] => {
  const r = (bearing * Math.PI) / 180;
  return [
    here[0] + (m * Math.sin(r)) / (111_320 * Math.cos((here[1] * Math.PI) / 180)),
    here[1] + (m * Math.cos(r)) / 111_320,
  ];
};
const link = (id: string, lngLat: [number, number], takenAt?: string): StreetLink => ({
  collection: C,
  id,
  lngLat,
  ...(takenAt ? { takenAt } : {}),
});
const picture = (extra: Partial<StreetPicture>): StreetPicture => ({
  collection: C,
  id: "here",
  lngLat: here,
  url: "/x.jpg",
  panorama: true,
  source: "Panoramax",
  sourceUrl: "https://example.org",
  takenAt: "2025-06-16T05:36:57Z",
  ...extra,
});

describe("walkTargets", () => {
  it("one arrow per direction, the sequence's own neighbours first", () => {
    const ways = walkTargets(
      picture({
        next: link("next", at(0, 5)),
        prev: link("prev", at(180, 5)),
        related: [
          link("side", at(90, 8)),
          link("almost-next", at(10, 3.5)), // same spot: another date, no arrow
          link("next-again", at(15, 9)), // same way as "next"
          link("far", at(270, 80)),
        ],
      }),
    );
    expect(ways.map((w) => w.link.id)).toEqual(["next", "prev", "side"]);
    expect(ways[2]?.bearing).toBeCloseTo(90, 0);
    expect(wayToward(ways, 70)?.link.id).toBe("side");
    expect(wayToward(ways, 270)).toBeUndefined();
  });
});

describe("otherDates", () => {
  it("lists the same spot per month, newest first, with the current picture", () => {
    const dates = otherDates(
      picture({
        related: [
          link("2024", at(30, 2), "2024-06-03T07:15:12Z"),
          link("2024-farther", at(30, 6), "2024-06-20T07:15:12Z"),
          link("2025-01", at(200, 3), "2025-01-08T13:33:52Z"),
          link("street-away", at(90, 30), "2023-01-01T00:00:00Z"),
        ],
      }),
    );
    expect(dates.map((d) => d.id)).toEqual(["here", "2025-01", "2024"]);
  });
});

describe("view helpers", () => {
  it("looks towards the place asked about, else the camera's way", () => {
    expect(initialYaw(picture({ azimuth: 200 }), at(45, 30))).toBeCloseTo(45, 0);
    expect(initialYaw(picture({ azimuth: 200 }), here)).toBe(200);
    // no heading (Commons): the middle of the picture, wherever the place is
    expect(initialYaw(picture({}), at(45, 30))).toBe(0);
  });

  it("names compass points and angles", () => {
    expect(compassPoint(0)).toBe(0);
    expect(compassPoint(350)).toBe(0);
    expect(compassPoint(100)).toBe(2);
    expect(compassPoint(-45)).toBe(7);
    expect(angleBetween(350, 10)).toBe(20);
  });

  it("loads only the tiles in view", () => {
    const grid = { cols: 8, rows: 4 };
    // looking along the picture's centre, at the horizon, 90° wide
    const ahead = visibleTiles({ yaw: 0, pitch: 0, hfov: 90, vfov: 60 }, 0, grid);
    const cols = new Set(ahead.map(([c]) => c));
    const rows = new Set(ahead.map(([, r]) => r));
    expect([...cols].sort()).toEqual([2, 3, 4, 5]);
    expect([...rows].sort()).toEqual([1, 2]);
    // behind: wraps around the picture's edge
    const behind = visibleTiles({ yaw: 180, pitch: 0, hfov: 90, vfov: 60 }, 0, grid);
    expect(new Set(behind.map(([c]) => c))).toEqual(new Set([6, 7, 0, 1]));
    // straight up: the whole top row
    const up = visibleTiles({ yaw: 0, pitch: 80, hfov: 90, vfov: 60 }, 0, grid);
    expect(up.filter(([, r]) => r === 0).length).toBe(8);
  });
});

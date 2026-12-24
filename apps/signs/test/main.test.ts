import { describe, expect, it } from "vitest";
import type { Finding } from "../src/compare.ts";
import { cellsOf, feature, onePerRoad } from "../src/main.ts";

const finding = (over: Partial<Finding> = {}, photos = 3): Finding => ({
  wayId: 1,
  names: ["Rue de Hamm"],
  signKph: 30,
  mapKph: 50,
  zone: false,
  sign: {
    code: "FR:B14[30]",
    lngLat: [6.144_861_7, 49.603_254_9],
    facing: 195,
    sizeM: 0.6,
    photos,
    runs: 1,
    firstSeen: "2025-11-28T10:00:00.000Z",
    lastSeen: "2026-03-21T10:00:00.000Z",
    seen: [],
  },
  ...over,
});

describe("cellsOf", () => {
  it("puts a photo in the middle of a cell only there", () => {
    expect(cellsOf([6.01, 49.61])).toHaveLength(1);
  });

  it("hands a photo near a corner to all cells its signs may stand in", () => {
    expect(cellsOf([6.0005, 49.6005])).toHaveLength(4);
  });

  it("works west of Greenwich", () => {
    expect(cellsOf([-0.0005, 49.61])).toEqual(["-1 2480", "0 2480"]);
  });
});

describe("onePerRoad", () => {
  it("keeps the sign most photos show, per road and limit", () => {
    const list = onePerRoad([
      finding({}, 3),
      finding({}, 7),
      finding({ signKph: 70 }, 4),
      finding({ wayId: 2 }, 5),
    ]);
    expect(list.map((f) => [f.wayId, f.signKph, f.sign.photos])).toEqual([
      [1, 30, 7],
      [2, 30, 5],
      [1, 70, 4],
    ]);
  });
});

describe("feature", () => {
  it("says null where the map has no limit", () => {
    const { mapKph: _, ...none } = finding();
    expect(feature(none).properties).toMatchObject({ map: null, sign: 30, last: "2026-03-21" });
  });
});

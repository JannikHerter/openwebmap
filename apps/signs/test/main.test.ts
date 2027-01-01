import { describe, expect, it } from "vitest";
import type { Finding } from "../src/compare.ts";
import { cellsOf, evidence, feature, onePerRoad } from "../src/main.ts";
import type { Sighting } from "../src/sightings.ts";

const finding = (over: Partial<Finding> = {}, photos = 3): Finding => ({
  wayId: 1,
  names: ["Rue de Hamm"],
  signKph: 30,
  mapKph: 50,
  zone: false,
  line: [[6.144_86, 49.603_25]],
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

describe("evidence", () => {
  const seen = (photo: string, takenAt: string, px: number, distanceM: number, width = px) => ({
    sighting: { photo, takenAt, box: [0, 0, width, px] } as unknown as Sighting,
    distanceM,
  });
  const order = (list: ReturnType<typeof seen>[]) => evidence(list).map((s) => s.sighting.photo);

  it("shows the largest photo of the newest day that can be read, then the nearest", () => {
    expect(
      order([
        seen("old and near", "2016-01-09T10:00:00.000Z", 300, 4),
        seen("new", "2026-03-02T10:00:00.000Z", 90, 9),
        seen("new, larger", "2026-03-02T09:00:00.000Z", 120, 12),
        seen("newest, too small", "2026-05-01T10:00:00.000Z", 30, 40),
      ]),
    ).toEqual(["new, larger", "old and near", "new"]);
  });

  it("shows the sign from the front rather than larger from the side", () => {
    const day = "2026-03-02T10:00:00.000Z";
    expect(order([seen("side", day, 78, 6, 37), seen("front", day, 43, 11, 40)])[0]).toBe("front");
    // sharper than the card can show: the angle decides
    expect(order([seen("side", day, 400, 4, 200), seen("front", day, 130, 9)])[0]).toBe("front");
    // from the front, but a few pixels
    expect(order([seen("side", day, 200, 5, 110), seen("front", day, 40, 30)])[0]).toBe("side");
  });

  it("shows the widest where none can be read", () => {
    const small = [
      seen("a", "2016-01-09T10:00:00.000Z", 40, 9, 15),
      seen("b", "2026-01-09T10:00:00.000Z", 20, 20),
    ];
    expect(order(small)).toEqual(["b", "a"]);
    expect(order([])).toEqual([]);
  });
});

describe("feature", () => {
  it("says null where the map has no limit", () => {
    const { mapKph: _, ...none } = finding();
    expect(feature(none).properties).toMatchObject({ map: null, sign: 30, last: "2026-03-21" });
  });
});

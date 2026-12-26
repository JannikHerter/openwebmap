import { describe, expect, it } from "vitest";
import type { Finding } from "../src/compare.ts";
import { editedSince, type OsmWay, standing } from "../src/osm.ts";

const finding = {
  wayId: 1,
  signKph: 30,
  sign: { lastSeen: "2026-03-07T10:00:00.000Z" },
} as Finding;
const way = (tags: Record<string, string>, over: Partial<OsmWay> = {}): OsmWay => ({
  id: 1,
  timestamp: "2024-01-01T00:00:00Z",
  tags,
  ...over,
});

describe("standing", () => {
  it.each([
    ["open", way({ highway: "residential", maxspeed: "50" })],
    ["open", way({ highway: "residential" })],
    ["open", way({ maxspeed: "130" })],
    ["open", way({ maxspeed: "50", "check_date:maxspeed": "2024-05-30" })],
    ["open", way({ maxspeed: "100", "maxspeed:hgv": "30" })],
    ["open", way({ maxspeed: "50", "source:maxspeed": "survey 2024-05-30" })],
    [
      "open",
      way({ maxspeed: "50", "maxspeed:conditional": "20 @ (Mo-Fr 07:30-16:00; Sa 08:00-12:30)" }),
    ],
    ["already mapped", way({ maxspeed: "30" })],
    ["already mapped", way({ "maxspeed:backward": "30", "maxspeed:forward": "50" })],
    ["already mapped", way({ maxspeed: "50", "maxspeed:conditional": "30 @ (22:00-06:00)" })],
    ["already mapped", way({ "zone:maxspeed": "DE:30" })],
    ["open", way({ maxspeed: "50" }, { timestamp: "2026-06-01T00:00:00Z" })],
    ["road is gone", way({}, { visible: false })],
    ["road is gone", undefined],
  ])("%s: %o", (expected, w) => {
    expect(standing(finding, w)).toBe(expected);
  });
});

describe("editedSince", () => {
  it("says when somebody edited the road after the sign was seen", () => {
    expect(editedSince(finding, way({}, { timestamp: "2026-06-01T00:00:00Z" }))).toBe("2026-06-01");
    expect(editedSince(finding, way({}))).toBeUndefined();
    expect(editedSince(finding, undefined)).toBeUndefined();
  });
});

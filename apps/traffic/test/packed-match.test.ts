import { decodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import { packMatch, unpackMatch } from "../src/packed-match.ts";
import type { MatchResult } from "../src/valhalla.ts";

const match: MatchResult = {
  edges: [
    {
      id: 21501814268896,
      wayId: 1234567890123,
      lengthM: 123.45600000000002,
      speedKph: 87,
      speedLimitKph: 100,
      roadClass: "motorway",
      use: "road",
      beginShapeIndex: 0,
      endShapeIndex: 2,
    },
    { id: 7, wayId: 8, lengthM: 0.1, speedKph: 30.5, beginShapeIndex: 2, endShapeIndex: 3 },
    {
      id: 9,
      wayId: 10,
      lengthM: 50,
      speedKph: 50,
      use: "ramp",
      beginShapeIndex: 3,
      endShapeIndex: 3,
    },
  ],
  // what the Valhalla client decodes (precision 6)
  shape: decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@~b_A~a_A", 6),
  lengthM: 173.556,
};

describe("packed matches", () => {
  it("unpack to the same result, keys and all", () => {
    const packed = packMatch(match);
    expect(packed).toBeDefined();
    const back = unpackMatch(packed as NonNullable<typeof packed>);
    expect(back).toStrictEqual(match);
    expect(JSON.stringify(back)).toBe(JSON.stringify(match));
    // fresh objects each time: callers may keep them
    expect(unpackMatch(packed as NonNullable<typeof packed>).shape).not.toBe(back.shape);
  });

  it("take much less memory than the objects", () => {
    const packed = packMatch(match);
    expect(packed?.buf.byteLength).toBe(3 * 56 + match.shape.length * 8);
  });

  it("refuse what they couldn't give back exactly", () => {
    expect(packMatch({ ...match, shape: [[6.123456789, 51]] })).toBeUndefined();
    expect(packMatch({ ...match, shape: [[-0, 51]] })).toBeUndefined();
    const extra = { ...match.edges[1], extra: 1 } as unknown as MatchResult["edges"][number];
    expect(packMatch({ ...match, edges: [extra] })).toBeUndefined();
    const noWay = {
      ...match.edges[1],
      wayId: undefined,
    } as unknown as MatchResult["edges"][number];
    expect(packMatch({ ...match, edges: [noWay] })).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import type { FlowShapesResponse } from "./index.ts";
import {
  decodePolyline,
  encodePolyline,
  packFlowShapes,
  simplifyLine,
  unpackFlowShapes,
} from "./polyline.ts";

describe("polylines", () => {
  it("round-trips coordinates at the given precision", () => {
    const line: Array<[number, number]> = [
      [4.9044, 52.3785],
      [4.9042, 52.3786],
      [-0.1276, 51.5072],
    ];
    expect(decodePolyline(encodePolyline(line, 4), 4)).toEqual(line);
    expect(encodePolyline([[-120.2, 38.5]], 5)).toBe("_p~iF~ps|U"); // Google's example
  });

  it("puts longitude first in the decoded pairs (latitude comes first in the string)", () => {
    // Google's example: lat 38.5, lon -120.2
    expect(decodePolyline("_p~iF~ps|U", 5)).toEqual([[-120.2, 38.5]]);
    // Valhalla's precision 6: (38.5, -120.2), (40.7, -120.95), (43.252, -126.453)
    const coords = decodePolyline("_izlhA~rlgdF_{geC~ywl@_kwzCn`{nI", 6);
    expect(coords).toHaveLength(3);
    expect(coords[0]?.[0]).toBeCloseTo(-120.2, 6);
    expect(coords[0]?.[1]).toBeCloseTo(38.5, 6);
    expect(coords[2]?.[0]).toBeCloseTo(-126.453, 6);
    expect(coords[2]?.[1]).toBeCloseTo(43.252, 6);
  });

  it("round-trips with precision 6 (Valhalla), negative coordinates included", () => {
    const line: Array<[number, number]> = [
      [6.958312, 50.941278],
      [13.404954, 52.520008],
      [-0.127758, 51.507351],
      [151.2093, -33.8688],
    ];
    expect(decodePolyline(encodePolyline(line, 6), 6)).toEqual(line);
  });

  it("handles precision 7 (MOTIS) beyond the range of 32-bit integers", () => {
    // 151.2093° at precision 7 is 1,512,093,000, doubled for the sign 3,024,186,000 > 2^31;
    // the jump to -120.2° is -2,714,093,000. Reference string from an encoder with unbounded
    // integers (Python).
    const line: Array<[number, number]> = [
      [151.2093, -33.8688],
      [-120.2, 38.5],
    ];
    expect(encodePolyline(line, 7)).toBe("~~z~dSosyacyA_clicj@n{avw`D");
    expect(decodePolyline("~~z~dSosyacyA_clicj@n{avw`D", 7)).toEqual(line);
    // the same characters, read with a different precision, only move the decimal point
    expect(decodePolyline("_p~iF~ps|U", 7)).toEqual([[-1.202, 0.385]]);
  });

  it("packs flow shapes and unpacks them to the same GeoJSON", () => {
    const shapes: FlowShapesResponse = {
      type: "FeatureCollection",
      epoch: "e1",
      features: [
        {
          type: "Feature",
          id: 1,
          geometry: {
            type: "LineString",
            coordinates: [
              [5.1, 52.1],
              [5.2, 52.2],
            ],
          },
          properties: { source: "ndw-speed" },
        },
        {
          type: "Feature",
          id: 7,
          geometry: {
            type: "LineString",
            coordinates: [
              [7.1, 51.1],
              [7.2, 51.15],
            ],
          },
          properties: { source: "autobahn" },
        },
      ],
    };
    const packed = packFlowShapes(shapes, 4);
    expect(packed.sources).toEqual(["ndw-speed", "autobahn"]);
    expect(packed.features.map(([id, source]) => [id, source])).toEqual([
      [1, 0],
      [7, 1],
    ]);
    expect(unpackFlowShapes(JSON.parse(JSON.stringify(packed)))).toEqual(shapes);
  });
});

describe("simplifyLine", () => {
  it("drops points on a straight line and keeps corners", () => {
    const line: Array<[number, number]> = [
      ...Array.from({ length: 50 }, (_, i) => [6 + i * 0.001, 51] as [number, number]),
      ...Array.from({ length: 50 }, (_, i) => [6.049, 51 + (i + 1) * 0.001] as [number, number]),
    ];
    expect(simplifyLine(line, 5)).toEqual([
      [6, 51],
      [6.049, 51],
      [6.049, 51.05],
    ]);
  });
});

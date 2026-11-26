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

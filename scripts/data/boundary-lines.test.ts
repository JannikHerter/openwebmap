import { describe, expect, it } from "vitest";
import { MAX_ZOOM, minZoom, outlineOf } from "./boundary-lines.ts";

const square = (x: number, y: number, d: number) => [
  [x, y],
  [x + d, y],
  [x + d, y + d],
  [x, y + d],
  [x, y],
];

describe("outlineOf", () => {
  it("turns a municipality's polygons into the lines of their rings", () => {
    const hole = square(10.39, 48.49, 0.01);
    const outline = outlineOf({
      geometry: {
        type: "MultiPolygon",
        coordinates: [[square(10.37, 48.48, 0.05), hole], [square(10.5, 48.5, 0.01)]],
      },
      properties: { "@type": "relation", "@id": 964239, admin_level: "8" },
    });
    expect(outline?.properties).toEqual({ osm: "r964239" });
    expect(outline?.geometry.type).toBe("MultiLineString");
    expect(outline?.geometry.coordinates).toHaveLength(3);
    expect(outline?.geometry.coordinates[1]).toEqual(hole);
  });

  it("keys closed ways with w", () => {
    const outline = outlineOf({
      geometry: { type: "Polygon", coordinates: [square(5, 52, 0.02)] },
      properties: { "@type": "way", "@id": 42 },
    });
    expect(outline?.properties.osm).toBe("w42");
  });

  it("skips what has no area", () => {
    expect(outlineOf({ geometry: null, properties: { "@type": "relation", "@id": 1 } })).toBe(
      undefined,
    );
    expect(
      outlineOf({
        geometry: { type: "Polygon", coordinates: [[[5, 52]]] },
        properties: { "@type": "relation", "@id": 1 },
      }),
    ).toBe(undefined);
  });
});

describe("minZoom", () => {
  it("shows a country zoomed out and a village only near its own zoom", () => {
    const germany = minZoom(5.87, 47.27, 15.04, 55.06);
    const gundremmingen = minZoom(10.38, 48.48, 10.43, 48.53);
    expect(germany).toBeLessThanOrEqual(4);
    expect(gundremmingen).toBeGreaterThanOrEqual(8);
    expect(gundremmingen).toBeLessThanOrEqual(10);
  });

  it("stays within the archive's zooms", () => {
    expect(minZoom(-180, -85, 180, 85)).toBe(0);
    expect(minZoom(5, 52, 5, 52)).toBe(MAX_ZOOM);
  });
});

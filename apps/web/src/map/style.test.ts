import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  BUILDINGS_3D_LAYER,
  buildStyle,
  CONTOUR_SOURCE,
  carryOverOverlays,
  DEM_SOURCE,
  HILLSHADE_LAYER,
  IMAGERY_LAYER,
  IMAGERY_SOURCE,
  LABELS_START_LAYER,
  type StyleOptions,
  TERRAIN_SOURCE,
} from "./style.ts";

beforeAll(() => {
  vi.stubGlobal("window", { location: { origin: "https://owm.test" } });
});

const base: StyleOptions = { dark: false, base: "map", terrain: false, terrain3d: false };
const ids = (s: StyleSpecification) => s.layers.map((l) => l.id);
const index = (s: StyleSpecification, id: string) => ids(s).indexOf(id);

describe("buildStyle", () => {
  it("plain map: no imagery, terrain or contours", () => {
    const style = buildStyle(base);
    // the regional basemap, and the world overview as a backdrop beyond the region
    expect(Object.keys(style.sources)).toEqual(["protomaps", "protomaps-world"]);
    expect(ids(style).slice(0, 3)).toEqual(["background", "backdrop-earth", "backdrop-landcover"]);
    expect(style.terrain).toBeUndefined();
    expect(ids(style)).toContain("buildings");
    expect(index(style, BUILDINGS_3D_LAYER)).toBeLessThan(index(style, LABELS_START_LAYER));
  });

  it("satellite: imagery from our own origin under roads and labels, no area fills", () => {
    const style = buildStyle({ ...base, base: "satellite" });
    const imagery = style.sources[IMAGERY_SOURCE];
    expect(imagery?.type).toBe("raster");
    expect(imagery && "tiles" in imagery ? imagery.tiles : []).toEqual([
      "https://owm.test/api/places/v1/imagery/{z}/{x}/{y}",
    ]);
    const at = index(style, IMAGERY_LAYER);
    expect(at).toBeGreaterThan(index(style, "water"));
    expect(at).toBeLessThan(index(style, "roads_major"));
    expect(ids(style)).not.toContain("buildings");
    expect(ids(style).some((id) => id.includes("casing"))).toBe(false);
    // labels readable over photos: light text, dark halo
    const label = style.layers.find((l) => l.id === "places_locality") as LayerSpecification & {
      paint: Record<string, unknown>;
    };
    expect(label.paint["text-color"]).toBe("#ffffff");
    expect(style.sprite).toMatch(/dark$/);
  });

  it("terrain: hillshade on the ground, separate source for 3D relief", () => {
    const flat = buildStyle({ ...base, terrain: true });
    expect(flat.sources[DEM_SOURCE]).toMatchObject({
      type: "raster-dem",
      url: "pmtiles://https://owm.test/tiles/terrain.pmtiles",
      encoding: "terrarium",
    });
    expect(index(flat, HILLSHADE_LAYER)).toBeLessThan(index(flat, "roads_major"));
    expect(flat.terrain).toBeUndefined();
    const tilted = buildStyle({ ...base, terrain: true, terrain3d: true });
    expect(tilted.terrain).toEqual({ source: TERRAIN_SOURCE, exaggeration: 1.3 });
    expect(tilted.sources[TERRAIN_SOURCE]).toBeDefined();
  });

  it("contours only with a contour tile URL", () => {
    const style = buildStyle({ ...base, contoursUrl: "dem-contour://{z}/{x}/{y}" });
    expect(style.sources[CONTOUR_SOURCE]).toBeDefined();
    expect(ids(style)).toContain("owm-contour-lines");
  });
});

describe("carryOverOverlays", () => {
  it("keeps app overlays but not the previous style's own layers", () => {
    const previous = buildStyle({ ...base, base: "satellite", terrain: true });
    previous.sources["owm-flow"] = {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    };
    previous.layers.push(
      {
        id: "owm-flow-line",
        type: "line",
        source: "owm-flow",
        metadata: { "owm:below-labels": true },
      },
      { id: "owm-route-label", type: "symbol", source: "owm-flow" },
    );
    const next = carryOverOverlays(previous, buildStyle(base));
    expect(next.sources[IMAGERY_SOURCE]).toBeUndefined();
    expect(next.sources[DEM_SOURCE]).toBeUndefined();
    expect(ids(next)).not.toContain(IMAGERY_LAYER);
    expect(ids(next)).not.toContain(HILLSHADE_LAYER);
    expect(next.sources["owm-flow"]).toBeDefined();
    expect(index(next, "owm-flow-line")).toBe(index(next, LABELS_START_LAYER) - 1);
    expect(ids(next).at(-1)).toBe("owm-route-label");
  });
});

describe("lite style for software WebGL", () => {
  const options = { dark: false, base: "map", terrain: false, terrain3d: false } as const;

  it("turns off polygon antialiasing and leaves the normal style alone", () => {
    const fills = (lite: boolean) =>
      buildStyle({ ...options, lite }).layers.filter((l) => l.type === "fill");
    expect(fills(true).every((l) => l.paint?.["fill-antialias"] === false)).toBe(true);
    expect(fills(false).some((l) => l.paint?.["fill-antialias"] === false)).toBe(false);
  });

  it("has no extruded buildings, and the normal style states land-use zooms for the style diff", () => {
    expect(buildStyle({ ...options, lite: true }).layers.map((l) => l.id)).not.toContain(
      BUILDINGS_3D_LAYER,
    );
    const landuse = buildStyle(options).layers.filter((l) => l.id.startsWith("landuse"));
    expect(landuse.length).toBeGreaterThan(0);
    expect(landuse.every((l) => l.minzoom !== undefined)).toBe(true);
  });

  it("shows land use from zoom 11, forests and parks from 10, water at every zoom", () => {
    const layers = buildStyle({ ...options, lite: true }).layers;
    const landuse = layers.filter((l) => l.type === "fill" && l.id.startsWith("landuse"));
    expect(landuse.length).toBeGreaterThan(0);
    expect(landuse.every((l) => (l.minzoom ?? 0) >= (l.id === "landuse_park" ? 10 : 11))).toBe(
      true,
    );
    expect(layers.find((l) => l.id === "water")?.minzoom ?? 0).toBeLessThan(11);
  });
});

describe("toExpression", () => {
  it("turns the basemap's old-style filters into expressions", async () => {
    const { toExpression } = await import("./style.ts");
    expect(
      toExpression([
        "all",
        ["!has", "is_tunnel"],
        ["==", "kind", "major_road"],
        ["in", "kind", "river", "canal"],
        ["<=", "kind_detail", 2],
      ]),
    ).toEqual([
      "all",
      ["!", ["has", "is_tunnel"]],
      ["==", ["get", "kind"], "major_road"],
      ["in", ["get", "kind"], ["literal", ["river", "canal"]]],
      ["<=", ["get", "kind_detail"], 2],
    ]);
    // an expression stays as it is
    const expression = ["==", ["get", "kind"], "rail"];
    expect(toExpression(expression)).toEqual(expression);
  });
});

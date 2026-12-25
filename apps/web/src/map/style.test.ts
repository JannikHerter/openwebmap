import { createExpression, featureFilter } from "@maplibre/maplibre-gl-style-spec";
import type { FilterSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { EXTRA_POI_LAYER, POI_LAYER } from "./basemap/pois.ts";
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
  OVERLAY_SOURCE,
  type StyleOptions,
  TERRAIN_SOURCE,
} from "./style.ts";
import { TRANSIT_SOURCE, transitBadge } from "./transitLayer.ts";

beforeAll(() => {
  vi.stubGlobal("window", { location: { origin: "https://owm.test" } });
});

const base: StyleOptions = { dark: false, base: "map", terrain: false, terrain3d: false };
const ids = (s: StyleSpecification) => s.layers.map((l) => l.id);
const index = (s: StyleSpecification, id: string) => ids(s).indexOf(id);

describe("buildStyle", () => {
  it("plain map: no imagery, terrain or contours", () => {
    const style = buildStyle(base);
    // the regional basemap, the world overview as a backdrop beyond the region, our overlays
    // (the extra POIs) and the road shields
    expect(Object.keys(style.sources)).toEqual([
      "protomaps",
      "protomaps-world",
      "owm-overlays",
      "owm-shields",
    ]);
    expect(ids(style).slice(0, 3)).toEqual(["background", "backdrop-earth", "backdrop-landcover"]);
    expect(style.terrain).toBeUndefined();
    expect(ids(style)).toContain("buildings");
    expect(index(style, BUILDINGS_3D_LAYER)).toBeLessThan(index(style, LABELS_START_LAYER));
  });

  it("the extra POIs: from our overlays, right below the basemap's, in every look", () => {
    for (const options of [
      base,
      { ...base, base: "satellite" as const },
      { ...base, transit: true },
    ]) {
      const style = buildStyle(options);
      const extra = style.layers.find((l) => l.id === EXTRA_POI_LAYER);
      expect(extra && "source" in extra && extra.source).toBe(OVERLAY_SOURCE);
      expect(index(style, EXTRA_POI_LAYER)).toBe(index(style, POI_LAYER) - 1);
    }
  });

  it("satellite: imagery from our own origin under roads and labels, no area fills", () => {
    const style = buildStyle({ ...base, base: "satellite" });
    const layer = (id: string) =>
      style.layers.find((l) => l.id === id) as LayerSpecification & {
        paint: Record<string, unknown>;
      };
    const imagery = style.sources[IMAGERY_SOURCE];
    expect(imagery?.type).toBe("raster");
    expect(imagery && "tiles" in imagery ? imagery.tiles : []).toEqual([
      "https://owm.test/api/places/v1/imagery/{z}/{x}/{y}?v=5",
    ]);
    const at = index(style, IMAGERY_LAYER);
    expect(at).toBeGreaterThan(index(style, "water"));
    expect(at).toBeLessThan(index(style, "roads_major"));
    // the layer from map zoom 5; its 256 px tiles are a zoom further in
    expect(layer(IMAGERY_LAYER).minzoom).toBe(5);
    expect(imagery && "minzoom" in imagery ? imagery.minzoom : 0).toBe(6);
    // the imagery begins at zoom 5 (a Sentinel-2 mosaic, from 11 aerial photos): up to there
    // the normal map, area fills and casings included, which end there; buildings start
    // later and aren't there at all
    expect(ids(style)).not.toContain("buildings");
    for (const id of ["landuse_park", "earth"]) expect(layer(id).maxzoom, id).toBe(5);
    // the casings start further in: none at all
    expect(ids(style)).not.toContain("roads_major_casing");
    // labels readable over photos: light text, dark halo (from 5; the light map's below)
    const label = layer("places_locality");
    const normal = buildStyle(base).layers.find((l) => l.id === "places_locality") as {
      paint: Record<string, unknown>;
    };
    expect(label.paint["text-color"]).toEqual([
      "step",
      ["zoom"],
      normal.paint["text-color"],
      5,
      "#ffffff",
    ]);
    // roads: the light map's colours start at zoom 8, so below 5 their first one, from 5
    // light lines
    const major = layer("roads_major").paint["line-color"] as unknown[];
    const normalMajor = (
      buildStyle(base).layers.find((l) => l.id === "roads_major") as unknown as {
        paint: Record<string, unknown[]>;
      }
    ).paint["line-color"];
    expect(normalMajor?.[3]).toBe(8);
    expect(major).toEqual(["step", ["zoom"], normalMajor?.[4], 5, "rgba(255, 240, 210, 0.6)"]);
    expect(style.sprite).toMatch(/light$/);
    expect(buildStyle({ ...base, base: "satellite", dark: true }).sprite).toMatch(/dark$/);
    // and back to the normal map, nothing of satellite stays: MapLibre's diff ignores a
    // missing maxzoom, so the normal map states its own
    expect(normal).toMatchObject({ maxzoom: 24 });
    // but not on the shields: a dark halo smudges dark text on a yellow or white shield
    const shields = style.layers.filter((l) => l.id.includes("roads_shields"));
    expect(shields.length).toBeGreaterThan(0);
    for (const l of shields)
      expect((l as { paint?: Record<string, unknown> }).paint?.["text-halo-width"], l.id).toBe(
        undefined,
      );
  });

  it("globe with satellite: land and water outside the imagery at every zoom", () => {
    const style = buildStyle({ ...base, base: "satellite", globe: true });
    const zooms = (id: string) => {
      const l = style.layers.find((x) => x.id === id);
      return [l?.minzoom ?? 0, l?.maxzoom ?? 24];
    };
    // the globe's own fills end where the imagery begins, the backdrop's start there
    expect(zooms("world-earth")[1]).toBe(5);
    expect(zooms("backdrop-earth")[0]).toBe(5);
    expect(zooms("world-water")[1]).toBe(5);
    expect(zooms("backdrop-water")[0]).toBe(5);
    // the backdrop's lines still start at the globe's end, or they'd be drawn twice
    expect(zooms("backdrop-roads_highway")[0]).toBe(6);
  });

  it("terrain: hillshade on the ground, separate source for 3D relief", () => {
    const flat = buildStyle({ ...base, terrain: true });
    expect(flat.sources[DEM_SOURCE]).toMatchObject({
      type: "raster-dem",
      url: "pmtiles://https://owm.test/tiles/terrain.pmtiles",
      encoding: "terrarium",
    });
    // the publishers are too many for the map: they are on the legal page
    const { attribution } = flat.sources[DEM_SOURCE] as { attribution: string };
    expect(attribution).toContain("Copernicus © DLR, Airbus");
    expect(attribution).toContain('href="/legal-notice#terrain"');
    expect(index(flat, HILLSHADE_LAYER)).toBeLessThan(index(flat, "roads_major"));
    expect(flat.terrain).toBeUndefined();
    const tilted = buildStyle({ ...base, terrain: true, terrain3d: true });
    expect(tilted.terrain).toEqual({ source: TERRAIN_SOURCE, exaggeration: 1.3 });
    expect(tilted.sources[TERRAIN_SOURCE]).toBeDefined();
  });

  it("public transport: its own tiles, a dimmed map under the lines, labels on top", () => {
    expect(ids(buildStyle(base)).filter((id) => id.startsWith("owm-pt"))).toEqual([]);
    const style = buildStyle({ ...base, transit: true, hiking: true });
    expect(style.sources[TRANSIT_SOURCE]).toMatchObject({
      url: "pmtiles://https://owm.test/tiles/transit.pmtiles",
    });
    // the dimming covers ground and roads, and the hiking routes, but not the lines or labels
    const dim = index(style, "owm-pt-dim");
    expect(dim).toBeGreaterThan(index(style, "roads_highway"));
    expect(dim).toBeLessThan(index(style, "owm-pt-rail"));
    expect(dim).toBeLessThan(index(style, "owm-routes-hiking"));
    // the badges over the basemap's labels, so POIs don't push them away
    expect(index(style, "owm-pt-urban-labels")).toBeGreaterThan(index(style, "pois"));
    // only public transport POIs before zoom 17
    const pois = style.layers.find((l) => l.id === "pois") as { filter?: unknown };
    expect(JSON.stringify(pois.filter)).toContain("bus_stop");
    // "owm-transit…" belongs to a planned trip's layers (transit/TransitLayer.tsx)
    expect(
      [...ids(style), ...Object.keys(style.sources)].filter((id) => id.startsWith("owm-transit")),
    ).toEqual([]);
    // a bundle's casings all lie under its lines
    expect(index(style, "owm-pt-urban-casing")).toBe(index(style, "owm-pt-urban") - 1);
    // dark lines are lightened on the dark map (`cd`, from the build)
    const urban = (dark: boolean) =>
      buildStyle({ ...base, dark, transit: true }).layers.find((l) => l.id === "owm-pt-urban");
    expect(urban(false)).toMatchObject({ paint: { "line-color": ["get", "c"] } });
    expect(urban(true)).toMatchObject({ paint: { "line-color": ["get", "cd"] } });
  });

  it("contours only with a contour tile URL", () => {
    const style = buildStyle({ ...base, contoursUrl: "dem-contour://{z}/{x}/{y}" });
    expect(style.sources[CONTOUR_SOURCE]).toBeDefined();
    expect(ids(style)).toContain("owm-contour-lines");
  });
});

describe("transit badge", () => {
  it("is a distance field: opaque inside, the edge at 191, empty outside", () => {
    const { width, height, data, options } = transitBadge();
    const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3];
    expect(options.sdf).toBe(true);
    expect(alpha(width / 2, height / 2)).toBe(255);
    expect(alpha(0, 0)).toBe(0);
    // the box's straight edge lies one buffer (16 px) in
    expect(alpha(width / 2, 16)).toBeGreaterThan(180);
    expect(alpha(width / 2, 16)).toBeLessThan(205);
  });
});

describe("3D buildings", () => {
  type Buildings = Extract<LayerSpecification, { type: "fill-extrusion" }>;
  const buildings = (options: Partial<StyleOptions> = {}) =>
    buildStyle({ ...base, ...options }).layers.find(
      (l) => l.id === BUILDINGS_3D_LAYER,
    ) as Buildings;

  it("draws only towers from the coarser tiles, and every building from 14", () => {
    const { filter } = featureFilter(buildings().filter as FilterSpecification, "test");
    const drawn = (zoom: number, properties: object) =>
      filter({ zoom }, { type: 3, properties: { kind: "building", ...properties } } as never);
    expect(drawn(13, { height: 120 })).toBe(true);
    expect(drawn(13, { height: 12 })).toBe(false);
    expect(drawn(13, {})).toBe(false);
    expect(drawn(14, { height: 12 })).toBe(true);
    expect(drawn(14, {})).toBe(true);
    expect(drawn(14, { height: 120, kind: "address" })).toBe(false);
  });

  it("are low while driving, parts on a roof too", () => {
    const metres = (driving3d: boolean, key: "height" | "base") => {
      const value = buildings({ driving3d }).paint?.[`fill-extrusion-${key}`];
      const parsed = createExpression(value, `fill-extrusion-${key}`);
      if (parsed.result === "error") throw new Error(JSON.stringify(parsed.value));
      const feature = { type: 3, properties: { height: 100, min_height: 20 } } as never;
      return parsed.value.evaluate({ zoom: 17 }, feature, {});
    };
    expect([metres(false, "height"), metres(false, "base")]).toEqual([100, 20]);
    expect([metres(true, "height"), metres(true, "base")]).toEqual([40, 8]);
  });
});

describe("carryOverOverlays", () => {
  it("keeps the active projection and building visibility while adding terrain", () => {
    const globe = { ...base, globe: true, terrain: true };
    const previous = buildStyle(globe);
    previous.projection = { type: "globe" };
    const buildings = previous.layers.find((l) => l.id === BUILDINGS_3D_LAYER);
    if (buildings?.type !== "fill-extrusion") throw new Error("Missing buildings");
    buildings.layout = { visibility: "visible" };

    const tilted = carryOverOverlays(previous, buildStyle({ ...globe, terrain3d: true }));
    expect(tilted.projection).toEqual(previous.projection);
    expect(tilted.terrain?.source).toBe(TERRAIN_SOURCE);
    expect(tilted.layers.find((l) => l.id === BUILDINGS_3D_LAYER)).toEqual(buildings);
    const lite = carryOverOverlays(tilted, buildStyle({ ...globe, lite: true }));
    expect(ids(lite)).not.toContain(BUILDINGS_3D_LAYER);
  });

  it("keeps the version that replaced a saved map", () => {
    const previous = buildStyle(base);
    const live = "pmtiles://https://owm.test/tiles/basemap.pmtiles?v=1";
    previous.sources.protomaps = { type: "vector", url: live };
    const next = carryOverOverlays(previous, buildStyle({ ...base, dark: true }));
    expect(next.sources.protomaps).toMatchObject({ url: live, attribution: expect.any(String) });
  });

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

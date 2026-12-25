import { featureFilter, validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { labelText } from "../map/basemap/layers.ts";
import { poiSprites } from "../map/basemap/pois.ts";
import { HUTS_LAYER, isPlace, THEME_CLICK_LAYERS } from "../map/themeTap.ts";
import { TRAIL_LEGEND, TRAILS, trailLayers } from "./style.ts";

const build = (dark = false) => trailLayers(dark, labelText("de") as never);
/** The visible lines or symbols drawn of something with these properties. */
const drawnBy = (sourceLayer: "trails" | "places", properties: object) =>
  build()
    .filter((l) => "source-layer" in l && l["source-layer"] === sourceLayer)
    .filter((l) => !/hit|casing|labels/.test(l.id))
    .filter((l) =>
      featureFilter((l as { filter?: never }).filter, "layers.filter").filter(
        { zoom: 14 } as never,
        { type: sourceLayer === "trails" ? 2 : 1, properties } as never,
      ),
    )
    .map((l) => l.id.replace("owm-trails-", ""));

describe.each(["light", "dark"] as const)("paths on the %s map", (look) => {
  const layers = build(look === "dark");

  it("are a valid style", () => {
    const style = {
      version: 8 as const,
      glyphs: "https://localhost/{fontstack}/{range}.pbf",
      sprite: "https://localhost/sprite",
      sources: {
        [TRAILS.source]: { type: "vector" as const, tiles: ["https://localhost/{z}/{x}/{y}"] },
      },
      layers,
    };
    expect(validateStyleMin(style)).toEqual([]);
  });

  it("have the legend's colours", () => {
    const paints = JSON.stringify(layers);
    for (const { swatch } of TRAIL_LEGEND.key(look))
      if ("line" in swatch) for (const color of swatch.line) expect(paints).toContain(color);
  });
});

it("draws each path once, and no two groups of grades with the same line", () => {
  expect([1, 2, 3, 4, 5, 6].map((grade) => drawnBy("trails", { grade }))).toEqual([
    ["easy"],
    ["mountain"],
    ["mountain"],
    ["alpine"],
    ["alpine"],
    ["alpine"],
  ]);
  expect(drawnBy("trails", { ferrata: 1 })).toEqual(["ferrata"]);
  expect(drawnBy("trails", { ferrata: 1, grade: 5 })).toEqual(["ferrata"]);
  const dashes = TRAIL_LEGEND.key("light").map(({ swatch }) =>
    JSON.stringify("dash" in swatch ? swatch.dash : "solid"),
  );
  expect(new Set(dashes).size).toBe(dashes.length);
});

it("has an icon for each kind of place", () => {
  const ids = new Set(poiSprites().map(({ id }) => id));
  const icons = new Set(JSON.stringify(build()).match(/poi:[\w:/-]+/g));
  expect(icons.size).toBe(4);
  for (const icon of icons) expect(ids).toContain(icon);
  for (const kind of ["alpine_hut", "wilderness_hut"])
    expect(drawnBy("places", { kind })).toEqual(["huts"]);
  for (const kind of ["shelter", "drinking_water"])
    expect(drawnBy("places", { kind })).toEqual(["places"]);
});

it("asks and taps layers there are", () => {
  const ids = build().map((l) => l.id);
  const taps = THEME_CLICK_LAYERS.filter((id) => id.startsWith("owm-trails"));
  for (const id of [...taps, ...TRAIL_LEGEND.layers, HUTS_LAYER]) expect(ids).toContain(id);
  expect(taps).toHaveLength(2);
  expect(build().filter(isPlace)).toHaveLength(2);
});

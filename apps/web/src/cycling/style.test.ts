import { featureFilter, validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { THEME_CLICK_LAYERS } from "../map/themeTap.ts";
import { CYCLEWAY_LEGEND, CYCLEWAYS, cyclewayLayers } from "./style.ts";

const short = (id: string) => id.replace("owm-cycleways-", "");
/** The visible layers that draw something with these properties. */
const drawnBy = (sourceLayer: "cycleways" | "sides", properties: object) =>
  cyclewayLayers(false)
    .filter((l) => "source-layer" in l && l["source-layer"] === sourceLayer)
    .filter((l) => !l.id.endsWith("hit"))
    .filter((l) =>
      featureFilter((l as { filter?: never }).filter, "layers.filter").filter(
        { zoom: 14 } as never,
        { type: 2, properties } as never,
      ),
    )
    .map((l) => short(l.id));

describe.each(["light", "dark"] as const)("cycle tracks on the %s map", (look) => {
  const layers = cyclewayLayers(look === "dark");

  it("are a valid style", () => {
    const style = {
      version: 8 as const,
      glyphs: "https://localhost/{fontstack}/{range}.pbf",
      sources: {
        [CYCLEWAYS.source]: { type: "vector" as const, tiles: ["https://localhost/{z}/{x}/{y}"] },
      },
      layers,
    };
    expect(validateStyleMin(style)).toEqual([]);
  });

  it("have the legend's colours", () => {
    const paints = JSON.stringify(layers);
    for (const { swatch } of CYCLEWAY_LEGEND.key(look))
      if ("line" in swatch) for (const color of swatch.line) expect(paints).toContain(color);
      else if ("mark" in swatch) expect(paints).toContain(swatch.color);
  });
});

it("draws each thing once, and what is shared never as a solid line", () => {
  expect(drawnBy("cycleways", { kind: "track" })).toEqual(["casing", "track"]);
  expect(drawnBy("cycleways", { kind: "shared" })).toEqual(["casing", "shared"]);
  expect(drawnBy("cycleways", { kind: "street" })).toEqual(["street"]);
  expect(drawnBy("cycleways", { kind: "track", both: 1 })).toEqual(["beside-both"]);
  expect(drawnBy("cycleways", { kind: "lane", both: 1 })).toEqual(["lane-both"]);
  expect(drawnBy("cycleways", { kind: "none" })).toEqual(["none"]);
  expect(drawnBy("sides", { kind: "track" })).toEqual(["beside-side"]);
  expect(drawnBy("sides", { kind: "lane", own: 1 })).toEqual(["lane-side"]);
  for (const kind of ["advisory", "bus", "shared"])
    expect(drawnBy("sides", { kind })).toEqual(["soft-side"]);
  const dashed = cyclewayLayers(false).filter((l) => JSON.stringify(l).includes("dasharray"));
  expect(dashed.map((l) => short(l.id))).toEqual([
    "shared",
    "lane-both",
    "lane-side",
    "soft-both",
    "soft-side",
  ]);
});

it("asks and taps layers there are", () => {
  const ids = cyclewayLayers(false).map((l) => l.id);
  const taps = THEME_CLICK_LAYERS.filter((id) => id.startsWith("owm-cycleways"));
  for (const id of [...taps, ...CYCLEWAY_LEGEND.layers]) expect(ids).toContain(id);
  expect(taps).toHaveLength(2);
});

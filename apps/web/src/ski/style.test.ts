import { featureFilter, validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { THEME_CLICK_LAYERS } from "../map/themeTap.ts";
import { LIFT_LEGEND, liftLayers, PISTE_LEGEND, PISTES, pisteLayers } from "./style.ts";

const all = (dark: boolean) => [...pisteLayers(dark), ...liftLayers(dark)];

/** The line layers that draw something with these properties. */
const drawnBy = (sourceLayer: string, properties: object) =>
  all(false)
    .filter((l) => l.type === "line" && l["source-layer"] === sourceLayer)
    .filter((l) =>
      featureFilter((l as { filter?: never }).filter, "layers.filter").filter(
        { zoom: 14 } as never,
        { type: 2, properties } as never,
      ),
    )
    .map((l) => l.id);

describe.each(["light", "dark"] as const)("pistes and lifts on the %s map", (look) => {
  const layers = all(look === "dark");

  it("are a valid style", () => {
    const style = {
      version: 8 as const,
      glyphs: "https://localhost/{fontstack}/{range}.pbf",
      sources: {
        [PISTES.source]: { type: "vector" as const, tiles: ["https://localhost/{z}/{x}/{y}"] },
      },
      layers,
    };
    expect(validateStyleMin(style)).toEqual([]);
  });

  it("have the legend's colours", () => {
    const paints = JSON.stringify(layers);
    const items = [PISTE_LEGEND, LIFT_LEGEND].flatMap((legend) => legend.key(look));
    for (const { swatch } of items)
      if ("line" in swatch) for (const color of swatch.line) expect(paints).toContain(color);
  });
});

it("never draws what isn't secured as a piste", () => {
  for (const kind of ["offpiste", "skitour"])
    expect(drawnBy("pistes", { kind, level: 2 })).toEqual(["owm-pistes-tour"]);
  // (a marked route over open mountains, as in Norway)
  expect(drawnBy("pistes", { kind: "nordic", ungroomed: 1 })).toEqual(["owm-pistes-tour"]);
  expect(drawnBy("pistes", { kind: "downhill", level: 2 })).toEqual([
    "owm-pistes-casing",
    "owm-pistes-downhill",
  ]);
});

it("draws every lift once: those for walkers apart", () => {
  expect(drawnBy("lifts", { kind: "gondola" })).toEqual(["owm-lifts", "owm-lifts-ticks"]);
  for (const only of [{ snow: 1 }, { winter: 1 }])
    expect(drawnBy("lifts", { kind: "chair_lift", ...only })).toEqual(["owm-pistes-drag-lifts"]);
});

it("asks and taps layers there are", () => {
  const ids = all(false).map((l) => l.id);
  for (const id of [
    ...THEME_CLICK_LAYERS.filter((id) => !/^owm-(cycleways|trails)/.test(id)),
    ...PISTE_LEGEND.layers,
    ...LIFT_LEGEND.layers,
  ])
    expect(ids).toContain(id);
});

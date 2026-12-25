import { beforeAll, describe, expect, it, vi } from "vitest";
import { keyAt } from "../ui/LayerLegend.tsx";
import { LEGEND_LAYERS, type LegendLayer, type MapLook } from "./legend.ts";
import { buildStyle } from "./style.ts";

beforeAll(() => {
  vi.stubGlobal("window", { location: { origin: "https://owm.test" } });
});

const styleOf = (look: MapLook) =>
  buildStyle({
    dark: look === "dark",
    base: look === "satellite" ? "satellite" : "map",
    terrain: false,
    terrain3d: false,
    contoursUrl: "owm-contours://{z}/{x}/{y}",
    hiking: true,
    cycling: true,
    indoor: true,
    transit: true,
  });

describe.each(Object.entries<LegendLayer>(LEGEND_LAYERS))("the legend of %s", (id, layer) => {
  it.each(["light", "dark", "satellite"] as const)("has the colours of the %s map", (look) => {
    const drawn = styleOf(look).layers.filter((l) => "source" in l && l.source === layer.source);
    const paints = JSON.stringify(drawn).toLowerCase();
    // (a line's own colour comes with the tiles, the sample shows three)
    const colors = layer
      .key(look)
      .filter((item) => item.label !== "legendUrban")
      .flatMap(
        ({ swatch }) =>
          "line" in swatch
            ? [...swatch.line, swatch.casing ?? swatch.line[0]]
            : "dot" in swatch
              ? [swatch.dot, swatch.ring]
              : [], // the sprite's box
      );
    for (const color of colors) expect(paints).toContain(String(color).toLowerCase());
  });

  it("asks the style's own layers, from the zoom they start at", () => {
    const layers = styleOf("light").layers.filter((l) => layer.layers.includes(l.id));
    expect(layers.map((l) => l.id).sort()).toEqual([...layer.layers].sort());
    // (a style layer without a zoom starts with its archive's tiles)
    const starts = layers.map((l) => l.minzoom ?? layer.from);
    expect(Math.min(...starts)).toBe(layer.from);
    // and the key has something to say from there on
    if (id !== "indoor") expect(keyAt(layer.key("light"), layer.from).shown).not.toEqual([]);
  });
});

it("a key has what is drawn at the zoom, and says when there is more further in", () => {
  const labels = (id: "hiking" | "contours", zoom: number) => {
    const { shown, more } = keyAt(LEGEND_LAYERS[id].key("light"), zoom);
    return [...shown.map((i) => i.n ?? i.label), more];
  };
  expect(labels("hiking", 6)).toEqual(["legendLongRoute", true]);
  expect(labels("hiking", 14)).toEqual([
    "legendLongRoute",
    "networkRegional",
    "networkLocal",
    "legendJunction",
    false,
  ]);
  // other steps further in are the same lines
  expect(labels("contours", 11)).toEqual([50, 250, false]);
  expect(labels("contours", 17)).toEqual([5, 25, false]);
});

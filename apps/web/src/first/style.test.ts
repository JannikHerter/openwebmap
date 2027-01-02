import { readFileSync } from "node:fs";
import { VectorTile } from "@mapbox/vector-tile";
import {
  Color,
  featureFilter,
  latest,
  normalizePropertyExpression,
} from "@maplibre/maplibre-gl-style-spec";
import { PbfReader } from "pbf";
import { expect, test } from "vitest";
import { FIRST_MAX_ZOOM } from "../map/defaultView.ts";
import { evaluate, type Feature, parseColor, propsRead } from "./expression.ts";
import { firstStyle } from "./style.ts";
import { readTile } from "./tile.ts";

const bytes = new Uint8Array(readFileSync(new URL("overview.mvt", import.meta.url)));
const tile = readTile(bytes);
const styles = [firstStyle(false), firstStyle(true)];
const ZOOMS = [5, 5.6, 6, 6.37, 7.5, FIRST_MAX_ZOOM];

/** What MapLibre makes of a value of the style. */
function theirs(name: string, value: unknown, zoom: number, feature: Feature): unknown {
  const spec = Object.entries(latest)
    .filter(([group]) => /^(paint|layout)_/.test(group))
    .map(([, properties]) => (properties as Record<string, unknown>)[name])
    .find(Boolean);
  const parsed = normalizePropertyExpression(
    value as never,
    `layers[0].paint.${name}`,
    spec as never,
  );
  return parsed.evaluate(
    { zoom } as never,
    {
      type: feature.type,
      properties: feature.props,
    } as never,
  );
}

/** Numbers and colours up to rounding, the rest exactly. */
function same(ours: unknown, their: unknown) {
  if (their instanceof Color) {
    const { r, g, b, a } = their;
    const [red, green, blue, alpha] = parseColor(ours as string);
    const expected = [r * 255, g * 255, b * 255].map((c) => (a ? c / a : 0));
    [red, green, blue].forEach((c, i) => {
      expect(Math.abs((a ? c : 0) - (expected[i] as number))).toBeLessThan(1);
    });
    expect(alpha).toBeCloseTo(a, 3);
  } else if (typeof their === "number") expect(ours).toBeCloseTo(their, 6);
  else expect(String(ours ?? "")).toBe(String(their ?? ""));
}

test("reads the start map's tile as Mapbox's own reader does", () => {
  const reference = new VectorTile(new PbfReader(bytes));
  expect([...tile.keys()]).toEqual(Object.keys(reference.layers));
  for (const [name, layer] of tile) {
    const other = reference.layers[name];
    if (!other) throw new Error(name);
    expect(layer.extent).toBe(other.extent);
    expect(layer.features.length).toBe(other.length);
    layer.features.forEach((feature, i) => {
      const theirFeature = other.feature(i);
      expect(feature.type).toBe(theirFeature.type);
      expect(feature.props).toEqual({ ...theirFeature.properties });
      const rings: Array<Array<{ x: number; y: number }>> = [];
      feature.draw({
        moveTo: (x, y) => rings.push([{ x, y }]),
        lineTo: (x, y) => rings.at(-1)?.push({ x, y }),
        closePath: () => rings.at(-1)?.push(rings.at(-1)?.[0] as { x: number; y: number }),
      });
      expect(rings).toEqual(
        theirFeature.loadGeometry().map((ring) => ring.map(({ x, y }) => ({ x, y }))),
      );
    });
  }
}, 60_000);

test("works out the style's values and filters as MapLibre does", () => {
  let compared = 0;
  for (const layer of styles.flat()) {
    expect(layer.minzoom ?? 0).toBeLessThanOrEqual(FIRST_MAX_ZOOM);
    const features = tile.get(layer.from ?? "")?.features ?? [];
    // one of each kind of feature is enough
    const names = [...propsRead([layer.filter, Object.values(layer.look)])];
    const kinds = new Map<string, Feature>(
      features.map((f) => [`${f.type}|${names.map((n) => f.props[n]).join("|")}`, f]),
    );
    if (!layer.from) kinds.set("", { type: 0, props: {} });
    const filter = layer.filter
      ? featureFilter(layer.filter as never, "layers[0].filter")
      : undefined;
    for (const feature of kinds.values()) {
      if (filter) {
        const theirAnswer = filter.filter(
          { zoom: 5 } as never,
          {
            type: feature.type,
            properties: feature.props,
          } as never,
        );
        expect(Boolean(evaluate(layer.filter, 5, feature)), layer.id).toBe(theirAnswer);
        if (!theirAnswer) continue;
      }
      for (const [name, value] of Object.entries(layer.look))
        for (const zoom of ZOOMS) {
          same(evaluate(value, zoom, feature), theirs(name, value, zoom, feature));
          compared++;
        }
    }
  }
  expect(compared).toBeGreaterThan(1000);
}, 60_000);

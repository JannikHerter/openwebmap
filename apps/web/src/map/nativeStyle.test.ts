import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import type { StyleSpecification } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { countryAt } from "../../../../packages/shared/src/countries.ts";
import { legendAsset, listsAsMatch, nativeAssets } from "../../scripts/export-native-style.ts";
import {
  fillShieldTemplate,
  type ShieldTemplate,
  withLocalShields,
} from "../../scripts/native-shields.ts";
import { SHIELD_TABLE } from "./basemap/shield-table.ts";
import { NEUTRAL, shieldLayers } from "./basemap/shields.ts";
import { lineMatches } from "./basemap/test-lines.ts";
import { SHIELD_TILES_SOURCE } from "./style.ts";

// CPU-bound: every country's expressions, built twice and compared (basemap.test.ts)
vi.setConfig({ testTimeout: 60_000 });

/**
 * The Android app ships copies of the map style (apps/android/app/src/main/assets/style).
 * A change to map/style.ts or map/basemap/ must be exported again, or the phone
 * draws another map than the browser.
 */
describe("the Android app's map styles", () => {
  const assets = nativeAssets();
  it("bundles the web tile worker, shaders and footprint matching in the terrain viewer", () => {
    // The hooks include functions by value. Use the same TS loader as the
    // exporter, before Vitest rewrites their source and import names.
    const script = fileURLToPath(new URL("../../scripts/export-terrain.ts", import.meta.url));
    execFileSync(process.execPath, [script, "--check"]);
  });
  it("only the two vector looks ship the detailed scene, hidden until tilt", () => {
    for (const name of ["light", "dark", "satellite", "satellite-dark"]) {
      const style: StyleSpecification = JSON.parse(assets[name] ?? "");
      const scene = style.layers.filter((layer) => layer.type === "fill-extrusion");
      const vector = !name.startsWith("satellite");
      expect(scene.map((layer) => layer.id)).toEqual(
        vector ? ["owm-canopy", "owm-buildings-3d", "owm-transport-3d"] : ["owm-buildings-3d"],
      );
      for (const layer of scene) {
        expect(layer.layout?.visibility).toBe("none");
        expect(layer.source).toBe("protomaps");
      }
      const walls = scene.find((layer) => layer.id === "owm-buildings-3d");
      expect(walls?.paint?.["fill-extrusion-opacity"]).toBe(vector ? 1 : 0.75);
      const ground = style.layers.find((l) => l.id === "owm-ground");
      if (vector) {
        expect(ground?.layout?.visibility).toBe("none");
        const ids = style.layers.map((l) => l.id);
        for (const id of ["owm-water_stream", "owm-water_river", "owm-shore"]) {
          expect(style.layers[ids.indexOf(id)]?.layout?.visibility).toBe("none");
        }
        expect(ids.indexOf("owm-water_river")).toBeLessThan(ids.indexOf("water"));
        expect(ids.indexOf("owm-shore")).toBeGreaterThan(ids.indexOf("water"));
        expect(ids.indexOf("water_river")).toBeGreaterThan(ids.indexOf("water"));
        expect(style.sources["owm-imagery"]).toMatchObject({
          tileSize: 2048,
          minzoom: 15,
          maxzoom: 17,
          tiles: [expect.stringContaining("&ground=1")],
        });
        expect(style.layers.findIndex((l) => l.id === "owm-ground")).toBeLessThan(
          style.layers.findIndex((l) => l.id === "water"),
        );
      } else expect(ground).toBeUndefined();
    }
  });
  for (const [name, json] of Object.entries({ ...assets, legend: legendAsset() })) {
    it(`${name}.json is what the style builder gives now`, () => {
      const file = new URL(
        `../../../android/app/src/main/assets/style/${name}.json`,
        import.meta.url,
      );
      const hint = "run: pnpm --filter @openwebmap/web export-native-style";
      expect(readFileSync(file, "utf8") === json, hint).toBe(true);
    });
  }

  const template: ShieldTemplate = JSON.parse(assets["local-shields"] ?? "");
  it("the offline shields are each country's own expressions, neutral ones elsewhere", () => {
    const missing = Object.keys(SHIELD_TABLE).filter((code) => !template.countries[code]);
    // smaller than what is left of its border
    expect(missing).toEqual(["va"]);
    for (const code of Object.keys(template.countries)) {
      // without the last part of the filter, which asks for the country
      const layers = fillShieldTemplate(template, [code]).map((layer) => {
        const { maxzoom: _, filter, ...rest } = layer as { maxzoom?: number; filter: unknown[] };
        return { ...rest, filter: filter.slice(0, -1) };
      });
      const expected = listsAsMatch([
        ...shieldLayers("protomaps", SHIELD_TABLE[code] ?? NEUTRAL, `roads_shields_${code}`),
        ...shieldLayers("protomaps", NEUTRAL),
      ]);
      // (Vitest would print them)
      expect(isDeepStrictEqual(layers, expected), code).toBe(true);
    }
  });

  it("the app's style with four countries filled in is valid, with 13 shield layers", () => {
    const style: StyleSpecification = JSON.parse(
      (assets.light ?? "")
        .replaceAll('"owm:region"', '{"type":"Polygon","coordinates":[]}')
        .replaceAll('"owm:camera"', "[0,40,20,60]"),
    );
    const local = withLocalShields(style, fillShieldTemplate(template, ["de", "fr", "be", "gb"]));
    expect(validateStyleMin(local)).toEqual([]);
    const shields = local.layers.filter((l) => l.id.startsWith("roads_shields"));
    expect(JSON.stringify(shields)).not.toContain("owm:");
    expect(local.sources[SHIELD_TILES_SOURCE]).toBeUndefined();
    // the count doesn't grow with the countries of the table
    const ids = shields.map((l) => l.id);
    expect(ids).toHaveLength(4 * 3 + 1);
    // the neutral ones on top, right above the world overview's
    expect(ids.at(-1)).toBe("roads_shields");
    const at = local.layers.findIndex((l) => l.id === "backdrop-roads_shields");
    expect(local.layers[at + 1]?.id).toBe("roads_shields_de_3");
  });

  it("the simplified outlines agree with the borders, a kilometre or so aside", () => {
    // around towns and along both sides of borders, coasts and islands: a short road each
    const places: [string, number, number][] = [
      ["de", 9.367, 48.329],
      ["de", 6.083, 50.776], // Aachen
      ["nl", 5.69, 50.851], // Maastricht
      ["nl", 5.185, 53.009], // on the Afsluitdijk
      ["be", 5.847, 50.651], // Welkenraedt
      ["lu", 6.13, 49.611],
      ["de", 7.155, 53.707], // Norderney
      ["de", 13.64, 54.516], // Sassnitz
      ["ch", 7.59, 47.55], // Basel
      ["at", 13.045, 47.8], // Salzburg
      ["li", 9.521, 47.141],
      ["fr", 7.75, 48.58], // Strasbourg
      ["fr", 9.45, 42.7], // Bastia
      ["es", -8.72, 42.23], // Vigo
      ["pt", -8.61, 41.15],
      ["gb", -7.32, 54.995], // Derry
      ["ie", -6.4, 54.0], // Dundalk
      ["gb", -7.4, 57.77], // Benbecula
      ["it", 12.45, 41.89],
      ["sm", 12.447, 43.936],
      ["no", 25.78, 71.17], // the North Cape
      ["gr", 25.14, 35.33], // Heraklion
      ["tr", 26.56, 41.67], // Edirne
      ["hr", 18.09, 42.65], // Dubrovnik
      ["pl", 14.6, 53.43], // Szczecin
    ];
    for (const [code, lon, lat] of places) {
      expect(countryAt([lon, lat]), `${code} ${lon},${lat}`).toBe(code);
      const road: [number, number][] = [
        [lon, lat],
        [lon + 0.001, lat + 0.001],
      ];
      const hits = Object.entries(template.countries)
        .filter(([, c]) => lineMatches(c.within, road))
        .map(([c]) => c);
      expect(hits, `${lon},${lat}`).toEqual([code]);
    }
  });

  it("a road across a border is in neither country: the neutral shield", () => {
    const road: [number, number][] = [
      [6.09, 50.775], // Aachen
      [5.98, 50.77], // Vaals
    ];
    const layers = fillShieldTemplate(template, ["de", "nl", "be"]);
    const drawn = layers.filter((l) => {
      const { filter } = l as unknown as { filter: unknown[] };
      return lineMatches(filter.at(-1), road);
    });
    expect(drawn.map((l) => l.id)).toEqual(["roads_shields"]);
  });
});

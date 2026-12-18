import { readFileSync } from "node:fs";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import { nativeAssets, nativeStyle, STYLES } from "../../scripts/export-native-style.ts";
import { SHIELD_TILES_SOURCE } from "./style.ts";

/**
 * The Android app ships copies of the map style (apps/android/app/src/main/assets/style).
 * A change to map/style.ts or map/basemap/ must be exported again, or the phone
 * draws another map than the browser.
 */
describe("the Android app's map styles", () => {
  const assets = nativeAssets();
  for (const [name, json] of Object.entries(assets)) {
    it(`${name}.json is what the style builder gives now`, () => {
      const file = new URL(
        `../../../android/app/src/main/assets/style/${name}.json`,
        import.meta.url,
      );
      const hint = "run: pnpm --filter @openwebmap/web export-native-style";
      expect(readFileSync(file, "utf8") === json, hint).toBe(true);
    });
  }

  for (const [name, options] of Object.entries(STYLES)) {
    it(`${name} with the shared shields is exactly the style built for a basemap alone`, () => {
      const style: StyleSpecification = JSON.parse(assets[name] ?? "");
      const local: LayerSpecification[] = JSON.parse(assets["local-shields"] ?? "");
      const shield = (layer: LayerSpecification) =>
        ("source" in layer && layer.source === SHIELD_TILES_SOURCE) ||
        layer.id === "backdrop-roads_shields";
      const first = style.layers.findIndex(shield);
      expect(first).toBeGreaterThan(0);
      style.layers = style.layers.filter((layer) => !shield(layer));
      style.layers.splice(first, 0, ...local);
      delete style.sources[SHIELD_TILES_SOURCE];
      expect(
        `${JSON.stringify(style)}\n` === nativeStyle({ ...options, shields: "expressions" }),
      ).toBe(true);
    });
  }
});

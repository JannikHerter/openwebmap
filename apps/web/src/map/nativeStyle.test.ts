import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nativeStyle, STYLES } from "../../scripts/export-native-style.ts";

/**
 * The Android app ships copies of the map style (apps/android/app/src/main/assets/style).
 * A change to map/style.ts or to @protomaps/basemaps must be exported again, or the phone
 * draws another map than the browser.
 */
describe("the Android app's map styles", () => {
  for (const [name, options] of Object.entries(STYLES)) {
    it(`${name}.json is what the style builder gives now`, () => {
      const file = new URL(
        `../../../android/app/src/main/assets/style/${name}.json`,
        import.meta.url,
      );
      const hint = "run: pnpm --filter @openwebmap/web export-native-style";
      expect(readFileSync(file, "utf8") === nativeStyle(options), hint).toBe(true);
    });
  }
});

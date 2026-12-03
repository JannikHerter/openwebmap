/**
 * Writes the map styles of the Android app (apps/android/app/src/main/assets/style/) from the
 * web app's own style builder, so both draw the same map:
 *
 *   pnpm --filter @openwebmap/web export-native-style          # write
 *   pnpm --filter @openwebmap/web export-native-style --check  # fail if the files are stale
 *
 * Run it after changing map/style.ts or map/basemap/. The app replaces
 * `https://owm.invalid` with its server and `name:xx` with the label language at runtime.
 *
 * What MapLibre Native can't do is taken out here: feature-state (no API for it on Android),
 * and the HTML of the attributions (the app shows credits in its own "About").
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { buildStyle, type StyleOptions } from "../src/map/style.ts";

/** Replaced by the app with the server it talks to. */
export const ORIGIN = "https://owm.invalid";
/** Stands for the label language in the files; the app puts en, de, nl or fr there. */
export const LANG = "xx";

const outDir = new URL("../../android/app/src/main/assets/style/", import.meta.url);

function forNative(style: StyleSpecification): StyleSpecification {
  const sources = Object.fromEntries(
    Object.entries(style.sources).map(([id, source]) => {
      const { attribution: _attribution, ...rest } = source as { attribution?: string };
      return [id, rest];
    }),
  ) as StyleSpecification["sources"];
  const layers = style.layers.map((layer): LayerSpecification => {
    if (layer.type !== "fill-extrusion") return layer;
    // the web app flattens outlines that have building parts through feature-state
    return {
      ...layer,
      paint: { ...layer.paint, "fill-extrusion-height": ["coalesce", ["get", "height"], 8] },
    };
  });
  return { ...style, sources, layers };
}

const base: StyleOptions = {
  dark: false,
  base: "map",
  terrain: false,
  terrain3d: false,
  origin: ORIGIN,
  lang: LANG,
};

export const STYLES: Record<string, StyleOptions> = {
  light: base,
  dark: { ...base, dark: true },
  satellite: { ...base, base: "satellite" },
  // below zoom 11, where the imagery begins, the dark map
  "satellite-dark": { ...base, base: "satellite", dark: true },
};

export function nativeStyle(options: StyleOptions): string {
  return `${JSON.stringify(forNative(buildStyle(options)))}\n`;
}

/**
 * The app gets each language by replacing the placeholder in the label expressions (the
 * English fallbacks in them stay). That only holds while the label expressions name the
 * language in one place (basemap/layers.ts `labelText`): checked on every export.
 */
function checkLanguageSwap(): void {
  for (const lang of ["en", "de", "nl", "fr"]) {
    const swapped = nativeStyle(base).replaceAll(`name:${LANG}`, `name:${lang}`);
    if (swapped !== nativeStyle({ ...base, lang }))
      throw new Error(
        `labels in "${lang}" are more than a "name:${LANG}" swap: export a style per language`,
      );
  }
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  checkLanguageSwap();
  if (!check) mkdirSync(outDir, { recursive: true });
  let stale = false;
  for (const [name, options] of Object.entries(STYLES)) {
    const file = new URL(`${name}.json`, outDir);
    const json = nativeStyle(options);
    if (check) {
      let current = "";
      try {
        current = readFileSync(file, "utf8");
      } catch {
        // missing counts as stale
      }
      if (current !== json) {
        stale = true;
        console.error(`stale: ${file.pathname}`);
      }
    } else {
      writeFileSync(file, json);
      console.log(`wrote ${file.pathname} (${Math.round(json.length / 1024)} kB)`);
    }
  }
  if (stale) {
    console.error("run: pnpm --filter @openwebmap/web export-native-style");
    process.exit(1);
  }
}

/**
 * Regenerate the shared map bounds, route limits and new countries' outlines from regions.sh.
 * Run from an operator checkout (no server changes). After adding an extract, pass its
 * Valhalla admins.sqlite. The local datatools image supplies ogr2ogr.
 *
 *   node scripts/data/region-clients.ts data/valhalla-next/admins.sqlite
 */
import { execFileSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "../../packages/shared/src/index.ts";
import { encodePolyline } from "../../packages/shared/src/polyline.ts";

type Box = [number, number, number, number];
type Region = { countries: string[]; bounds: Box; roadLimit: number };
type Area = [code: string, bounds: Box, rings: string[]];
type Borders = {
  features: {
    properties: { iso_code?: string | null };
    geometry:
      | { type: "MultiPolygon"; coordinates: Position[][][] }
      | { type: "Polygon"; coordinates: Position[][] };
  }[];
};

// Keep the existing applications' carefully adjusted outlines and initial view.
const BUILT_IN = ["de", "nl", "be", "lu", "at", "ch", "li"];

export function readRegion(): Region {
  const [box = "", road, ...countries] = execFileSync(
    "bash",
    [
      "-ec",
      `source "$1"; printf "%s\\n" "$TILES_BBOX" "$ROAD_ROUTE_LIMIT_M" "\${COUNTRY_CODES[@]}"`,
      "bash",
      join(import.meta.dirname, "regions.sh"),
    ],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n");
  return { countries, bounds: box.split(",").map(Number) as Box, roadLimit: Number(road) };
}

function outlines(file: string): Borders {
  // Only 2D national multipolygons. Simplify the display copy to about 300 m. The
  // original polygons in the routing graph and every tile remain untouched.
  const json = execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "-v",
      `${realpathSync(file)}:/admins.sqlite:ro`,
      "openwebmap/datatools:local",
      "ogr2ogr",
      "-f",
      "GeoJSON",
      "/vsistdout/",
      "/admins.sqlite",
      "admins",
      "-where",
      "admin_level=2",
      "-select",
      "iso_code",
      "-simplify",
      "0.003",
      "-lco",
      "COORDINATE_PRECISION=5",
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(json) as Borders;
}

function boxOf(ring: Position[]): Box {
  let w = 180,
    s = 90,
    e = -180,
    n = -90;
  for (const [x, y] of ring) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90)
      throw new Error("Invalid country boundary point");
    w = Math.min(w, x);
    s = Math.min(s, y);
    e = Math.max(e, x);
    n = Math.max(n, y);
  }
  if (
    ring.length < 4 ||
    !(w < e && s < n) ||
    ring[0]?.[0] !== ring.at(-1)?.[0] ||
    ring[0]?.[1] !== ring.at(-1)?.[1]
  )
    throw new Error("Invalid country boundary ring");
  return [w, s, e, n];
}

export function clientRegion(region: Region, borders?: Borders) {
  const { countries, bounds, roadLimit } = region;
  const [w, s, e, n] = bounds;
  if (bounds.length !== 4 || !(-180 <= w && w < e && e <= 180 && -90 <= s && s < n && n <= 90))
    throw new Error("Invalid TILES_BBOX");
  if (!Number.isSafeInteger(roadLimit) || roadLimit <= 0)
    throw new Error("Invalid ROAD_ROUTE_LIMIT_M");
  if (
    !countries.length ||
    countries.some((c) => !/^[a-z]{2}$/.test(c)) ||
    new Set(countries).size !== countries.length
  )
    throw new Error("Invalid country list");
  const areas: Area[] = [];
  for (const code of countries) {
    if (BUILT_IN.includes(code)) continue;
    for (const { properties, geometry } of borders?.features ?? []) {
      if (properties.iso_code?.toLowerCase() !== code) continue;
      const polygons =
        geometry.type === "MultiPolygon" ? geometry.coordinates : [geometry.coordinates];
      for (const rings of polygons) {
        const box = boxOf(rings[0] ?? []);
        // A country with overseas territories may also have areas outside the extract.
        if (box[0] > e || box[2] < w || box[1] > n || box[3] < s) continue;
        areas.push([
          code,
          box,
          rings.map((ring) => {
            boxOf(ring);
            const encoded = encodePolyline(ring.slice(0, -1), 5);
            if (encoded.length > 60_000)
              throw new Error(`${code} ring exceeds a JVM string constant`);
            return encoded;
          }),
        ]);
      }
    }
    if (!areas.some(([c]) => c === code))
      throw new Error(
        `No outline for ${code} inside TILES_BBOX. Supply the expanded graph's admins.sqlite.`,
      );
  }
  // The smallest countries win where the simplified outlines overlap.
  const size = ([, [w, s, e, n]]: Area) => (e - w) * (n - s);
  areas.sort((a, b) => size(a) - size(b));
  const view: Box =
    countries.length === BUILT_IN.length &&
    !areas.length &&
    w <= 2.54 &&
    s <= 45.82 &&
    e >= 17.16 &&
    n >= 55.06
      ? [2.54, 45.82, 17.16, 55.06]
      : bounds;
  const header = "// Generated by scripts/data/region-clients.ts from regions.sh. Do not edit.";
  const credit = areas.length
    ? "\n// Additional outlines © OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright"
    : "";
  const kotlinBox = (box: Box) =>
    `BBox(${box.map((x) => (Number.isInteger(x) ? x.toFixed(1) : x)).join(", ")})`;
  const kt = `${header}${credit}
package org.openwebmap.app.core.geo

val REGION_BOUNDS = ${kotlinBox(bounds)}
val COUNTRIES_BOUNDS = ${kotlinBox(view)}
internal const val ROAD_ROUTE_LIMIT_M = ${roadLimit}.0
internal val ADDITIONAL_AREAS = listOf<CountryArea>(${areas.map(([code, box, rings]) => `\n    CountryArea("${code}", ${kotlinBox(box)}, listOf(${rings.map((r) => JSON.stringify(r)).join(", ")})),`).join("")}${areas.length ? "\n" : ""})
`;
  const ts = `${header}${credit}
export const REGION_CODES = ${JSON.stringify(countries)} as const;
export const REGION_BOX = ${JSON.stringify(bounds)} as const;
export const INITIAL_BOX = ${JSON.stringify(view)} as const;
export const ROAD_ROUTE_LIMIT_M = ${roadLimit};
export const ADDITIONAL_AREAS: Array<[code: (typeof REGION_CODES)[number], box: [number, number, number, number], rings: string[]]> = ${JSON.stringify(areas)};
`;
  return { ts, kt };
}

if (import.meta.main) {
  const region = readRegion();
  const file = process.argv[2];
  if (process.argv.length > 3 || file?.startsWith("-"))
    throw new Error(
      "usage: node scripts/data/region-clients.ts [data/valhalla-next/admins.sqlite]",
    );
  const { ts, kt } = clientRegion(region, file ? outlines(file) : undefined);
  const root = join(import.meta.dirname, "../..");
  const target = "packages/shared/src/region.ts";
  const formatted = execFileSync(
    join(root, "node_modules/.bin/biome"),
    ["format", `--stdin-file-path=${target}`],
    { input: ts, cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  writeFileSync(join(root, target), formatted);
  writeFileSync(
    join(root, "apps/android/app/src/main/java/org/openwebmap/app/core/geo/RegionData.kt"),
    kt,
  );
  console.log(
    `Generated region settings for ${region.countries.join(", ")}. Run pnpm --filter @openwebmap/web export-native-style.`,
  );
}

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
import type { CountryArea } from "../../apps/web/src/lib/region.ts";
import type { Position } from "../../packages/shared/src/index.ts";
import { encodePolyline } from "../../packages/shared/src/polyline.ts";

type Box = [number, number, number, number];
type Region = { countries: string[]; bounds: Box; roadLimit: number };
type Area = CountryArea<string>;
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
  if (!road || !/^\d+$/.test(road)) throw new Error("Invalid ROAD_ROUTE_LIMIT_M");
  const bounds = box.split(",").map((x) => (x.trim() ? Number(x) : Number.NaN)) as Box;
  return { countries, bounds, roadLimit: Number(road) };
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

/** Only the coverage hints use these rings. Three decimals round by at most
 * 0.0005° after simplification. Keep tiny islands and holes at full precision. */
function packRing(ring: Position[], [w, s, e, n] = boxOf(ring)): [number, string] {
  const precision = e - w < 0.1 || n - s < 0.1 ? 5 : 3;
  const encoded = encodePolyline(ring.slice(0, -1), precision);
  if (encoded.length > 60_000) throw new Error("Ring exceeds a JVM string constant");
  return [precision, encoded];
}

export function countryAreas(region: Region, borders?: Borders): Area[] {
  const { countries, bounds, roadLimit } = region;
  const [w, s, e, n] = bounds;
  if (bounds.length !== 4 || !(-180 <= w && w < e && e <= 180 && -90 <= s && s < n && n <= 90))
    throw new Error("Invalid TILES_BBOX");
  if (!Number.isSafeInteger(roadLimit) || roadLimit <= 0)
    throw new Error("Invalid ROAD_ROUTE_LIMIT_M");
  if (
    !BUILT_IN.every((c) => countries.includes(c)) ||
    countries.some((c) => !/^[a-z]{2}$/.test(c)) ||
    new Set(countries).size !== countries.length
  )
    throw new Error(
      "Invalid country list. Keep the seven built-in countries and add unique ISO codes.",
    );
  const areas: Area[] = [];
  for (const code of countries) {
    if (BUILT_IN.includes(code)) continue;
    for (const { properties, geometry } of borders?.features ?? []) {
      if (properties.iso_code?.toLowerCase() !== code) continue;
      const polygons =
        geometry.type === "MultiPolygon" ? geometry.coordinates : [geometry.coordinates];
      for (const [outer = [], ...holes] of polygons) {
        const box = boxOf(outer);
        // A country with overseas territories may also have areas outside the extract.
        if (box[0] > e || box[2] < w || box[1] > n || box[3] < s) continue;
        const outline = packRing(outer, box);
        // A vertex may round outwards. The lookup must use the encoded outline's box.
        const scale = 10 ** outline[0];
        const packedBox = box.map((x) => Math.round(x * scale) / scale) as Box;
        areas.push([code, packedBox, [outline, ...holes.map((hole) => packRing(hole))]]);
      }
    }
    if (!areas.some(([c]) => c === code))
      throw new Error(
        `No outline for ${code} inside TILES_BBOX. Supply the expanded graph's admins.sqlite.`,
      );
  }
  // The smallest countries win where the simplified outlines overlap.
  const size = ([, [w, s, e, n]]: Area) => (e - w) * (n - s);
  return areas.sort((a, b) => size(a) - size(b));
}

/** Reproduce all three files from the settings and the checked-in display polygons.
 * The consistency check can run without Docker or a routing graph. */
export function clientRegion({ countries, bounds, roadLimit }: Region, areas: Area[]) {
  const [w, s, e, n] = bounds;
  const extra = countries.filter((code) => !BUILT_IN.includes(code));
  if (extra.sort().join() !== [...new Set(areas.map(([code]) => code))].sort().join())
    throw new Error("Country outlines do not match regions.sh");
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
  const polygons = areas.map(([code, box, rings]) => {
    const lines = rings.map(([precision, line]) => `${precision} to ${JSON.stringify(line)}`);
    return `    CountryArea("${code}", ${kotlinBox(box)}, listOf(${lines.join(", ")})),\n`;
  });
  const kt = `${header}${credit}
package org.openwebmap.app.core.geo

val REGION_BOUNDS = ${kotlinBox(bounds)}
val COUNTRIES_BOUNDS = ${kotlinBox(view)}
internal const val ROAD_ROUTE_LIMIT_M = ${roadLimit}.0
internal val ADDITIONAL_AREAS = listOf<CountryArea>(${areas.length ? "\n" : ""}${polygons.join("")})
`;
  const ts = `${header}
export const REGION_CODES = ${JSON.stringify(countries)} as const;
export const REGION_BOX = ${JSON.stringify(bounds)} as const;
export const INITIAL_BOX = ${JSON.stringify(view)} as const;
export const ROAD_ROUTE_LIMIT_M = ${roadLimit};
`;
  // The embed, map style and places service only use the small shared settings.
  const areasTs = `${header}${credit}
import type { Country, CountryArea } from "./region.ts";

export const ADDITIONAL_AREAS: CountryArea<Country>[] = ${JSON.stringify(areas)};
`;
  return { ts, areasTs, kt, view };
}

if (import.meta.main) {
  const region = readRegion();
  const file = process.argv[2];
  if (process.argv.length > 3 || file?.startsWith("-"))
    throw new Error(
      "usage: node scripts/data/region-clients.ts [data/valhalla-next/admins.sqlite]",
    );
  const areas = countryAreas(region, file ? outlines(file) : undefined);
  const { ts, areasTs, kt } = clientRegion(region, areas);
  const root = join(import.meta.dirname, "../..");
  for (const [target, input] of [
    ["packages/shared/src/region.ts", ts],
    ["apps/web/src/lib/region-areas.ts", areasTs],
  ] as const) {
    const formatted = execFileSync(
      join(root, "node_modules/.bin/biome"),
      ["format", `--stdin-file-path=${target}`],
      { input, cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    writeFileSync(join(root, target), formatted);
  }
  writeFileSync(
    join(root, "apps/android/app/src/main/java/org/openwebmap/app/core/geo/RegionData.kt"),
    kt,
  );
  console.log(
    `Generated region settings for ${region.countries.join(", ")}. Run pnpm --filter @openwebmap/web export-native-style.`,
  );
}

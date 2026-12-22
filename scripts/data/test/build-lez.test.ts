import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../build-lez.ts");
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-lez-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

const build = (name: string) => {
  const ring = [6.9, 50.9, 7, 50.9, 7, 51, 6.9, 50.9];
  const coordinates = [[0, 2, 4, 6].map((i) => ring.slice(i, i + 2))];
  const properties = { boundary: "low_emission_zone", name, access: "green_sticker_germany" };
  const features = [{ properties, geometry: { type: "Polygon", coordinates } }];
  writeFileSync(join(dir, "osm.json"), JSON.stringify({ features }));
  writeFileSync(join(dir, "ndw.json"), "{}");
  execFileSync(process.execPath, [
    SCRIPT,
    ...["osm.json", "ndw.json", "lez.geojson"].map((f) => join(dir, f)),
  ]);
};

it("writes the zones and a Brotli copy of the same bytes, on every rebuild", () => {
  const out = join(dir, "lez.geojson");
  for (const name of ["Umweltzone Köln", "Umweltzone Bonn"]) {
    build(name);
    const json = readFileSync(out);
    expect(JSON.parse(json.toString()).features[0].properties.name).toBe(name);
    expect(brotliDecompressSync(readFileSync(`${out}.br`)).equals(json)).toBe(true);
    // remote-build.sh drops a copy that is older than its file
    expect(statSync(`${out}.br`).mtimeMs).toBeGreaterThanOrEqual(statSync(out).mtimeMs);
  }
  expect(readdirSync(dir).sort()).toEqual([
    "lez.geojson",
    "lez.geojson.br",
    "ndw.json",
    "osm.json",
  ]);
});

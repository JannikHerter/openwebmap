import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { countryLookup } from "../../../apps/web/src/lib/region.ts";
import type { Position } from "../../../packages/shared/src/index.ts";
import { clientRegion, readRegion } from "../region-clients.ts";

const base = readRegion();
const square = (x: number, y: number, d = 1): Position[] => [
  [x, y],
  [x + d, y],
  [x + d, y + d],
  [x, y + d],
  [x, y],
];

it("writes the same new islands, holes, boxes and driving limit for both apps", () => {
  const region = { ...base, countries: ["de", "fr"], roadLimit: 2500000 };
  const { ts, kt } = clientRegion(region, {
    features: [
      {
        properties: { iso_code: "FR" },
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [square(4, 47), square(4.4, 47.4, 0.2)],
            [square(5.1, 47, 0.5)],
            [square(-52, 4)],
          ],
        },
      },
      {
        properties: { iso_code: "OTHER" },
        geometry: { type: "Polygon", coordinates: [square(4, 47)] },
      },
    ],
  });
  const areas = JSON.parse(/ADDITIONAL_AREAS: .*? = (.*);/.exec(ts)?.[1] ?? "");
  const lookup = countryLookup(areas);
  expect(areas).toHaveLength(2);
  expect(lookup([4.1, 47.5])).toBe("fr");
  expect(lookup([4.5, 47.5])).toBeUndefined();
  expect(lookup([5.4, 47.3])).toBe("fr");
  for (const [code, , lines] of areas) {
    expect(kt).toContain(`CountryArea("${code}",`);
    for (const line of lines) expect(kt).toContain(JSON.stringify(line));
  }
  expect(ts).toContain("ROAD_ROUTE_LIMIT_M = 2500000;");
  expect(kt).toContain("ROAD_ROUTE_LIMIT_M = 2500000.0");
});

it("refuses incomplete or malformed outlines, country lists and limits", () => {
  const region = { ...base, countries: ["de", "fr"] };
  expect(() => clientRegion(region)).toThrow("No outline for fr");
  expect(() =>
    clientRegion(region, {
      features: [
        {
          properties: { iso_code: "FR" },
          geometry: { type: "Polygon", coordinates: [square(5, 47).slice(1)] },
        },
      ],
    }),
  ).toThrow("boundary ring");
  expect(() => clientRegion({ ...base, countries: ["de", "de"] })).toThrow("country list");
  expect(() => clientRegion({ ...base, bounds: [20, 1, -1, 50] })).toThrow("TILES_BBOX");
  expect(() => clientRegion({ ...base, roadLimit: 0 })).toThrow("ROAD_ROUTE_LIMIT_M");
});

it("uses the chosen driving limit in the real Valhalla config and leaves other limits in place", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-limits-"));
  try {
    const scripts = join(dir, "scripts/data");
    const script = join(scripts, "valhalla-limits.sh");
    const json = join(dir, "data/valhalla/valhalla.json");
    mkdirSync(scripts, { recursive: true });
    mkdirSync(join(dir, "data/valhalla"), { recursive: true });
    copyFileSync(join(import.meta.dirname, "../valhalla-limits.sh"), script);
    const config = join(scripts, "regions.sh");
    writeFileSync(config, "ROAD_ROUTE_LIMIT_M=2500000\n");
    const modes = [
      "auto",
      "truck",
      "motorcycle",
      "motor_scooter",
      "bicycle",
      "pedestrian",
      "trace",
      "isochrone",
    ];
    writeFileSync(
      json,
      JSON.stringify({
        service_limits: Object.fromEntries(modes.map((mode) => [mode, {}])),
        meili: { customizable: [] },
        thor: {},
      }),
    );
    execFileSync("bash", [script]);
    const updated = readFileSync(json, "utf8");
    const limits = JSON.parse(updated).service_limits;
    for (const mode of modes.slice(0, 3)) expect(limits[mode].max_distance).toBe(2500000);
    for (const mode of modes.slice(3, 6)) expect(limits[mode].max_distance).toBe(300000);
    expect(limits.trace.max_distance).toBe(200000);
    writeFileSync(config, "ROAD_ROUTE_LIMIT_M=-1\n");
    expect(() => execFileSync("bash", [script], { stdio: "pipe" })).toThrow("must be positive");
    expect(readFileSync(json, "utf8")).toBe(updated);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

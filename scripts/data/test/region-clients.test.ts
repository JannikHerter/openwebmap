import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { REGION } from "../../../apps/places/src/region.ts";
import { countryLookup } from "../../../apps/web/src/lib/region.ts";
import { ADDITIONAL_AREAS } from "../../../apps/web/src/lib/region-areas.ts";
import type { Position } from "../../../packages/shared/src/index.ts";
import {
  INITIAL_BOX,
  REGION_BOX,
  REGION_CODES,
  ROAD_ROUTE_LIMIT_M,
} from "../../../packages/shared/src/region.ts";
import { clientRegion, countryAreas, readRegion } from "../region-clients.ts";

it("keeps places, web and Android settings in step with regions.sh", () => {
  const region = readRegion();
  expect(region).toEqual({
    countries: REGION_CODES,
    bounds: REGION_BOX,
    roadLimit: ROAD_ROUTE_LIMIT_M,
  });
  expect([REGION.west, REGION.south, REGION.east, REGION.north]).toEqual(region.bounds);
  const android = join(
    import.meta.dirname,
    "../../../apps/android/app/src/main/java/org/openwebmap/app/core/geo/RegionData.kt",
  );
  const { kt, view } = clientRegion(region, ADDITIONAL_AREAS);
  expect(INITIAL_BOX).toEqual(view);
  expect(readFileSync(android, "utf8")).toBe(kt);
});

const region = {
  countries: ["de", "nl", "be", "lu", "at", "ch", "li", "fr"],
  bounds: [2.5, 45.8, 17.2, 55.1] as [number, number, number, number],
  roadLimit: 2500000,
};
const square = (x: number, y: number, d = 1): Position[] => [
  [x, y],
  [x + d, y],
  [x + d, y + d],
  [x, y + d],
  [x, y],
];

it("writes the same new islands, holes, boxes and driving limit for both apps", () => {
  const areas = countryAreas(region, {
    features: [
      {
        properties: { iso_code: "FR" },
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [square(4.0004, 47), square(4.4, 47.4, 0.0002)],
            [square(5.1, 47, 0.0002)],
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
  const { ts, kt } = clientRegion(region, areas);
  const lookup = countryLookup(areas);
  expect(areas).toHaveLength(2);
  expect(lookup([4.0001, 47.5])).toBe("fr"); // the encoded outline begins at 4.000
  expect(lookup([4.4001, 47.4001])).toBeUndefined();
  expect(lookup([5.1001, 47.0001])).toBe("fr");
  expect(kt).toContain('CountryArea("fr",');
  for (const [, , lines] of areas) {
    for (const [precision, line] of lines)
      expect(kt).toContain(`${precision} to ${JSON.stringify(line)}`);
  }
  expect(ts).toContain("ROAD_ROUTE_LIMIT_M = 2500000;");
  expect(kt).toContain("ROAD_ROUTE_LIMIT_M = 2500000.0");
});

it("refuses incomplete or malformed outlines, country lists and limits", () => {
  expect(() => countryAreas(region)).toThrow("No outline for fr");
  expect(() =>
    countryAreas(region, {
      features: [
        {
          properties: { iso_code: "FR" },
          geometry: { type: "Polygon", coordinates: [square(5, 47).slice(1)] },
        },
      ],
    }),
  ).toThrow("boundary ring");
  expect(() => countryAreas({ ...region, countries: [...region.countries, "de"] })).toThrow(
    "country list",
  );
  expect(() => countryAreas({ ...region, bounds: [20, 1, -1, 50] })).toThrow("TILES_BBOX");
  expect(() => countryAreas({ ...region, roadLimit: 0 })).toThrow("ROAD_ROUTE_LIMIT_M");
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
    expect(limits.bicycle.max_distance).toBe(1000000);
    for (const mode of ["motor_scooter", "pedestrian"])
      expect(limits[mode].max_distance).toBe(300000);
    // without lower bounds the router takes no longer trips than before it had any (ADR 0023)
    expect(JSON.parse(updated).thor.lower_bounds.required_beyond).toEqual({
      auto: 1500000,
      truck: 1500000,
      motorcycle: 1500000,
      bicycle: 300000,
    });
    expect(limits.trace.max_distance).toBe(200000);
    writeFileSync(config, "ROAD_ROUTE_LIMIT_M=-1\n");
    expect(() => execFileSync("bash", [script], { stdio: "pipe" })).toThrow("must be positive");
    expect(readFileSync(json, "utf8")).toBe(updated);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

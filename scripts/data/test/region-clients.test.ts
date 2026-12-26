import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CLIENT_FILES, clientRegion, readRegion } from "../region-clients.ts";

it("keeps places, web and Android settings in step with regions.sh", () => {
  const { ts, kt } = clientRegion(readRegion());
  // else: node scripts/data/region-clients.ts
  expect(readFileSync(CLIENT_FILES.ts, "utf8")).toBe(ts);
  expect(readFileSync(CLIENT_FILES.kt, "utf8")).toBe(kt);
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
        service_limits: {
          ...Object.fromEntries(modes.map((mode) => [mode, {}])),
          hierarchy_limits: {
            bidirectional_astar: { max_allowed_up_transitions: { "1": 400, "2": 100 } },
          },
        },
        meili: { customizable: [] },
        thor: {
          bidirectional_astar: { hierarchy_limits: { max_up_transitions: { "1": 400, "2": 100 } } },
        },
      }),
    );
    execFileSync("bash", [script]);
    const updated = readFileSync(json, "utf8");
    const limits = JSON.parse(updated).service_limits;
    for (const mode of modes.slice(0, 3)) expect(limits[mode].max_distance).toBe(2500000);
    expect(limits.bicycle.max_distance).toBe(450000);
    for (const mode of ["motor_scooter", "pedestrian"])
      expect(limits[mode].max_distance).toBe(300000);
    // without lower bounds the router takes no longer trips than before it had any (ADR 0023)
    expect(JSON.parse(updated).thor.lower_bounds.required_beyond).toEqual({
      auto: 1500000,
      truck: 1500000,
      motorcycle: 1500000,
      bicycle: 300000,
    });
    // both: Valhalla quietly takes the lower one
    const up = { "1": 400, "2": 400 };
    expect(
      JSON.parse(updated).thor.bidirectional_astar.hierarchy_limits.max_up_transitions,
    ).toEqual(up);
    expect(limits.hierarchy_limits.bidirectional_astar.max_allowed_up_transitions).toEqual(up);
    expect(limits.trace.max_distance).toBe(200000);
    expect(JSON.parse(updated).meili.grid.cache_size).toBe(200);
    writeFileSync(config, "ROAD_ROUTE_LIMIT_M=-1\n");
    expect(() => execFileSync("bash", [script], { stdio: "pipe" })).toThrow("must be positive");
    expect(readFileSync(json, "utf8")).toBe(updated);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// build-offline.sh in a disposable checkout, up to the inputs it checks first.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../build-offline.sh");

it("keeps a graph with speeds from the limits from old apps until it is allowed", () => {
  const root = mkdtempSync(join(tmpdir(), "owm-build-offline-"));
  try {
    mkdirSync(join(root, "data/tiles"), { recursive: true });
    mkdirSync(join(root, "data/valhalla"));
    writeFileSync(join(root, "data/tiles/basemap.pmtiles"), "map");
    writeFileSync(join(root, "data/valhalla/valhalla_tiles.tar"), "graph");
    const run = (mjolnir: object, allowed = "") => {
      writeFileSync(
        join(root, "data/valhalla/valhalla.json"),
        JSON.stringify({ mjolnir }, null, 2),
      );
      return spawnSync("bash", [SCRIPT], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, OFFLINE_ROOT: root, OFFLINE_LIMIT_SPEEDS: allowed },
      }).stderr;
    };
    expect(run({ owm_limit_speeds: true })).toContain("until version 0.10.0");
    // the check that comes next
    expect(run({ owm_limit_speeds: true }, "1")).toContain("no data/geocoder/index");
    expect(run({})).toContain("no data/geocoder/index");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

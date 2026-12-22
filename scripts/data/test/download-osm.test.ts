// Each tiny "extract" contains its replication time. Only curl and Docker are stubs.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const today = "2026-12-15T21:21:14Z";
const yesterday = "2026-12-14T21:21:14Z";
const merged = "data/valhalla/region.osm.pbf";
const stamp = "data/valhalla/region.inputs";
let root: string;
const path = (file: string) => join(root, file);
const read = (file: string) => readFileSync(path(file), "utf8");

function run(target: "osm" | "merge", date = today) {
  return spawnSync("bash", ["scripts/data/download.sh", target], {
    cwd: root,
    env: { PATH: `${path("bin")}:${process.env.PATH}`, DATE: date, FORCE: "0" },
    encoding: "utf8",
    timeout: 30_000,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-osm-"));
  for (const dir of ["scripts/data", "data/osm", "data/valhalla", "bin"]) {
    mkdirSync(path(dir), { recursive: true });
  }
  copyFileSync(join(import.meta.dirname, "../download.sh"), path("scripts/data/download.sh"));
  writeFileSync(
    path("scripts/data/regions.sh"),
    "GEOFABRIK_EXTRACTS=(europe/a europe/b)\nCOUNTRY_RELATIONS=()\n",
  );
  writeFileSync(
    path("bin/curl"),
    `#!/bin/bash
set -eu
while [[ $1 != -o ]]; do shift; done
basename "$2" .part >>downloads
echo "$DATE" >"$2"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    path("bin/docker"),
    `#!/bin/bash
set -eu
case "$*" in
  build*) cat >/dev/null; echo test-image ;;
  *"osmium fileinfo"*) cat data/osm/{a,b}-latest.osm.pbf ;;
  *"osmium merge"*) echo "$*" >${merged}.part ;;
  *"tags-filter"*) echo admins >data/osm/admin-boundaries.osm.pbf.part ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("refreshes only the older cached neighbour, then carries the common date into the merge", () => {
  writeFileSync(path("data/osm/a-latest.osm.pbf"), `${yesterday}\n`);
  const result = run("osm");
  expect(result.status, result.stderr).toBe(0);
  expect(read("downloads")).toBe("b-latest.osm.pbf\na-latest.osm.pbf\n");
  expect(read(merged)).toContain(`--output-header=osmosis_replication_timestamp=${today}`);
  expect(read(stamp)).toBe("a-latest.osm.pbf b-latest.osm.pbf\n");
});

it("detects mixed snapshots even in a cached merge and keeps it intact on failure", () => {
  writeFileSync(path("data/osm/a-latest.osm.pbf"), `${yesterday}\n`);
  writeFileSync(path("data/osm/b-latest.osm.pbf"), `${today}\n`);
  const inputs = "a-latest.osm.pbf b-latest.osm.pbf\n";
  writeFileSync(path(merged), "previous");
  writeFileSync(path(stamp), inputs);
  expect(run("merge").stderr).toContain("mixed OSM snapshots");
  expect(existsSync(path("downloads"))).toBe(false);
  expect(run("osm", yesterday).stderr).toContain("mixed OSM snapshots");
  expect(read("downloads")).toBe("a-latest.osm.pbf\n");
  expect(read(merged)).toBe("previous");
  expect(read(stamp)).toBe(inputs);
});

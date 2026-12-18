// Exercise the real staging, age checks and renames. Only Geofabrik and osmium are stubs.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let root: string;
const path = (file: string) => join(root, "data", file);
const contents = (file: string) => readFileSync(path(file), "utf8");
const first = "a-latest.osm.pbf";
const second = "b-latest.osm.pbf";
const region = "valhalla/region.osm.pbf";
const compact = { OSM_KEEP_EXTRACTS: "0" };
const regions = readFileSync(join(import.meta.dirname, "../regions.sh"), "utf8");

function run(env: Record<string, string> = {}, countries = "a b", target = "osm") {
  // Keep the real mapping from extract paths to cache names, with tiny fake extracts
  // and no separate country boundary downloads.
  const rows = countries
    .split(" ")
    .map((extract, i) => `country test${i} ${i} ${extract}`)
    .join("\n");
  writeFileSync(
    join(root, "scripts/data/regions.sh"),
    regions.replace(
      /^country .*?^unset -f country/ms,
      `${rows}\nunset -f country\nCOUNTRY_RELATIONS=()`,
    ),
  );
  return spawnSync("bash", [join(root, "scripts/data/download.sh"), target], {
    env: { PATH: `${root}/bin:${process.env.PATH}`, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-osm-"));
  mkdirSync(join(root, "scripts/data"), { recursive: true });
  copyFileSync(join(import.meta.dirname, "../download.sh"), join(root, "scripts/data/download.sh"));
  mkdirSync(join(root, "bin"));
  mkdirSync(path("osm"), { recursive: true });
  writeFileSync(
    join(root, "bin/curl"),
    `#!/bin/bash
set -eu
while [[ $1 != -o ]]; do shift; done
name=$(basename "$2" .part)
echo "$name" >>"${path("downloads")}"
echo "\${VERSION:-}$name" >"$2"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, "bin/docker"),
    `#!/bin/bash
set -eu
if [[ $1 == build ]]; then cat >/dev/null; echo test-image; exit; fi
if [[ $* == *"osmium fileinfo"* ]]; then
  for arg in "$@"; do
    case $arg in
      *:/osm:ro) dir=\${arg%:/osm:ro} ;;
      /osm/*)
        input=$(cat "$dir/\${arg#/osm/}")
        case $input in
          old-*) echo 2026-12-14T20:00:00Z ;;
          undated-*) echo unknown ;;
          *) echo 2026-12-15T21:21:14Z ;;
        esac ;;
    esac
  done
  exit
fi
if [[ $* != *"osmium merge"* ]]; then
  cp "${path(region)}" "${path("osm/admin-boundaries.osm.pbf.part")}"
  exit
fi
for arg in "$@"; do
  case $arg in
    *:/osm:ro) dir=\${arg%:/osm:ro} ;;
    /osm/*) cat "$dir/\${arg#/osm/}" >>"${path(`${region}.part`)}" ;;
  esac
done
if [[ \${FAIL_MERGE:-0} == 1 ]]; then exit 1; fi
`,
    { mode: 0o755 },
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("download.sh osm", () => {
  it("takes a shared extract just once, and names like dumps in different folders separately", () => {
    const countries = "europe/georgia europe/georgia north-america/us/georgia";
    expect(run({}, countries).status).toBe(0);
    expect(contents(region)).toBe(
      "georgia-latest.osm.pbf\nnorth-america__us__georgia-latest.osm.pbf\n",
    );
    expect(run({}, countries, "photon").status).toBe(0);
    expect(contents("downloads").split("\n").slice(2)).toEqual([
      "georgia.jsonl.zst",
      "north-america__us__georgia.jsonl.zst",
      "",
    ]);
  });

  it("keeps country extracts by default and reuses the merge", () => {
    expect(run().status).toBe(0);
    expect(contents(`osm/${first}`)).toBe(`${first}\n`);
    expect(contents(`osm/${second}`)).toBe(`${second}\n`);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
    expect(run({}, "a b", "merge").stdout).toContain("up to date");
  });

  it("rebuilds an unstamped legacy merge from the existing country cache", () => {
    expect(run().status).toBe(0);
    rmSync(path("valhalla/region.inputs"));
    writeFileSync(path(region), "old unverified region\n");
    expect(run().status).toBe(0);
    expect(contents("downloads")).toBe(`${first}\n${second}\n`);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
    expect(contents("valhalla/region.inputs")).toBe(`${first} ${second}\n`);
  });

  it("refreshes only an older cached neighbour before merging an expansion", () => {
    writeFileSync(path(`osm/${first}`), `old-${first}\n`);
    const result = run(compact);
    expect(result.status, result.stderr).toBe(0);
    expect(contents("downloads")).toBe(`${second}\n${first}\n`);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
    expect(contents(`osm/${first}`)).toBe(`old-${first}\n`);
    expect(readdirSync(path("osm/.merge"))).toEqual([]);
  });

  it("keeps the previous merge if fresh extracts still have different replication times", () => {
    expect(run({}, "a").status).toBe(0);
    const failed = run({ VERSION: "old-" });
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain("mixed OSM snapshots");
    const offline = run({}, "a b", "merge");
    expect(offline.status).not.toBe(0);
    expect(offline.stderr).toContain("mixed OSM snapshots");
    expect(contents("downloads")).toBe(`${first}\n${second}\n`);
    expect(contents(region)).toBe(`${first}\n`);
    expect(contents("valhalla/region.inputs")).toBe(`${first}\n`);
    expect(run({}).status).toBe(0);
    expect(contents("downloads")).toBe(`${first}\n${second}\n${second}\n`);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
  });

  it("reports a missing replication time on an alternative extract", () => {
    writeFileSync(path(`osm/${first}`), `undated-${first}\n`);
    const result = run(compact);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain(`${first} has no replication time`);
    expect(contents(region)).toBe(`undated-${first}\n${second}\n`);
  });

  it("invalidates both the cache and the merge when a new path has the same basename", () => {
    expect(run({}, "europe/georgia").status).toBe(0);
    expect(run(compact, "north-america/us/georgia").status).toBe(0);
    expect(contents("downloads")).toBe(
      "georgia-latest.osm.pbf\nnorth-america__us__georgia-latest.osm.pbf\n",
    );
    expect(contents(region)).toBe("north-america__us__georgia-latest.osm.pbf\n");
    expect(contents("valhalla/region.inputs")).toBe(contents(region));
  });

  it("can re-merge a single country already hard-linked to the region", () => {
    expect(run({}, "a").status).toBe(0);
    expect(run({ FORCE: "1" }, "a", "merge").status).toBe(0);
    expect(statSync(path(region)).ino).toBe(statSync(path(`osm/${first}`)).ino);
    expect(existsSync(path(`${region}.part`))).toBe(false);
  });

  it("never cleans a linked staging directory", () => {
    writeFileSync(path(`osm/${first}`), "cached\n");
    symlinkSync(path("osm"), path("osm/.merge"));
    expect(run(compact).status).toBe(1);
    expect(contents(`osm/${first}`)).toBe("cached\n");
    expect(existsSync(path("downloads"))).toBe(false);
  });

  it("releases only staged downloads, keeps the same ordered merge and reuses fresh data", () => {
    writeFileSync(path(`osm/${first}`), "cached\n");
    const old = Math.trunc(Date.now() / 1000) - 2 * 86400;
    utimesSync(path(`osm/${first}`), old, old);
    expect(run(compact).status).toBe(0);
    expect(contents(region)).toBe(`cached\n${second}\n`);
    expect(contents("osm/admin-boundaries.osm.pbf")).toBe(contents(region));
    expect(contents("valhalla/region.inputs")).toBe(`${first} ${second}\n`);
    expect(statSync(path("valhalla/region.inputs")).mtimeMs).toBe(old * 1000);
    expect(contents(`osm/${first}`)).toBe("cached\n");
    expect(existsSync(path(`osm/${second}`))).toBe(false);
    expect(readdirSync(path("osm/.merge"))).toEqual([]);
    expect(run(compact).status).toBe(0);
    expect(contents("downloads")).toBe(`${second}\n`);
    expect(run({ ...compact, MAX_AGE_DAYS: "1" }).status).toBe(0);
    expect(contents("downloads")).toBe(`${second}\n${first}\n${second}\n`);
    expect(contents(`osm/${first}`)).toBe("cached\n");
  });

  it("resumes a failed merge without replacing the old region or downloading twice", () => {
    expect(run(compact, "a").status).toBe(0);
    expect(contents(region)).toBe(`${first}\n`);
    expect(run({ ...compact, FAIL_MERGE: "1" }).status).not.toBe(0);
    expect(contents(region)).toBe(`${first}\n`);
    expect(contents("valhalla/region.inputs")).toBe(`${first}\n`);
    expect(readdirSync(path("osm/.merge")).sort()).toEqual([first, second]);
    expect(run(compact).status).toBe(0);
    expect(contents("downloads")).toBe(`${first}\n${first}\n${second}\n`);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
    expect(readdirSync(path("osm/.merge"))).toEqual([]);
  });

  it("honours FORCE after the downloads were released", () => {
    expect(run(compact, "a").status).toBe(0);
    expect(run({ ...compact, FORCE: "1" }, "a").status).toBe(0);
    expect(contents("downloads")).toBe(`${first}\n${first}\n`);
    expect(contents(region)).toBe(`${first}\n`);
    expect(readdirSync(path("osm/.merge"))).toEqual([]);
  });

  it("uses newer staged files even when the previous region is still fresh", () => {
    expect(run(compact).status).toBe(0);
    const old = Date.now() / 1000 - 60;
    utimesSync(path(region), old, old);
    expect(run({ ...compact, FORCE: "1", VERSION: "new-", FAIL_MERGE: "1" }).status).not.toBe(0);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
    expect(run(compact).status).toBe(0);
    expect(contents(region)).toBe(`new-${first}\nnew-${second}\n`);
    expect(contents("downloads")).toBe(`${first}\n${second}\n${first}\n${second}\n`);
  });
});

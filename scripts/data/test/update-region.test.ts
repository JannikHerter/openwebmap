import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-serial-update-"));
  const scripts = join(root, "scripts/data");
  mkdirSync(scripts, { recursive: true });
  copyFileSync(join(import.meta.dirname, "../update-region.sh"), join(scripts, "update-region.sh"));
  for (const step of [
    "download",
    "download-terrain",
    "download-addresses",
    "build-overture",
    "import-geocoder",
    "build-overlays",
    "build-transit-lines",
    "build-venues",
    "build-routing",
    "download-transit",
    "import-transit",
  ]) {
    writeFileSync(
      join(scripts, `${step}.sh`),
      `#!/bin/bash
set -eu
mkdir busy
trap 'rmdir busy' EXIT
echo "${step}\${1:+ $1}" >>ran
[[ "$FAIL" != "${step}" ]]
`,
      { mode: 0o755 },
    );
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(fail = "", steps = "download search routing tiles terrain overlays venues transit") {
  return spawnSync("bash", ["scripts/data/update-region.sh"], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      SWAP: "0",
      OWM_NO_SLEEP: "1",
      UPDATE_SERIAL: "1",
      FAIL: fail,
      STEPS: steps,
    },
    encoding: "utf8",
    timeout: 30_000,
  });
}

it("builds venue outlines without restarting a separate builder's geocoder", () => {
  const script = "scripts/data/build-venues.sh";
  copyFileSync(join(import.meta.dirname, "../build-venues.sh"), join(root, script));
  writeFileSync(
    join(root, "docker"),
    `#!/bin/bash
set -eu
case "$*" in
  build*|*"osmium tags-filter"*) ;;
  *"osmium export"*) seq 1001 >data/venues/venues.geojsonl ;;
  *"ps -q geocoder") echo active ;;
  *"restart geocoder") echo restart >>restarts ;;
  *) exit 1 ;;
esac`,
    { mode: 0o755 },
  );
  const build = (swap: string) =>
    execFileSync("bash", [script], {
      cwd: root,
      env: { PATH: `${root}:${process.env.PATH}`, SWAP: swap },
    });
  writeFileSync(join(root, "restarts"), "");
  build("0");
  expect(readFileSync(join(root, "data/geocoder/venues.geojsonl"), "utf8")).toContain("1001\n");
  expect(readFileSync(join(root, "restarts"), "utf8")).toBe("");
  build("1");
  expect(readFileSync(join(root, "restarts"), "utf8")).toBe("restart\n");
});

it("blocks stale extra places before building search or overlays in serial mode", () => {
  const result = run("build-overture", "overture search overlays");
  expect(result.status).toBe(1);
  expect(readFileSync(join(root, "ran"), "utf8")).toBe("build-overture\n");
});

it("runs all selected build steps in order, including address registers and overlays", () => {
  const result = run();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(readFileSync(join(root, "ran"), "utf8").trim().split("\n")).toEqual([
    "download osm",
    "download photon",
    "download tiles",
    "download-terrain",
    "download-addresses",
    "import-geocoder",
    "download lez",
    "build-overlays",
    "build-transit-lines",
    "build-venues",
    "build-routing",
    "download-transit",
    "import-transit build",
  ]);
});
it("propagates a failed step, and skips the import if a register is missing", () => {
  const result = run("download-addresses");
  expect(result.status).toBe(1);
  expect(result.stdout).toMatch(/search +\d+ min +FAILED/);
  const ran = readFileSync(join(root, "ran"), "utf8");
  expect(ran).not.toContain("import-geocoder");
  expect(ran).toContain("build-routing");
});

it("sends this month's offline region definitions even with an older checkout on the host", () => {
  const scripts = join(root, "scripts/data");
  copyFileSync(
    join(import.meta.dirname, "../monthly-update.sh"),
    join(scripts, "monthly-update.sh"),
  );
  const host = join(root, "serve");
  mkdirSync(join(host, "infra"), { recursive: true });
  mkdirSync(join(host, "data/logs"), { recursive: true });
  mkdirSync(join(host, "data/tiles/offline"), { recursive: true });
  writeFileSync(join(host, "data/logs/build-offline.log"), "previous build\n");
  writeFileSync(join(host, "infra/.env"), "OWM_SITE=maps.example.org\n");
  mkdirSync(join(host, "scripts/data"), { recursive: true });
  const older = join(host, "scripts/data/offline-regions.tsv");
  writeFileSync(older, "old");
  for (const name of [
    "offline-regions.tsv",
    "offline-virtual.py",
    "offline-wiki-texts.py",
    "pack-routing.py",
  ])
    writeFileSync(join(scripts, name), "current");
  writeFileSync(
    join(scripts, "build-offline.sh"),
    `
set -eu
scripts=$(cd "$(dirname "$0")" && pwd)
cd "$OFFLINE_ROOT"
# The worker must keep the launcher lock while it owns the log.
if flock -n data/logs/build-offline.lock true; then exit 1; fi
echo "$WIKI_USER_AGENT"
cat "$scripts"/offline-regions.tsv "$scripts"/*.py > data/built
`,
  );
  // Execute the remote shell locally and wait for its detached worker.
  writeFileSync(join(root, "test-ssh"), '#!/bin/bash\neval "$2"\nwait\n', { mode: 0o755 });
  const launch = () =>
    spawnSync("bash", ["scripts/data/monthly-update.sh", "test-box", "offline"], {
      cwd: root,
      env: { PATH: process.env.PATH, SSH: join(root, "test-ssh"), SERVE_DIR: host },
      encoding: "utf8",
      timeout: 30_000,
    });
  const whileLocked = (file: string) => {
    const lock = openSync(join(host, file), "w");
    try {
      execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
      return launch();
    } finally {
      closeSync(lock);
    }
  };
  // A second launcher would overwrite the worker's log. A swap holding
  // the data lock can still hand off the request to the waiting builder.
  const busy = whileLocked("data/logs/build-offline.lock");
  expect(busy.status).not.toBe(0);
  expect(busy.stderr).toContain("offline update is already running");
  expect(readFileSync(join(host, "data/logs/build-offline.log"), "utf8")).toBe("previous build\n");
  const result = whileLocked("data/tiles/offline/.build.lock");
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(readFileSync(join(host, "data/logs/build-offline.log"), "utf8")).toContain(
    "https://maps.example.org",
  );
  expect(readFileSync(join(host, "data/built"), "utf8")).toBe("current".repeat(4));
  expect(readFileSync(older, "utf8")).toBe("old");
  expect(readdirSync(join(host, "data/jobs"))).toEqual([]);
});

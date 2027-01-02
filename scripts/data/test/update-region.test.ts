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
    "build-worship-names",
    "build-facilities",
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

function run(
  fail = "",
  steps = "download facilities search routing tiles terrain overlays venues transit",
) {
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

it.each([
  ["build-overture", "build-overture\n"],
  ["build-worship-names", "build-overture\nbuild-worship-names\n"],
  ["build-facilities", "build-overture\nbuild-worship-names\nbuild-facilities\n"],
])("stops a serial update before search or overlays use the last result of %s", (step, ran) => {
  const result = run(step, "overture worship facilities search overlays");
  expect(result.status).toBe(1);
  expect(readFileSync(join(root, "ran"), "utf8")).toBe(ran);
});

it("runs all selected build steps in order, including address registers and overlays", () => {
  const result = run();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(readFileSync(join(root, "ran"), "utf8").trim().split("\n")).toEqual([
    "download osm",
    "download photon",
    "download tiles",
    "download-terrain",
    "build-facilities",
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
    "offline-search-files.py",
    "offline-virtual.py",
    "offline-wiki-texts.py",
    "pack-routing.py",
    "regions.sh",
  ])
    writeFileSync(join(scripts, name), "current");
  writeFileSync(
    join(scripts, "build-offline.sh"),
    `
set -eu
# Main's builder finds scripts and data relative to the checkout.
cd "$(dirname "$0")/../.."
[[ -d data/tiles && -f infra/.env ]]
# The worker must keep the launcher lock while it owns the log.
if flock -n data/logs/build-offline.lock true; then exit 1; fi
echo "$WIKI_USER_AGENT allowed=$OFFLINE_LIMIT_SPEEDS from <$OFFLINE_SEARCH>"
cat scripts/data/offline-regions.tsv scripts/data/*.py > data/built
`,
  );
  // Execute the remote shell locally, without our environment like ssh, and wait for its detached worker.
  writeFileSync(
    join(root, "test-ssh"),
    '#!/bin/bash\nunset OFFLINE_LIMIT_SPEEDS OFFLINE_SEARCH\neval "$2"\nwait\n',
    { mode: 0o755 },
  );
  const launch = () =>
    spawnSync("bash", ["scripts/data/monthly-update.sh", "test-box", "offline"], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        SSH: join(root, "test-ssh"),
        SERVE_DIR: host,
        OFFLINE_LIMIT_SPEEDS: "1",
        OFFLINE_SEARCH: "",
      },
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
    "(https://maps.example.org) allowed=1 from <>",
  );
  expect(readFileSync(join(host, "data/built"), "utf8")).toBe("current".repeat(5));
  expect(readFileSync(older, "utf8")).toBe("old");
  expect(readdirSync(join(host, "data/jobs"))).toEqual([]);
});

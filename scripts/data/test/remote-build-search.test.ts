// scripts/data/remote-build.sh with SEARCH_ON=serve: the serve host builds the search index
// itself (search phase) and swap-staged.sh swaps it in. Runs against a stub ssh (the "serve
// host" is a temporary home directory on this machine), a stub docker (the geocoder that runs,
// its image, the import's containers), a stub curl (the Photon dumps, the health check) and a
// stub systemctl (the transit refresh timer).
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { countries, osmInputs, photonInputs } from "./region-config.ts";

const SCRIPTS = resolve(import.meta.dirname, "..");

let root = "";
const serveData = () => join(root, "serve/openwebmap/data");
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
/** Which build an index directory below the serve host's data/geocoder holds. */
const build = (dir: string) => {
  const meta = read(join(serveData(), "geocoder", dir, "meta.json"));
  return meta ? (JSON.parse(meta) as { build: string }).build : undefined;
};
const calls = () => read(join(root, "calls.log"));
const stub = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/bash\n${body}`);
  chmodSync(path, 0o755);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-remote-search-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  // A missing live index reserves 36 GiB for a first import. The fixtures
  // take only a few KiB and should work on a small in-memory temp directory.
  stub(join(bin, "df"), "echo 68719476736");
  mkdirSync(join(root, "build/data"), { recursive: true });
  mkdirSync(join(serveData(), "geocoder/index"), { recursive: true });
  writeFileSync(
    join(serveData(), "geocoder/index/meta.json"),
    '{\n  "docs": 100,\n  "build": "old"\n}\n',
  );
  mkdirSync(join(root, "serve/openwebmap/infra"), { recursive: true });
  const log = join(root, "calls.log");
  // ssh [options] host command…: the command runs in the serve host's home
  stub(
    join(bin, "fake-ssh"),
    `while [[ $# -gt 0 && $1 == -* ]]; do case $1 in -o|-i|-p) shift 2 ;; *) shift ;; esac; done
shift
export HOME="${join(root, "serve")}"
cd "$HOME" && exec bash -c "$*"
`,
  );
  // the geocoder runs (container c0ffee, image sha256:served); the import's containers write
  // what the real ones would, found through their volume mounts
  stub(
    join(bin, "docker"),
    `echo "docker $*" >>"${log}"
ARGS="$*"
mount() { echo "$ARGS" | sed -n "s|.* -v \\([^ ]*\\):$1[ :].*|\\1|p" | head -1; }
case "$1 $2" in
  "compose -f") [[ " $* " == *" ps -q geocoder "* ]] && echo c0ffee; exit 0 ;;
  "inspect --format") echo sha256:served; exit 0 ;;
  "rm -f"*) exit 0 ;;
esac
[[ $1 == run ]] || exit 0
case "$*" in
  # like the real one: the usage text, exit code 2
  *--help*) echo "usage:"; [[ -z $STUB_NO_CONFLATE ]] && echo "  geocoder conflate --index DIR"; exit 2 ;;
  *download-addresses.sh*)
    # STUB_ADDRESSES=missing: a register failed and has no previous conversion (exit 1
    # unless ADDRESSES_ALLOW_MISSING=1 came through)
    a=$(mount /addresses); mkdir -p "$a/jsonl"; echo '{"housenumber":"1"}' >"$a/jsonl/lu.jsonl"
    if [[ $STUB_ADDRESSES == missing && $* != *"-e ADDRESSES_ALLOW_MISSING=1 "* ]]; then
      echo "ERROR: no conversion of: de-be" >&2; exit 1
    fi ;;
  *"geocoder build"*)
    if [[ $STUB_PLACES == 1 ]]; then
      file=$(mount /overture.jsonl)
      echo "search saw $(cat "$file")" >>"${log}"
    fi
    [[ $STUB_BUILD == fail ]] && { echo "build failed" >&2; exit 1; }
    g=$(mount /data); out=$(echo "$*" | sed -n 's/.*--out \\/data\\/\\([a-z]*\\).*/\\1/p')
    mkdir -p "$g/$out"; printf '{\\n  "docs": 100,\\n  "country_codes": ${JSON.stringify(countries)},\\n  "build": "new"\\n}\\n' >"$g/$out/meta.json" ;;
  *" conflate "*) cat >/dev/null ;;
  *) echo '{"features":[{"type":"Feature"}]}' ;;
esac
`,
  );
  stub(
    join(bin, "curl"),
    `echo "curl $*" >>"${log}"
[[ "$*" == */route && $STUB_HEALTH != fail ]] && { echo '{"trip":{}}'; exit 0; }
out=""; while [[ $# -gt 0 ]]; do [[ $1 == -o ]] && { out=$2; shift; }; shift; done
if [[ -n $out ]]; then echo dump >"$out"
elif [[ $STUB_HEALTH == fail ]]; then exit 22
else echo '{"features":[{"type":"Feature"}]}'; fi
`,
  );
  // the transit refresh timer: STUB_TRIGGER=later says it fired after the import started
  stub(
    join(bin, "systemctl"),
    `echo "systemctl $*" >>"${log}"
if [[ " $* " == *" show "* ]]; then
  if [[ $STUB_TRIGGER == later ]]; then date -d '+1 hour'; else date -d '-1 day'; fi
fi
exit 0
`,
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function remoteBuild(
  env: Record<string, string> = {},
  phases: string[] = ["search", "swap"],
  onLine?: (line: string) => void,
): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    const child = execFile(
      "bash",
      [join(SCRIPTS, "remote-build.sh"), "local", "serve-box", ...phases],
      {
        env: {
          PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
          HOME: root,
          SSH: "fake-ssh",
          BUILD_DIR: join(root, "build"),
          STEPS: "search",
          DISK_MARGIN_GB: "0",
          SEARCH_MIN_MEM_GB: "0",
          POLL_S: "1",
          SWAP_ENV: "HEALTH_TIMEOUT=0 SEARCH_URL=http://geocoder.invalid",
          ...env,
        },
        timeout: 60_000,
      },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
    if (onLine && child.stdout) createInterface({ input: child.stdout }).on("line", onLine);
  });
}

describe("remote-build.sh, SEARCH_ON=serve", () => {
  it("only lets one build host write to the receiver's partial directory", async () => {
    const second = join(root, "other");
    const gate = join(root, "upload.lock");
    const next = join(serveData(), "valhalla-next");
    for (const dir of [join(root, "build"), second]) {
      mkdirSync(join(dir, "data/valhalla-next"), { recursive: true });
    }
    stub(
      join(root, "bin/rsync"),
      `set -e
cd "${next}.partial"
if [[ $* == *"${second}"* ]]; then
  echo second >stage
else
  echo first >stage
  flock "${gate}" true
  echo finished >done
fi`,
    );
    const lock = openSync(gate, "w");
    const other = () => remoteBuild({ STEPS: "routing", BUILD_DIR: second }, ["fetch"]);
    execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
    const first = remoteBuild({ STEPS: "routing" }, ["fetch"]);
    try {
      await expect.poll(() => read(`${next}.partial/stage`), { timeout: 15_000 }).toBe("first\n");
      const competing = await other();
      expect(competing.code, competing.out).not.toBe(0);
      expect(competing.out).toContain("another fetch");
      expect(existsSync(next)).toBe(false);
    } finally {
      closeSync(lock);
      const result = await first;
      expect(result.code, result.out).toBe(0);
    }
    expect(read(join(next, "stage"))).toBe("first\n");
    expect(read(join(next, "done"))).toBe("finished\n");
    const retry = await other();
    expect(retry.code, retry.out).toBe(0);
    expect(read(join(next, "stage"))).toBe("second\n");
  }, 45_000);

  it("keeps local imports and incoming search indexes apart and releases a failed upload", async () => {
    const incoming = join(root, "build/data/geocoder/index");
    const partial = join(serveData(), "geocoder/index.next.partial");
    mkdirSync(incoming, { recursive: true });
    writeFileSync(join(incoming, "meta.json"), '{"build":"remote"}');
    const gate = join(root, "upload.lock");
    stub(
      join(root, "bin/rsync"),
      `set -e
cp "${incoming}/meta.json" "${partial}/"
flock "${gate}" true
exit "$STUB_UPLOAD"`,
    );
    const lock = openSync(gate, "w");
    const fetch = (code: number) =>
      remoteBuild({ SEARCH_ON: "build", STUB_UPLOAD: String(code) }, ["fetch"]);
    execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
    const upload = fetch(23);
    try {
      await expect.poll(() => build("index.next.partial"), { timeout: 15_000 }).toBe("remote");
      const competing = await remoteBuild({}, ["search"]);
      expect(competing.code, competing.out).not.toBe(0);
      expect(competing.out).toContain("a search index is already being staged");
    } finally {
      closeSync(lock);
      expect((await upload).code).toBe(23);
    }
    expect(build("index.next")).toBeUndefined();
    expect(build("index")).toBe("old");
    const retry = await fetch(0);
    expect(retry.code, retry.out).toBe(0);
    expect(build("index.next")).toBe("remote");
  }, 45_000);

  it("does not reserve space occupied by other services' stages for a routing upload", async () => {
    // The destination has 1 GiB free. A previous search import and a sparse
    // graph transfer both have large file sizes, but cannot free that space.
    stub(join(root, "bin/df"), "echo 1073741824");
    const graph = join(root, "build/data/valhalla-next");
    const other = join(serveData(), "geocoder/index.next");
    const partial = join(serveData(), "valhalla-next.partial");
    for (const dir of [graph, other, partial]) mkdirSync(dir);
    for (const dir of [graph, other]) execFileSync("truncate", ["-s", "2G", join(dir, "archive")]);
    execFileSync("truncate", ["-s", "1800M", join(partial, "archive")]);
    const result = await remoteBuild({ STEPS: "routing" }, ["fetch"]);
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("not enough disk on the serve host");
    expect(result.out).toContain("0 GB already staged");

    // Same size, but a different upload. rsync needs room for a temporary copy.
    execFileSync("truncate", ["-s", "2G", join(partial, "archive")]);
    execFileSync("touch", ["-d", "2005-01-01", join(partial, "archive")]);
    const changed = await remoteBuild({ STEPS: "routing", DRY_RUN: "1" }, ["fetch"]);
    expect(changed.out).toContain("not enough disk on the serve host");
    // A previous, complete file with the same name, size and time needs no copy.
    execFileSync("touch", ["-r", join(graph, "archive"), join(partial, "archive")]);
    const kept = await remoteBuild({ STEPS: "routing", DRY_RUN: "1" }, ["fetch"]);
    expect(kept.code, kept.out).toBe(0);
    expect(kept.out).toContain("2 GB already staged");
    expect(kept.out).not.toContain("not enough disk");
  });

  it("checks a resumed graph against the requested region before swapping search", async () => {
    expect((await remoteBuild({}, ["search"])).code).toBe(0);
    const next = join(serveData(), "valhalla-next");
    mkdirSync(next);
    const env = {
      STEPS: "search routing",
      SWAP_ENV: "ROUTING_SWAP=true ROUTING_ROLLBACK=false HEALTH_TIMEOUT=0",
    };
    const partial = `${next}.partial`;
    mkdirSync(partial);
    const interrupted = await remoteBuild(env, ["swap"]);
    expect(interrupted.code).not.toBe(0);
    expect(interrupted.out).toContain("the fetch didn't finish");
    expect(build("index")).toBe("old");
    rmSync(partial, { recursive: true });
    const rejected = join(next, "valhalla_tiles.tar.rejected");
    writeFileSync(rejected, "incomplete graph");
    const failed = await remoteBuild(env, ["swap"]);
    expect(failed.code).not.toBe(0);
    expect(failed.out).toContain("the routing build failed its checks");
    expect(build("index")).toBe("old");
    rmSync(rejected);
    writeFileSync(join(next, "valhalla_tiles.tar"), "old graph");
    for (const inputs of ["", osmInputs.slice(0, -1).join(" ")]) {
      writeFileSync(join(next, "region.inputs"), inputs);
      const stale = await remoteBuild(env, ["swap"]);
      expect(stale.code).not.toBe(0);
      expect(stale.out).toContain("staged routing graph was built for different extracts");
      expect(build("index")).toBe("old");
      expect(build("index.next")).toBe("new");
    }
    writeFileSync(join(next, "region.inputs"), `${osmInputs.join(" ")}\n`);
    const incomplete = await remoteBuild(env, ["swap"]);
    expect(incomplete.code).not.toBe(0);
    expect(incomplete.out).toContain("no traffic.tar");
    writeFileSync(join(next, "traffic.tar"), "traffic");
    const admins = new DatabaseSync(join(next, "admins.sqlite"));
    try {
      admins.exec("CREATE TABLE admins (iso_code TEXT, admin_level INTEGER)");
      const add = admins.prepare("INSERT INTO admins VALUES (?, 2)");
      for (const code of countries) if (code !== "li") add.run(code.toUpperCase());
      const missing = await remoteBuild(env, ["swap"]);
      expect(missing.code).not.toBe(0);
      expect(missing.out).toContain("admins.sqlite missing countries: LI");
      expect(build("index")).toBe("old");
      add.run("LI");
    } finally {
      admins.close();
    }
    const result = await remoteBuild(env, ["swap"]);
    expect(result.code, result.out).toBe(0);
    expect(build("index")).toBe("new");
  });

  it.each(["current", "legacy"])(
    "guards the validated graph against a %s upload during a search restart",
    async (uploader) => {
      const next = join(serveData(), "valhalla-next");
      const incoming = join(root, "build/data/valhalla-next");
      const gate = join(root, "restart.lock");
      for (const dir of [next, incoming]) mkdirSync(dir);
      writeFileSync(join(incoming, "region.inputs"), "other region");
      writeFileSync(join(next, "valhalla_tiles.tar"), "graph");
      writeFileSync(join(next, "traffic.tar"), "traffic");
      writeFileSync(join(next, "region.inputs"), osmInputs.join(" "));
      const admins = new DatabaseSync(join(next, "admins.sqlite"));
      try {
        admins.exec("CREATE TABLE admins (iso_code TEXT, admin_level INTEGER)");
        const add = admins.prepare("INSERT INTO admins VALUES (?, 2)");
        for (const code of countries) add.run(code.toUpperCase());
      } finally {
        admins.close();
      }

      const docker = join(root, "bin/docker");
      stub(
        docker,
        `if [[ " $* " == *" restart geocoder "* ]]; then
  echo restarting >>"${root}/events"
  if [[ ${uploader} == current ]]; then
    flock "${gate}" true
  else
    # Older uploads have no lock. Reuse the same directory for rsync.
    mv "${next}" "${next}.partial"
    cp "${incoming}/region.inputs" "${next}.partial/"
    mv "${next}.partial" "${next}"
  fi
fi
${read(docker)}`,
      );
      stub(join(root, "bin/rsync"), `cp "${incoming}/region.inputs" "${next}.partial/"`);
      stub(
        join(root, "bin/activate"),
        `mv -T "${next}" "${serveData()}/valhalla" && echo activated >>"${root}/events"`,
      );
      stub(
        join(root, "bin/flock"),
        `if [[ $1 == -s && $2 == .region-stage.lock ]]; then
  /usr/bin/flock -ns "$2" true || echo blocked >>"${root}/events"
fi
exec /usr/bin/flock "$@"`,
      );
      const lock = openSync(gate, "w");
      const events = () => read(join(root, "events"));
      let upload: ReturnType<typeof remoteBuild> | undefined;
      const update = remoteBuild({
        STEPS: "search routing",
        SWAP_ENV: "ROUTING_SWAP=activate ROUTING_ROLLBACK=false HEALTH_TIMEOUT=0",
      });
      try {
        execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
        if (uploader === "current") {
          await expect.poll(events, { timeout: 30_000 }).toContain("restarting");
          upload = remoteBuild({ STEPS: "routing" }, ["fetch"]);
          await expect.poll(events, { timeout: 30_000 }).toContain("blocked");
          expect(read(join(next, "region.inputs"))).toBe(osmInputs.join(" "));
        }
      } finally {
        closeSync(lock);
      }
      const result = await update;
      if (upload) {
        const fetched = await upload;
        expect(fetched.code, fetched.out).toBe(0);
        expect(result.code, result.out).toBe(0);
        expect(read(join(serveData(), "valhalla/region.inputs"))).toBe(osmInputs.join(" "));
        expect(read(join(next, "region.inputs"))).toBe("other region");
      } else {
        expect(result.code, result.out).not.toBe(0);
        expect(result.out).toContain("staged routing graph changed after validation");
        expect(events()).not.toContain("activated");
      }
    },
  );

  it("keeps the previous data when a resumed job cannot upload the new scripts", async () => {
    stub(join(root, "bin/tar"), "exit 42");
    const result = await remoteBuild({}, ["swap"]);
    expect(result.code).not.toBe(0);
    expect(calls()).not.toContain("geocoder build");
    expect(build("index")).toBe("old");
    expect(existsSync(join(serveData(), "jobs/search.pid"))).toBe(false);
  });

  it.each([
    ["search", "search", "search-scripts"],
    ["terrain", "tiles", "tile-scripts"],
    ["routing", "swap", "swap-scripts"],
  ])("rejects an old script bundle before starting %s", async (steps, phase, bundle) => {
    // A previous job stopped just after send_scripts left its files in place.
    stub(
      join(root, "bin/tar"),
      `/usr/bin/tar "$@" || exit 1
if [[ $1 == -xf ]]; then echo "# different checkout" >> "$4/scripts/data/regions.sh"; fi`,
    );
    const r = await remoteBuild({ STEPS: steps }, [phase]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`${bundle} changed during upload`);
    expect(calls()).not.toContain("docker run");
    expect(build("index")).toBe("old");
  });

  it("can upload just the venue outlines without touching a running or staged index", async () => {
    const file = "geocoder/venues.geojsonl";
    const live = join(serveData(), file);
    const next = join(serveData(), "geocoder/index.next");
    mkdirSync(next);
    writeFileSync(join(next, "meta.json"), '{"build":"staged"}');
    writeFileSync(live, "old outlines\n");
    mkdirSync(join(root, "build/data/geocoder"));
    writeFileSync(join(root, "build/data", file), "new outlines\n");
    stub(
      join(root, "bin/rsync"),
      `set -eu
[[ "$*" == *" --checksum "* ]]
source="\${@: -2:1}"
dest="\${!#}"
[[ "$source" == "${root}/build/data/${file}" && "$dest" == "serve-box:${live}.partial" ]]
if [[ \${STUB_FAIL:-} == 1 ]]; then echo incomplete >"\${dest#*:}"; exit 23; fi
cp "$source" "\${dest#*:}"`,
    );
    const failed = await remoteBuild({ STEPS: "venues", STUB_FAIL: "1" }, ["fetch"]);
    expect(failed.code).not.toBe(0);
    expect(read(live)).toBe("old outlines\n");
    const ok = await remoteBuild({ STEPS: "venues" }, ["fetch"]);
    expect(ok.code, ok.out).toBe(0);
    expect(read(live)).toBe("new outlines\n");
    expect(existsSync(`${live}.partial`)).toBe(false);
    expect(build("index")).toBe("old");
    expect(build("index.next")).toBe("staged");
  });

  function placesFixture() {
    const scripts = join(root, "build/scripts/data");
    const directory = join(serveData(), "overture/search");
    mkdirSync(scripts, { recursive: true });
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "places.jsonl"), "old\n");
    stub(
      join(scripts, "update-region.sh"),
      `set -eu
mkdir -p data/overture/search
echo new >data/overture/search/places.jsonl
echo "built $STEPS" >>"${root}/calls.log"`,
    );
    stub(
      join(root, "bin/rsync"),
      `set -eu
[[ "$*" == *"overture/search/"* ]]
echo "uploaded places" >>"${root}/calls.log"
if [[ \${STUB_UPLOAD:-ok} == ok ]]; then
  cp "${root}/build/data/overture/search/places.jsonl" "${directory}/"
fi`,
    );
    return { STEPS: "overture search", UPDATE_SERIAL: "1", STUB_PLACES: "1" };
  }

  it("uses the same extra places in search as on the map in the first serial update", async () => {
    const env = placesFixture();
    const result = await remoteBuild(env, []);
    expect(result.code, result.out).toBe(0);
    expect(calls()).toContain("search saw new");
    expect(calls().match(/uploaded places/g)).toHaveLength(1);
    expect(build("index")).toBe("new");
    const again = await remoteBuild(env, ["places", "swap"]);
    expect(again.code, again.out).toBe(0);
    expect(calls().match(/search saw new/g)).toHaveLength(1);
  });

  it.each(["replaced", "unhealthy", "wrong tiles"])(
    "keeps the previous map and index when an expansion cannot swap (%s)",
    async (problem) => {
      const tiles = join(serveData(), "tiles");
      const staged = join(tiles, ".next");
      const base = "basemap.pmtiles";
      mkdirSync(staged, { recursive: true });
      mkdirSync(join(tiles, "offline"));
      writeFileSync(join(tiles, base), "old map");
      writeFileSync(join(staged, base), "new map");
      writeFileSync(join(staged, ".done"), base + "\n");
      const lock = openSync(join(tiles, "offline/.build.lock"), "w");
      let job: ReturnType<typeof remoteBuild> | undefined;
      try {
        execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
        const env = {
          ...placesFixture(),
          STEPS: "overture search tiles",
          STUB_HEALTH: problem === "unhealthy" ? "fail" : "ok",
        };
        job = remoteBuild(env, ["build", "places", "search", "swap"]);
        const jobs = join(serveData(), "jobs");
        await expect
          .poll(() => read(join(jobs, "swap.log")), { timeout: 30_000 })
          .toContain("waiting for the running offline build");
        const request = /STAGED_TILES_REQUEST=([\w-]+)/.exec(read(join(jobs, "swap.sh")))?.[1];
        expect(request).toBeTruthy();
        writeFileSync(
          join(staged, ".request"),
          problem === "wrong tiles" ? "other" : (request ?? ""),
        );
        if (problem === "replaced") writeFileSync(join(jobs, "search.staged"), "1 superseded\n");
      } finally {
        closeSync(lock);
        await job;
      }
      const result = await job;
      expect(result?.code).toBe(1);
      expect(result?.out).toContain(
        problem === "unhealthy" ? "rolling back data/geocoder/index" : "another request",
      );
      expect(build("index")).toBe("old");
      expect(read(join(tiles, base))).toBe("old map");
      expect(read(join(staged, base))).toBe("new map");
    },
  );

  it("stops a serial update before import if an upload left last month's places in place", async () => {
    const result = await remoteBuild({ ...placesFixture(), STUB_UPLOAD: "skip" }, []);
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("Overture search input");
    expect(calls()).not.toContain("geocoder build");
    expect(build("index")).toBe("old");
  });

  it("only sends places before the import and leaves heavy transfers until after search", async () => {
    const result = await remoteBuild(
      {
        STEPS: "download tiles terrain overture search routing overlays",
        UPDATE_SERIAL: "1",
        DRY_RUN: "1",
      },
      [],
    );
    expect(result.code, result.out).toBe(0);
    const [before = "", after = ""] = result.out.split("detached job search on serve");
    expect(before).toMatch(
      /detached job build on build.*detached job fetch on build.*from overture\/search/s,
    );
    expect(before).not.toContain("pull_dir valhalla-next");
    expect(before).not.toContain("from tiles)");
    expect(after).toMatch(/detached job tiles on serve.*from tiles\).*pull_dir valhalla-next/s);
    expect(after).not.toContain("from overture/search");
  });

  it("rejects a resumed import for another places file", async () => {
    const env = placesFixture();
    const prepared = await remoteBuild(env, ["build", "places", "search"]);
    expect(prepared.code, prepared.out).toBe(0);
    expect(build("index.next")).toBe("new");
    writeFileSync(join(root, "build/data/overture/search/places.jsonl"), "updated\n");
    const retry = await remoteBuild({ ...env, STUB_BUILD: "fail" }, ["places", "swap"]);
    expect(retry.code).not.toBe(0);
    expect(retry.out).toContain("Stopping before the swap");
    expect(build("index")).toBe("old");
  });

  it("serial updates finish search before starting the tile and routing builds", async () => {
    const env = { UPDATE_SERIAL: "1", STEPS: "search terrain routing" };
    const plan = await remoteBuild({ ...env, DRY_RUN: "1" }, []);
    expect(plan.code, plan.out).toBe(0);
    expect(plan.out).toMatch(/detached job search.*detached job tiles.*UPDATE_SERIAL=1 STEPS=/s);
    const failed = await remoteBuild({ ...env, STUB_BUILD: "fail" }, []);
    expect(failed.code).not.toBe(0);
    expect(failed.out).toContain("build failed");
    expect(failed.out).not.toContain("tiles: serve-box downloads");
    expect(failed.out).not.toContain("build on local");
    expect(build("index")).toBe("old");
  });

  it("builds the index on the serve host with its geocoder's image and swaps it in", async () => {
    const r = await remoteBuild({});
    expect(r.code, r.out).toBe(0);
    expect([build("index"), build("index.next"), build("index.old")]).toEqual([
      "new",
      undefined,
      undefined,
    ]);
    const c = calls();
    // the Photon dumps and the registers there, the index with the served binary
    expect(c).toContain("photon-dump-germany-1.0-latest.jsonl.zst");
    expect(c).toMatch(
      /docker run --rm --cpu-shares 128 .* node:24-bookworm ionice -c 3 bash \/owm\/scripts\/data\/download-addresses.sh/,
    );
    expect(c).toMatch(
      /--memory 3g .* node:24-bookworm ionice -c 3 bash \/owm\/scripts\/data\/download-addresses.sh/,
    );
    expect(c).toMatch(
      /--memory 6g --cpu-shares 128 .* ionice sha256:served -c 3 geocoder conflate --index \/data\/index/,
    );
    expect(c).toMatch(
      /docker run --rm --name \S+ --memory 6g --cpu-shares 128 .* sha256:served -c .*ionice -c 3 geocoder build/s,
    );
    // the swap restarts the geocoder (keeps its image and limits), never recreates it
    expect(c).toContain("restart geocoder");
    expect(c).not.toMatch(/compose .* up /);
    // no refresh came meanwhile: none started
    expect(c).not.toContain("systemctl --user start");
  });

  it("starts a transit refresh that the lock made skip its run", async () => {
    const r = await remoteBuild({ STUB_TRIGGER: "later" }, ["search"]);
    expect(r.code, r.out).toBe(0);
    expect(calls()).toContain("systemctl --user start --no-block owm-transit-refresh.service");
    expect(build("index.next")).toBe("new");
  });

  it("waits for a transit data job before the import", async () => {
    mkdirSync(join(serveData(), "transit"), { recursive: true });
    const lock = openSync(join(serveData(), "transit/.lock"), "w");
    let search: ReturnType<typeof remoteBuild> | undefined;
    try {
      // flock locks the shared file description, so we keep the lock until we close it.
      execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
      search = remoteBuild({}, ["search"]);
      await expect
        .poll(() => read(join(serveData(), "jobs/search.log")), { timeout: 20_000 })
        .toContain("waiting for a transit data job");
      expect(calls()).not.toContain("download-addresses.sh");
    } finally {
      closeSync(lock);
      // Even on assertion failure, let the job finish before afterEach removes its files.
      await search;
    }
    const r = await search;
    expect(r.code, r.out).toBe(0);
    expect(build("index.next")).toBe("new");
  });

  it("keeps serving the same search index during an offline build", async () => {
    const dir = join(serveData(), "tiles/offline");
    mkdirSync(dir, { recursive: true });
    const lock = openSync(join(dir, ".build.lock"), "w");
    let update: ReturnType<typeof remoteBuild> | undefined;
    try {
      execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
      update = remoteBuild();
      await expect
        .poll(() => read(join(serveData(), "jobs/swap.log")), { timeout: 30_000 })
        .toContain("waiting for the running offline build");
      expect(build("index")).toBe("old");
      expect(build("index.next")).toBe("new");
      // Another operator asks to swap a new graph while the first job
      // is still blocked. Its eventual success would say nothing about routing.
      const other = await remoteBuild({ STEPS: "routing" }, ["swap"]);
      expect(other.code, other.out).not.toBe(0);
      expect(other.out).toContain("a different swap job is still running");
      expect(read(join(serveData(), "jobs/swap.sh"))).not.toContain("STAGED_ROUTING_INPUTS=");
    } finally {
      closeSync(lock);
    }
    const result = await update;
    expect(result.code, result.out).toBe(0);
    expect(build("index")).toBe("new");
  });

  it("refuses to build when the served geocoder can't add the registers", async () => {
    const r = await remoteBuild({ STUB_NO_CONFLATE: "1" }, ["search"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("can't add the address registers");
    expect(calls()).not.toContain("download-addresses.sh");
    expect(calls()).not.toContain("geocoder build");
    expect(existsSync(join(serveData(), "geocoder/index.next"))).toBe(false);
  });

  it("builds no index when a register has no conversion, and keeps the live one", async () => {
    const r = await remoteBuild({ STUB_ADDRESSES: "missing", STUB_TRIGGER: "later" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("ERROR: no conversion of: de-be");
    expect(r.out).toContain("address registers failed (see above): no index built");
    expect(calls()).not.toContain("geocoder build");
    expect(existsSync(join(serveData(), "geocoder/index.next"))).toBe(false);
    expect(build("index")).toBe("old");
    // the job still ends as always: the transit refresh it made skip is started
    expect(calls()).toContain("systemctl --user start --no-block owm-transit-refresh.service");
  });

  it("builds without that register with ADDRESSES_ALLOW_MISSING=1", async () => {
    const r = await remoteBuild({ STUB_ADDRESSES: "missing", ADDRESSES_ALLOW_MISSING: "1" }, [
      "search",
    ]);
    expect(r.code, r.out).toBe(0);
    expect(calls()).toMatch(/-e ADDRESSES_ALLOW_MISSING=1 node:24-bookworm/);
    expect(build("index.next")).toBe("new");
  });

  it("builds OSM's house numbers only with SEARCH_OSM_ONLY=1", async () => {
    const r = await remoteBuild({ STUB_NO_CONFLATE: "1", SEARCH_OSM_ONLY: "1" }, ["search"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("OSM house numbers only");
    expect(calls()).not.toContain("download-addresses.sh");
    expect(build("index.next")).toBe("new");
  });

  it("refuses to start without room for the import", async () => {
    const r = await remoteBuild({ DISK_MARGIN_GB: "1000000" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not enough disk on the serve host");
    expect(calls()).not.toContain("geocoder build");
    expect(build("index")).toBe("old");
  });

  it("asks for less disk when the live index is of format 3", async () => {
    // a sparse 10 GiB live index: a format 2 build needs 5x it + 6 GB, a format 3 one 2x
    const index = join(serveData(), "geocoder/index");
    execFileSync("truncate", ["-s", "10G", join(index, "info.bin")]);
    const needs = async (version: number) => {
      writeFileSync(
        join(index, "meta.json"),
        `{\n  "version": ${version},\n  "docs": 100,\n  "build": "old"\n}\n`,
      );
      // with a margin no disk has, the phase stops right after the check
      const r = await remoteBuild({ DISK_MARGIN_GB: "100000" }, ["search"]);
      expect(r.out).toContain("not enough disk on the serve host");
      return /the import needs (\d+) GB/.exec(r.out)?.[1];
    };
    expect(await needs(2)).toBe("100056");
    expect(await needs(3)).toBe("100026");
  });

  it("checks the disk again from the dumps, for an import of more countries than the live index holds", async () => {
    // a sparse 400 GiB dump, fresh, so the download keeps it: format 2 asks 9x, format 3 2.5x
    const photon = join(serveData(), "photon");
    mkdirSync(photon, { recursive: true });
    execFileSync("truncate", ["-s", "400G", join(photon, "germany.jsonl.zst")]);
    const needs = async (version: number) => {
      writeFileSync(
        join(serveData(), "geocoder/index/meta.json"),
        `{\n  "version": ${version},\n  "docs": 100,\n  "build": "old"\n}\n`,
      );
      const r = await remoteBuild({}, ["search"]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("not enough disk on the serve host for these dumps");
      expect(calls()).not.toContain("geocoder build");
      return /by the dumps \((\d+) GB\) the import needs (\d+) GB/.exec(r.out)?.slice(1);
    };
    expect(await needs(2)).toEqual(["400", "3600"]);
    expect(await needs(3)).toEqual(["400", "1000"]);
    expect(build("index")).toBe("old");
  });

  it("reuses private dumps after a failure and releases only those inputs on success", async () => {
    const dir = join(serveData(), "photon");
    const stage = join(dir, ".import");
    mkdirSync(stage, { recursive: true });
    const cached = "germany.jsonl.zst";
    writeFileSync(join(dir, cached), "cached");
    writeFileSync(join(stage, `${cached}.part`), "interrupted");
    // An unused dump takes disk space but is never part of the import.
    execFileSync("truncate", ["-s", "400G", join(stage, "unused.jsonl.zst")]);
    const env = { SEARCH_KEEP_DUMPS: "0" };
    const failed = await remoteBuild({ ...env, STUB_BUILD: "fail" }, ["search"]);
    expect(failed.code).not.toBe(0);
    expect(failed.out).toContain("build failed");
    expect(build("index")).toBe("old");
    expect(statSync(join(stage, cached)).ino).toBe(statSync(join(dir, cached)).ino);
    for (const file of photonInputs) expect(existsSync(join(stage, file))).toBe(true);
    writeFileSync(join(root, "calls.log"), "");
    const done = await remoteBuild(env);
    expect(done.code, done.out).toBe(0);
    expect(calls()).toContain(`${stage}:/dumps:ro`);
    expect(calls()).not.toContain("photon-dump-");
    expect(build("index")).toBe("new");
    for (const file of photonInputs) expect(existsSync(join(stage, file))).toBe(false);
    expect(readFileSync(join(dir, cached), "utf8")).toBe("cached");
    expect(existsSync(join(stage, `${cached}.part`))).toBe(false);
    expect(existsSync(join(stage, "unused.jsonl.zst"))).toBe(true);
  });

  it("never releases existing cached dumps through a link", async () => {
    const dir = join(serveData(), "photon");
    mkdirSync(dir);
    writeFileSync(join(dir, "germany.jsonl.zst"), "cached");
    symlinkSync(dir, join(dir, ".import"));
    const failed = await remoteBuild({ SEARCH_KEEP_DUMPS: "0" }, ["search"]);
    expect(failed.code).not.toBe(0);
    expect(failed.out).toContain("refusing to clean up a link");
    expect(readFileSync(join(dir, "germany.jsonl.zst"), "utf8")).toBe("cached");
    expect(build("index")).toBe("old");
  });

  it("builds on a box whose index folder is still empty (no meta.json to read a format from)", async () => {
    rmSync(join(serveData(), "geocoder/index/meta.json"));
    const r = await remoteBuild({}, ["search"]);
    expect(r.code, r.out).toBe(0);
    expect(build("index.next")).toBe("new");
  });

  it("builds on a box that has no index folder yet (its first import)", async () => {
    rmSync(join(serveData(), "geocoder/index"), { recursive: true });
    const r = await remoteBuild({}, ["search"]);
    // it gets to the disk check with the assumed 6 GB (5 × 6 + 6 + the margin of 0 here);
    // whether the test's disk has that much free is not the point
    expect(r.out).toContain("the import needs 36 GB");
  });

  it("keeps the live index when the import fails, and says so", async () => {
    // as in a full run: the import runs alongside the build, the swap waits for it
    const r = await remoteBuild({ STUB_BUILD: "fail" }, ["search", "build", "swap"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("the live index stays");
    expect([build("index"), build("index.next")]).toEqual(["old", undefined]);
    expect(calls()).not.toContain("restart geocoder");
    // the swap doesn't start the failed import again
    expect(calls().match(/geocoder build/g)).toHaveLength(1);
  });

  it("a swap run again doesn't import again when the last import is live", async () => {
    expect((await remoteBuild({})).code).toBe(0);
    writeFileSync(join(root, "calls.log"), "");
    const r = await remoteBuild({}, ["swap"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("live on serve-box already");
    expect(calls()).not.toContain("geocoder build");
  });

  it("rebuilds a recent stage from before a change in region or address settings", async () => {
    expect((await remoteBuild({ SEARCH_OSM_ONLY: "1" }, ["search"])).code).toBe(0);
    expect(build("index.next")).toBe("new");
    writeFileSync(join(root, "calls.log"), "");
    const r = await remoteBuild({}, ["swap"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("previous import used different countries or address settings");
    expect(calls()).toContain("geocoder build");
    expect(calls()).toContain("download-addresses.sh");
    expect(build("index")).toBe("new");
  });

  it("rebuilds a staged index when the requested image changes", async () => {
    expect((await remoteBuild({ SEARCH_IMAGE: "geocoder:old" }, ["search"])).code).toBe(0);
    writeFileSync(join(root, "calls.log"), "");
    const r = await remoteBuild({ SEARCH_IMAGE: "geocoder:new" }, ["swap"]);
    expect(r.code, r.out).toBe(0);
    expect(calls()).toContain("geocoder:new");
    expect(calls()).toContain("geocoder build");
  });

  it("does not mistake an upload into the same directory for the earlier serve import", async () => {
    const staged = await remoteBuild({}, ["search"]);
    expect(staged.code, staged.out).toBe(0);
    expect(build("index.next")).toBe("new");
    const wrongMode = await remoteBuild({ SEARCH_ON: "build" }, ["swap"]);
    expect(wrongMode.code).not.toBe(0);
    expect(wrongMode.out).toContain("built on the serving host");
    expect(build("index")).toBe("old");
    expect(build("index.next")).toBe("new");
    const incoming = join(root, "build/data/geocoder/index");
    mkdirSync(incoming, { recursive: true });
    writeFileSync(
      join(incoming, "meta.json"),
      JSON.stringify({ docs: 101, country_codes: countries, build: "other" }),
    );
    const partial = join(serveData(), "geocoder/index.next.partial");
    stub(join(root, "bin/rsync"), `cp "${incoming}/meta.json" "${partial}/"`);
    const fetch = await remoteBuild({ SEARCH_ON: "build" }, ["fetch"]);
    expect(fetch.code, fetch.out).toBe(0);
    expect(build("index.next")).toBe("other");
    expect(existsSync(join(serveData(), "jobs/search.staged"))).toBe(false);
    writeFileSync(join(root, "calls.log"), "");
    const swap = await remoteBuild({}, ["swap"]);
    expect(swap.code, swap.out).toBe(0);
    expect(build("index")).toBe("new");
    expect(calls()).toContain("geocoder build");
    const uploaded = await remoteBuild({ SEARCH_ON: "build" }, ["fetch", "swap"]);
    expect(uploaded.code, uploaded.out).toBe(0);
    expect(build("index")).toBe("other");
  }, 30_000);

  it("changes nothing in a dry run", async () => {
    const r = await remoteBuild({ DRY_RUN: "1" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("detached job search on serve");
    expect(calls()).not.toContain("geocoder build");
    expect(existsSync(join(serveData(), "jobs/search-scripts"))).toBe(false);
    expect(build("index")).toBe("old");
  });

  it("SEARCH_ON=build: imported on the build host and fetched, as before", async () => {
    const r = await remoteBuild({ SEARCH_ON: "build", DRY_RUN: "1" }, ["search", "build", "fetch"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("search: not on the serve host");
    expect(r.out).toContain("STEPS: search");
    expect(r.out).toContain("geocoder/index.next");
  });

  it("checks a fetched index against the serving host before swapping it in", async () => {
    const next = join(serveData(), "geocoder/index.next");
    mkdirSync(next);
    const swap = (codes: string[], docs: number) => {
      writeFileSync(
        join(next, "meta.json"),
        JSON.stringify({ docs, country_codes: codes, build: "uploaded" }),
      );
      return remoteBuild({ SEARCH_ON: "build" }, ["swap"]);
    };
    const stale = await swap(
      countries.filter((code) => code !== "li"),
      110,
    );
    expect(stale.code).not.toBe(0);
    expect(stale.out).toContain("no documents for li");
    expect(build("index")).toBe("old");
    const small = await swap(countries, 89);
    expect(small.code).not.toBe(0);
    expect(small.out).toContain("89 documents, the live one 100");
    expect(build("index")).toBe("old");
    const ok = await swap(countries, 101);
    expect(ok.code, ok.out).toBe(0);
    expect(build("index")).toBe("uploaded");
  });

  it("doesn't take a rolled-back index for a live one when the swap runs again", async () => {
    const r = await remoteBuild({ STUB_HEALTH: "fail" });
    expect(r.code).not.toBe(0);
    expect([build("index"), build("index.failed")]).toEqual(["old", "new"]);
    // (the stub's check fails for the previous index too: say its restart passed)
    rmSync(join(serveData(), "geocoder/index.restore"));
    writeFileSync(join(root, "calls.log"), "");
    const again = await remoteBuild({}, ["swap"]);
    expect(again.code).not.toBe(0);
    expect(again.out).toContain("failed its check after the swap");
    expect(calls()).not.toContain("geocoder build");
    expect(build("index")).toBe("old");
  });

  it("finishes a swap that was cut off after its renames", async () => {
    expect((await remoteBuild({}, ["search"])).code).toBe(0);
    // swap-staged.sh stopped after index → index.old and index.next → index (a reboot)
    const g = join(serveData(), "geocoder");
    execFileSync("mv", ["-T", join(g, "index"), join(g, "index.old")]);
    writeFileSync(join(g, "index.swapping"), ".next\n");
    execFileSync("mv", ["-T", join(g, "index.next"), join(g, "index")]);
    writeFileSync(join(root, "calls.log"), "");
    const r = await remoteBuild({}, ["swap"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("live on serve-box already");
    expect([build("index"), build("index.old"), existsSync(join(g, "index.swapping"))]).toEqual([
      "new",
      undefined,
      false,
    ]);
    expect(calls()).not.toContain("geocoder build");
  });

  it.each([false, true])(
    "checks a new serve-host import against the restored index (allow shrink = %s)",
    async (allow) => {
      const g = join(serveData(), "geocoder");
      writeFileSync(join(g, "index/meta.json"), JSON.stringify({ docs: 1000, build: "old" }));
      execFileSync("mv", ["-T", join(g, "index"), join(g, "index.old")]);
      // The import's own check cannot see the previous 1,000 documents.
      const env = { SEARCH_BUILD_ENV: allow ? "GEOCODER_ALLOW_SHRINK=1" : "" };
      const imported = await remoteBuild(env, ["search"]);
      expect(imported.code, imported.out).toBe(0);
      expect(build("index.next")).toBe("new");
      const r = await remoteBuild(env, ["swap"]);
      if (allow) {
        expect(r.code, r.out).toBe(0);
        expect(build("index")).toBe("new");
      } else {
        expect(r.code).not.toBe(0);
        expect(r.out).toContain("100 documents, the live one 1000");
        expect(build("index")).toBe("old");
        expect(build("index.next")).toBe("new");
        expect(calls()).not.toContain("restart geocoder");
      }
    },
  );

  it("repairs an interrupted swap without promoting the wrong region or skipping registers", async () => {
    expect((await remoteBuild({ ADDRESSES_ALLOW_MISSING: "1" }, ["search"])).code).toBe(0);
    const g = join(serveData(), "geocoder");
    execFileSync("mv", ["-T", join(g, "index"), join(g, "index.old")]);
    writeFileSync(join(g, "index.swapping"), ".next\n");
    execFileSync("mv", ["-T", join(g, "index.next"), join(g, "index")]);
    const result = await remoteBuild({}, ["swap"]);
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("staged search index is for another request");
    expect(build("index")).toBe("old");
    expect(build("index.next")).toBe("new");
    expect(existsSync(join(g, "index.restore"))).toBe(false);
  });

  it("follows a running import without replacing its scripts", async () => {
    const jobs = join(serveData(), "jobs");
    // Keep an actual generated job script so a reconnect can check the command.
    const first = await remoteBuild({}, ["search"]);
    expect(first.code, first.out).toBe(0);
    rmSync(join(jobs, "search.exit"));
    writeFileSync(join(jobs, "search-scripts/in-use"), "");
    // Keep a live PID through both checks. Finish only once the follower reads our log.
    writeFileSync(join(jobs, "search.pid"), String(process.pid));
    writeFileSync(join(jobs, "search.log"), "import in progress\n");
    const other = await remoteBuild({ SEARCH_OSM_ONLY: "1" }, ["search"]);
    expect(other.code, other.out).not.toBe(0);
    expect(other.out).toContain("a different search job is still running");
    const r = await remoteBuild({}, ["search"], (line) => {
      if (line === "import in progress") writeFileSync(join(jobs, "search.exit"), "0\n");
    });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("still running there");
    expect(r.out).toContain("import in progress");
    expect(existsSync(join(jobs, "search-scripts/in-use"))).toBe(true);
  });

  it("repairs a rollback that was cut off before the previous index was back", async () => {
    expect((await remoteBuild({ STUB_HEALTH: "fail" })).code).not.toBe(0);
    // the rollback stopped after the new index went to index.failed (a reboot)
    const g = join(serveData(), "geocoder");
    execFileSync("mv", ["-T", join(g, "index"), join(g, "index.old")]);
    rmSync(join(g, "index.restore"));
    const r = await remoteBuild({}, ["swap"]);
    expect(r.out).toContain("swap-staged.sh repairs it");
    expect([build("index"), build("index.old"), build("index.failed")]).toEqual([
      "old",
      undefined,
      "new",
    ]);
  });
});

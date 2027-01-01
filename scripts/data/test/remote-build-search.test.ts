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
  linkSync,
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NODE_BUNDLES_ONCE, remoteBuildScript } from "./bundle-once.ts";

const SCRIPTS = resolve(import.meta.dirname, "..");
const remoteScript = remoteBuildScript("search");

function inputNames(list: string, suffix: string) {
  return execFileSync(
    "bash",
    [
      "-ec",
      `source "$1"; printf '%s\\n' "\${${list}[@]##*/}"`,
      "bash",
      join(SCRIPTS, "regions.sh"),
    ],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .map((name) => name + suffix);
}
const osmInputs = inputNames("GEOFABRIK_EXTRACTS", "-latest.osm.pbf");
const photonInputs = inputNames("PHOTON_COUNTRIES", ".jsonl.zst");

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
  // Keep the stub imports from starving next to other worktrees' builds.
  stub(join(bin, "nice"), '[[ $1 == -n && $2 == 19 ]] || exit 1; shift 2; exec "$@"');
  stub(join(bin, "node"), NODE_BUNDLES_ONCE);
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
  // df -B1 --output=avail: 64 GiB fits a first import (36 GiB), but not the oversized
  // dumps or disk margins below. Keep du real so the sparse files drive both estimates.
  stub(join(bin, "df"), 'printf "Avail\\n%s\\n" "$((64 * 1024 ** 3))"\n');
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
  *--help*) [[ -z $STUB_NO_FACILITIES ]] && echo "usage: --facilities"; [[ -z $STUB_NO_CONFLATE ]] && echo "  geocoder conflate --index DIR"; exit 2 ;;
  *download-addresses.sh*)
    # STUB_ADDRESSES=missing: a register failed and has no previous conversion (exit 1
    # unless ADDRESSES_ALLOW_MISSING=1 came through)
    a=$(mount /addresses); mkdir -p "$a/jsonl"; echo '{"housenumber":"1"}' >"$a/jsonl/lu.jsonl"
    if [[ $STUB_ADDRESSES == missing && $* != *"-e ADDRESSES_ALLOW_MISSING=1 "* ]]; then
      echo "ERROR: no conversion of: de-be" >&2; exit 1
    fi ;;
  *"geocoder build"*)
    if [[ $STUB_PLACES == 1 ]]; then
      echo "search saw $(cat "$(mount /overture.jsonl)" "$(mount /names.jsonl)" "$(mount /facilities.jsonl)" | xargs)" >>"${log}"
    fi
    [[ $STUB_BUILD == fail ]] && { echo "build failed" >&2; exit 1; }
    g=$(mount /data); out=$(echo "$*" | sed -n 's/.*--out \\/data\\/\\([a-z]*\\).*/\\1/p')
    # A served image from before the per-country counts still lists the indexed codes.
    source "$OWM_DATA/jobs/search-scripts/scripts/data/regions.sh"
    printf -v codes '"%s",' "\${OVERTURE_COUNTRIES[@],,}"
    mkdir -p "$g/$out"; printf '{"docs": 100, "country_codes": [%s], "build": "new"}\\n' "\${codes%,}" >"$g/$out/meta.json" ;;
  *" conflate "*) ;;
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
else
  # A valid large response must not trigger SIGPIPE and a rollback.
  echo '{"features":[{"type":"Feature"}]}'
  head -c 262144 /dev/zero | tr '\\000' ' '
fi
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

// Building places, uploading them, importing search and swapping in one command
// can take over a minute on a busy host. Let the command time out before Vitest.
const fullUpdateTimeout = 90_000;

function remoteBuild(
  env: Record<string, string> = {},
  phases: string[] = ["search", "swap"],
  onLine?: (line: string) => void,
  timeout = 60_000,
): Promise<{ code: number; out: string }> {
  return new Promise((done, reject) => {
    const child = execFile(
      "bash",
      [remoteScript(), "local", "serve-box", ...phases],
      {
        env: {
          PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
          HOME: root,
          SSH: "fake-ssh",
          BUILD_DIR: join(root, "build"),
          STEPS: "search",
          DISK_MARGIN_GB: "0",
          SEARCH_MIN_MEM_GB: "0",
          POLL_S: "0.1",
          SWAP_ENV: "HEALTH_TIMEOUT=0 SEARCH_URL=http://geocoder.invalid",
          ...env,
        },
        timeout,
      },
      (err, stdout, stderr) => {
        const out = stdout + stderr;
        // A killed rollback must not count as the expected exit code 1.
        if (err?.killed)
          return reject(new Error(`remote-build.sh was killed\n${out}`, { cause: err }));
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out });
      },
    );
    if (onLine && child.stdout) createInterface({ input: child.stdout }).on("line", onLine);
  });
}

describe("remote-build.sh, SEARCH_ON=serve", () => {
  // The retry starts after the failed upload. Each fetch has its own 60 s timeout.
  it("blocks competing uploads and local imports until a failed upload releases the stage", async () => {
    const incoming = join(root, "build/data/geocoder/index");
    const partial = join(serveData(), "geocoder/index.next.partial");
    mkdirSync(incoming, { recursive: true });
    writeFileSync(join(incoming, "meta.json"), '{"build":"remote"}');
    const gate = join(root, "upload.lock");
    stub(
      join(root, "bin/rsync"),
      `set -e
cp "${incoming}/meta.json" "${partial}/"
echo "partial index copied"
flock "${gate}" true
exit "$STUB_UPLOAD"`,
    );
    const lock = openSync(gate, "w");
    const fetch = (code: number, onLine?: (line: string) => void) =>
      remoteBuild({ SEARCH_ON: "build", STUB_UPLOAD: String(code) }, ["fetch"], onLine);
    execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
    // Let rsync tell us when it holds the stage, even if starting the fetch is slow.
    const copied = Promise.withResolvers<void>();
    const upload = fetch(23, (line) => {
      if (line === "partial index copied") copied.resolve();
    });
    try {
      const earlyExit = await Promise.race([copied.promise, upload]);
      expect(earlyExit, earlyExit?.out).toBeUndefined();
      expect(build("index.next.partial")).toBe("remote");
      const second = join(root, "other");
      mkdirSync(join(second, "data/valhalla-next"), { recursive: true });
      const other = await remoteBuild({ STEPS: "routing", BUILD_DIR: second }, ["fetch"]);
      expect(other.code, other.out).not.toBe(0);
      expect(other.out).toContain("another fetch");
      const competing = await remoteBuild({}, ["search"]);
      expect(competing.code, competing.out).not.toBe(0);
      expect(competing.out).toContain("a search index is already being staged");
    } finally {
      closeSync(lock);
      await upload;
    }
    const failed = await upload;
    expect(failed.code, failed.out).toBe(23);
    expect(build("index.next")).toBeUndefined();
    expect(build("index")).toBe("old");
    const retry = await fetch(0);
    expect(retry.code, retry.out).toBe(0);
    expect(build("index.next")).toBe("remote");
  }, 120_000);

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
    // A serial fetch may have staged the selected tiles before the graph failed.
    const tile = (dir: string) => join(dir, "terrain.pmtiles");
    const src = join(root, "build/data/tiles");
    const dst = join(serveData(), "tiles/.upload");
    for (const dir of [src, dst]) mkdirSync(dir, { recursive: true });
    linkSync(join(graph, "archive"), tile(src));
    linkSync(join(partial, "archive"), tile(dst));
    const retry = { STEPS: "routing terrain", TILES_ON: "build", UPDATE_SERIAL: "1", DRY_RUN: "1" };
    const changed = await remoteBuild(retry, ["fetch"]);
    expect(changed.out).toContain("not enough disk on the serve host");
    // A previous, complete file with the same name, size and time needs no copy.
    execFileSync("touch", ["-r", join(graph, "archive"), join(partial, "archive")]);
    const kept = await remoteBuild(retry, ["fetch"]);
    expect(kept.code, kept.out).toBe(0);
    expect(kept.out).toContain("4 GB already staged");
    expect(kept.out).not.toContain("not enough disk");
  });

  // One import and six swap attempts share this test's timeout.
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
    // built before a border was closed
    const regions = join(serveData(), "../scripts/data/regions.sh");
    mkdirSync(join(regions, ".."), { recursive: true });
    writeFileSync(regions, 'CLOSED_STAMP="cy-tr"\n');
    const opened = await remoteBuild(env, ["swap"]);
    expect(opened.code).not.toBe(0);
    expect(opened.out).toContain('was built with "" closed');
    expect(build("index")).toBe("old");
    writeFileSync(join(next, "region.closed-ferries"), "cy-tr\n");
    const result = await remoteBuild(env, ["swap"]);
    expect(result.code, result.out).toBe(0);
    expect(build("index")).toBe("new");
  }, 120_000);

  it("keeps the previous data when a resumed job cannot upload the new scripts", async () => {
    stub(join(root, "bin/tar"), "exit 42");
    const result = await remoteBuild({}, ["swap"]);
    expect(result.code).not.toBe(0);
    expect(calls()).not.toContain("geocoder build");
    expect(build("index")).toBe("old");
    expect(existsSync(join(serveData(), "jobs/search.pid"))).toBe(false);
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
    mkdirSync(scripts, { recursive: true });
    for (const file of [
      "overture/search/places.jsonl",
      "worship/names/names.jsonl",
      "facilities/places.jsonl",
    ]) {
      mkdirSync(join(serveData(), file, ".."), { recursive: true });
      writeFileSync(join(serveData(), file), "old\n");
    }
    stub(
      join(scripts, "update-region.sh"),
      `set -eu
mkdir -p data/overture/search data/worship/names data/facilities
echo facilities >data/facilities/places.jsonl
echo new >data/overture/search/places.jsonl
echo names >data/worship/names/names.jsonl
echo "built $STEPS" >>"${root}/calls.log"`,
    );
    stub(
      join(root, "bin/rsync"),
      `set -eu
source="\${@: -2:1}" dest="\${!#}"
file=\${source#${root}/build/data/}
[[ "$*" == *" --checksum "* && $dest == "serve-box:${serveData()}/$file.partial" ]]
echo "uploaded $file" >>"${root}/calls.log"
if [[ $file == \${STUB_STALE:-} ]]; then echo stale >"\${dest#*:}"; else cp "$source" "\${dest#*:}"; fi`,
    );
    return { STEPS: "overture worship facilities search", UPDATE_SERIAL: "1", STUB_PLACES: "1" };
  }

  it("uses the fresh places, names and facilities for search in the first serial update", async () => {
    const env = placesFixture();
    const result = await remoteBuild(env, [], undefined, fullUpdateTimeout);
    expect(result.code, result.out).toBe(0);
    expect(calls()).toContain("search saw new names facilities");
    expect(build("index")).toBe("new");
    const again = await remoteBuild(env, ["places", "swap"]);
    expect(again.code, again.out).toBe(0);
    expect(calls().match(/uploaded/g)).toHaveLength(3);
    expect(calls().match(/search saw new/g)).toHaveLength(1);
  }, 120_000);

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
      const { ino, size } = statSync(join(staged, base));
      writeFileSync(join(staged, ".done"), `${base} ${ino} ${size}\n`);
      const lock = openSync(join(tiles, "offline/.build.lock"), "w");
      let job: ReturnType<typeof remoteBuild> | undefined;
      try {
        execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
        const env = {
          ...placesFixture(),
          STEPS: "overture worship facilities search tiles",
          STUB_HEALTH: problem === "unhealthy" ? "fail" : "ok",
        };
        // Build and import can take most of the job's timeout. Wait for the swap itself
        // to report the held lock, or show the job's output if it exits before then.
        const waiting = Promise.withResolvers<void>();
        job = remoteBuild(
          env,
          ["build", "places", "search", "swap"],
          (line) => {
            if (line.includes("waiting for the running offline build")) waiting.resolve();
          },
          fullUpdateTimeout,
        );
        const earlyExit = await Promise.race([waiting.promise, job]);
        expect(earlyExit, earlyExit?.out).toBeUndefined();
        const jobs = join(serveData(), "jobs");
        expect(build("index")).toBe("old");
        expect(build("index.next")).toBe("new");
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
    120_000,
  );

  it.each(["overture/search/places.jsonl", "worship/names/names.jsonl", "facilities/places.jsonl"])(
    "stops a serial update before import if an upload left last month's %s in place",
    async (file) => {
      const result = await remoteBuild({ ...placesFixture(), STUB_STALE: file }, []);
      expect(result.code).not.toBe(0);
      expect(result.out).toContain("differs from the build");
      expect(calls()).not.toContain("geocoder build");
      expect(build("index")).toBe("old");
    },
  );

  it("only sends places before the import and leaves heavy transfers until after search", async () => {
    const result = await remoteBuild(
      {
        STEPS: "download tiles terrain overture worship facilities search routing overlays",
        UPDATE_SERIAL: "1",
        DRY_RUN: "1",
      },
      [],
    );
    expect(result.code, result.out).toBe(0);
    const [before = "", after = ""] = result.out.split("detached job search on serve");
    expect(before).toMatch(
      /detached job build on build.*detached job fetch on build.*from overture\/search.*from worship\/names/s,
    );
    expect(before).not.toContain("pull_dir valhalla-next");
    expect(before).not.toContain("from tiles)");
    expect(after).toMatch(/detached job tiles on serve.*from tiles\).*pull_dir valhalla-next/s);
    expect(after).not.toMatch(/from (overture|worship)/);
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
      /--memory 6g --cpu-shares 128 .* sha256:served -c .*ionice -c 3 geocoder conflate --index \/data\/index/s,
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

  it("rejects a geocoder without facilities before downloading dumps or registers", async () => {
    placesFixture();
    const r = await remoteBuild({ STUB_NO_FACILITIES: "1" }, ["search"]);
    expect(r.out).toContain("lacks geocoder build --facilities");
    expect(r.code).not.toBe(0);
    expect(calls()).not.toContain("download-addresses.sh");
    expect(calls()).not.toContain("curl ");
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
    // a sparse 400 GiB dump, fresh, so the download keeps it: format 2 asks 9x, format 3 3x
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
    expect(await needs(3)).toEqual(["400", "1200"]);
    expect(build("index")).toBe("old");
  });

  it("checks the disk once more with the addresses of Overture", async () => {
    // a sparse 30 GiB country: 3x it is more than the disk (64)
    const jsonl = join(serveData(), "addresses/jsonl");
    mkdirSync(jsonl, { recursive: true });
    execFileSync("truncate", ["-s", "30G", join(jsonl, "ov-it.jsonl.zst")]);
    const r = await remoteBuild({}, ["search"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not enough disk on the serve host for these addresses");
    expect(calls()).not.toContain("geocoder build");
    expect(build("index")).toBe("old");
  });

  // The failed import and its retry each have a minute to finish.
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
  }, 120_000);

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
    // Assume a 6 GB index (5 × 6 + 6 + the margin of 0 here).
    expect(r.out).toContain("the import needs 36 GB (margin included), 64 GB free");
    expect(r.code, r.out).toBe(0);
    expect(build("index.next")).toBe("new");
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
    const first = await remoteBuild({});
    expect(first.code, first.out).toBe(0);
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

  // Five calls to remote-build.sh can take over a minute together on a busy host.
  // Each command still has its own 60 s timeout.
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
    writeFileSync(join(incoming, "meta.json"), JSON.stringify({ docs: 101, build: "other" }));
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
  }, 120_000);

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

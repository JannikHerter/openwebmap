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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
  *--help*) echo "usage:"; [[ -z $STUB_NO_CONFLATE ]] && echo "  geocoder conflate --index DIR"; exit 2 ;;
  *download-addresses.sh*)
    # STUB_ADDRESSES=missing: a register failed and has no previous conversion (exit 1
    # unless ADDRESSES_ALLOW_MISSING=1 came through)
    a=$(mount /addresses); mkdir -p "$a/jsonl"; echo '{"housenumber":"1"}' >"$a/jsonl/lu.jsonl"
    if [[ $STUB_ADDRESSES == missing && $* != *"-e ADDRESSES_ALLOW_MISSING=1 "* ]]; then
      echo "ERROR: no conversion of: de-be" >&2; exit 1
    fi ;;
  *"geocoder build"*)
    [[ $STUB_BUILD == fail ]] && { echo "build failed" >&2; exit 1; }
    g=$(mount /data); out=$(echo "$*" | sed -n 's/.*--out \\/data\\/\\([a-z]*\\).*/\\1/p')
    # A served image from before the per-country counts still lists the indexed codes.
    source "$OWM_DATA/jobs/search-scripts/scripts/data/regions.sh"
    printf -v codes '"%s",' "\${OVERTURE_COUNTRIES[@],,}"
    mkdir -p "$g/$out"; printf '{"docs": 100, "country_codes": [%s], "build": "new"}\\n' "\${codes%,}" >"$g/$out/meta.json" ;;
  *" conflate "*) cat >/dev/null ;;
  *) echo '{"features":[{"type":"Feature"}]}' ;;
esac
`,
  );
  stub(
    join(bin, "curl"),
    `echo "curl $*" >>"${log}"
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
          POLL_S: "0.1",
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
    expect((await remoteBuild({})).code).toBe(0);
    writeFileSync(join(root, "calls.log"), "");
    const r = await remoteBuild({}, ["swap"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("live on serve-box already");
    expect(calls()).not.toContain("geocoder build");
  });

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

  it("follows a running import without replacing its scripts", async () => {
    const jobs = join(serveData(), "jobs");
    mkdirSync(join(jobs, "search-scripts"), { recursive: true });
    writeFileSync(join(jobs, "search-scripts/in-use"), "");
    // Keep a live PID through both checks. Finish only once the follower reads our log.
    writeFileSync(join(jobs, "search.pid"), String(process.pid));
    writeFileSync(join(jobs, "search.log"), "import in progress\n");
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

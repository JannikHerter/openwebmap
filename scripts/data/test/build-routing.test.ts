// scripts/data/build-routing.sh, the build without its swap (SWAP=0, what remote-build.sh's
// build host runs): the script runs in a temporary checkout (its data/ is a temporary folder)
// against a stub `docker` whose graph build writes the files the real one leaves.
import { execFile } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { countries, osmInputs } from "./region-config.ts";

const SCRIPTS = resolve(import.meta.dirname, "..");
const HGT_SIZE = 25934402;

let root = "";
const calls = () =>
  existsSync(join(root, "calls.log")) ? readFileSync(join(root, "calls.log"), "utf8") : "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-build-routing-"));
  mkdirSync(join(root, "scripts/data"), { recursive: true });
  for (const f of ["build-routing.sh", "regions.sh", "check-coverage.py"]) {
    copyFileSync(join(SCRIPTS, f), join(root, "scripts/data", f));
  }
  writeFileSync(
    join(root, "scripts/data/download.sh"),
    '#!/bin/sh\nexit "$STUB_BOUNDARIES_EXIT"\n',
    {
      mode: 0o755,
    },
  );
  mkdirSync(join(root, "infra/valhalla"), { recursive: true });
  writeFileSync(join(root, "infra/valhalla/Dockerfile"), "ARG BASE=example/valhalla:1\n");
  mkdirSync(join(root, "data/valhalla"), { recursive: true });
  writeFileSync(join(root, "data/valhalla/region.osm.pbf"), "pbf");
  writeFileSync(join(root, "data/valhalla/region.inputs"), `${osmInputs.join(" ")}\n`);
  writeFileSync(join(root, "data/valhalla/valhalla_tiles.tar"), "live graph");
  // the elevation tiles as a git worktree has them (scripts/dev/setup-worktree.sh): a link to
  // the main checkout's folder. One complete tile, one cut short by an interrupted download.
  mkdirSync(join(root, "main-elevation/N50"), { recursive: true });
  writeFileSync(join(root, "main-elevation/N50/N50E006.hgt"), "");
  truncateSync(join(root, "main-elevation/N50/N50E006.hgt"), HGT_SIZE);
  writeFileSync(join(root, "main-elevation/N50/N50E007.hgt"), "short");
  symlinkSync(join(root, "main-elevation"), join(root, "data/valhalla-elevation"));

  mkdirSync(join(root, "bin"));
  // The graph build only creates admins.sqlite when the separate boundary step failed.
  // Also insert a non-country level with every code to exercise the admin_level filter.
  writeFileSync(
    join(root, "bin/docker"),
    `#!/bin/sh
echo "docker $*" >>"${root}/calls.log"
admins() {
  python3 -I -c 'import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("create table admins (iso_code text, admin_level integer)")
db.executemany("insert into admins values (?, 2)", [(n,) for n in sys.argv[2].split()])
db.executemany("insert into admins values (?, 4)", [(n,) for n in sys.argv[3].split()])
db.execute("insert into admins values (null, 2)")
db.commit()' "$out/admins.sqlite" "$STUB_CODES" "${countries.join(" ").toUpperCase()}"
}
case "$1" in
  run)
    out=$(echo "$*" | sed -n 's/.* -v \\([^ ]*\\):\\/custom_files .*/\\1/p')
    case "$*" in
      *"--entrypoint valhalla_build_admins"*) admins; exit "$STUB_ADMINS_EXIT" ;;
      *"--name owm-valhalla-build"*)
        cp "$out/valhalla.json" "$out/build.json"
        [ "$STUB_RESET_CACHE" != 1 ] || echo '{"mjolnir":{"max_cache_size":200000000}}' >"$out/valhalla.json"
        mkdir -p "$out/valhalla_tiles"
        echo tile >"$out/valhalla_tiles/loose.gph"
        echo tiles >"$out/valhalla_tiles.tar"
        [ "$STUB_MISSING_TRAFFIC" = 1 ] || echo traffic >"$out/traffic.tar"
        [ -s "$out/admins.sqlite" ] || admins
        exit "\${STUB_BUILD_EXIT:-0}" ;;
    esac ;;
  inspect) echo "\${STUB_BUILD_EXIT:-0}" ;;
esac
exit 0
`,
  );
  chmodSync(join(root, "bin/docker"), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function buildRouting(
  env: Record<string, string> = {},
  action = "build",
): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(
      "bash",
      [join(root, "scripts/data/build-routing.sh"), action],
      {
        env: {
          PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
          SWAP: "0",
          STUB_CODES: countries.join(" ").toUpperCase(),
          STUB_BOUNDARIES_EXIT: "0",
          STUB_ADMINS_EXIT: "0",
          ...env,
        },
        timeout: 30_000,
      },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

describe("build-routing.sh with SWAP=0", () => {
  const config = (name: string) =>
    JSON.parse(readFileSync(join(root, "data/valhalla-next", name), "utf8")).mjolnir;

  it("exits 0 after a successful build and leaves the live graph alone", async () => {
    const r = await buildRouting();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("graph built in");
    expect(readFileSync(join(root, "data/valhalla-next/valhalla_tiles.tar"), "utf8")).toBe(
      "tiles\n",
    );
    expect(readFileSync(join(root, "data/valhalla/valhalla_tiles.tar"), "utf8")).toBe("live graph");
    expect(existsSync(join(root, "data/valhalla-next/valhalla_tiles/loose.gph"))).toBe(true);
    expect(readFileSync(join(root, "data/valhalla-next/region.inputs"), "utf8")).toBe(
      `${osmInputs.join(" ")}\n`,
    );
    expect(calls()).not.toContain("docker compose");
    expect(config("build.json")).toEqual({ max_cache_size: 200_000_000 });
    expect(config("valhalla.json")).toEqual({ max_cache_size: 1_000_000_000 });
  });

  it("can evict tiles on insert while building and restores all serving defaults", async () => {
    const r = await buildRouting({
      VALHALLA_BUILD_HARD_CACHE: "1",
      VALHALLA_BUILD_CACHE_MB: "160",
    });
    expect(r.code, r.out).toBe(0);
    expect(config("build.json")).toEqual({
      max_cache_size: 160_000_000,
      use_lru_mem_cache: true,
      lru_mem_cache_hard_control: true,
    });
    expect(config("valhalla.json")).toEqual({
      max_cache_size: 1_000_000_000,
      use_lru_mem_cache: false,
      lru_mem_cache_hard_control: false,
    });
  });

  it("does not mark a graph ready if the image discarded the hard cache setting", async () => {
    const r = await buildRouting({
      VALHALLA_BUILD_HARD_CACHE: "1",
      STUB_RESET_CACHE: "1",
      SWAP: "1",
    });
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toContain("did not keep the requested hard tile cache limit");
    expect((await buildRouting({}, "swap")).out).toContain("no finished build");
    expect(calls()).not.toContain("docker compose");
  });

  it("rejects invalid cache options before removing a pending graph", async () => {
    const next = join(root, "data/valhalla-next");
    mkdirSync(next);
    writeFileSync(join(next, "valhalla_tiles.tar"), "pending");
    for (const [hard, size] of [
      ["yes", "200"],
      ["1", "0"],
      ["1", "200m"],
    ] as const) {
      const r = await buildRouting({
        VALHALLA_BUILD_HARD_CACHE: hard,
        VALHALLA_BUILD_CACHE_MB: size,
      });
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toContain("VALHALLA_BUILD_");
    }
    expect(readFileSync(join(next, "valhalla_tiles.tar"), "utf8")).toBe("pending");
    expect(calls()).toBe("");
  });

  it("rejects a missing or stale input list before replacing a pending graph", async () => {
    const next = join(root, "data/valhalla-next");
    mkdirSync(next);
    writeFileSync(join(next, "valhalla_tiles.tar"), "pending");
    const stamp = join(root, "data/valhalla/region.inputs");
    rmSync(stamp);
    for (const previous of ["", osmInputs.slice(1).join(" "), osmInputs.toReversed().join(" ")]) {
      if (previous) writeFileSync(stamp, previous);
      const r = await buildRouting();
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("run scripts/data/download.sh osm");
    }
    expect(readFileSync(join(next, "valhalla_tiles.tar"), "utf8")).toBe("pending");
    expect(calls()).toBe("");
  });

  it("rejects a missing ISO even with extra countries, duplicates and subdivisions", async () => {
    const r = await buildRouting({
      SWAP: "1",
      STUB_CODES: `${countries.slice(1).join(" ")} XX XX`,
    });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`admins.sqlite missing countries: ${countries[0]?.toUpperCase()}`);
    expect(calls()).not.toContain("--name owm-valhalla-build");
    expect(calls()).not.toContain("docker compose");
    expect(readFileSync(join(root, "data/valhalla/valhalla_tiles.tar"), "utf8")).toBe("live graph");
  });

  it("keeps an interrupted or stale staged build out of a manual swap", async () => {
    const result = await buildRouting();
    expect(result.code, result.out).toBe(0);
    const next = join(root, "data/valhalla-next");
    const stamp = join(next, "region.inputs");
    rmSync(stamp);
    expect((await buildRouting({}, "swap")).out).toContain("no finished build");
    writeFileSync(stamp, osmInputs.slice(1).join(" "));
    expect((await buildRouting({}, "swap")).out).toContain("different extracts");
    writeFileSync(stamp, osmInputs.join(" "));
    writeFileSync(join(next, "admins.sqlite"), "broken");
    const broken = await buildRouting({}, "swap");
    expect(broken.code).not.toBe(0);
    expect(broken.out).toContain("cannot check admins.sqlite");
    expect(calls()).not.toContain("docker compose");
    expect(readFileSync(join(root, "data/valhalla/valhalla_tiles.tar"), "utf8")).toBe("live graph");
  });

  it("fails when the admin builder exits unsuccessfully despite leaving a database", async () => {
    const r = await buildRouting({ STUB_ADMINS_EXIT: "137" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("valhalla_build_admins failed");
    expect(calls()).not.toContain("--name owm-valhalla-build");
  });

  it("keeps a failed fallback database out of both automatic and later manual swaps", async () => {
    const r = await buildRouting({ STUB_BOUNDARIES_EXIT: "1", STUB_CODES: "XX", SWAP: "1" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("admins.sqlite missing countries");
    expect(calls()).toContain("--name owm-valhalla-build");
    const swap = await buildRouting({}, "swap");
    expect(swap.code).not.toBe(0);
    expect(swap.out).toContain("no finished build");
    expect(calls()).not.toContain("docker compose");
  });

  it("requires verified local outlines even with a cached database or a working fallback", async () => {
    const initial = await buildRouting();
    expect(initial.code, initial.out).toBe(0);
    for (const f of ["admins.sqlite", "admins.regions"]) {
      copyFileSync(join(root, "data/valhalla-next", f), join(root, "data/valhalla", f));
    }
    const offline = { OSM_BOUNDARY_OVERPASS: "offline" };
    const failed = await buildRouting({ ...offline, STUB_BOUNDARIES_EXIT: "1" });
    expect(failed.code).not.toBe(0);
    expect(failed.out).toContain("could not verify the local country outlines");
    const ready = await buildRouting(offline);
    expect(ready.code, ready.out).toBe(0);
    expect(ready.out).toContain("building admins.sqlite");
    expect(readFileSync(join(root, "data/valhalla-next/admins.regions"), "utf8")).toMatch(
      /^local /,
    );
  });

  it("accepts extra countries and rebuilds an unreadable cached database despite the matching stamp", async () => {
    const initial = await buildRouting({ STUB_CODES: `${countries.join(" ")} XX` });
    expect(initial.code, initial.out).toBe(0);
    for (const f of ["admins.sqlite", "admins.regions"]) {
      copyFileSync(join(root, "data/valhalla-next", f), join(root, "data/valhalla", f));
    }
    const reused = await buildRouting();
    expect(reused.code, reused.out).toBe(0);
    expect(reused.out).toContain("reusing admins.sqlite");
    writeFileSync(join(root, "data/valhalla/admins.sqlite"), "broken");
    const rebuilt = await buildRouting();
    expect(rebuilt.code, rebuilt.out).toBe(0);
    expect(rebuilt.out).toContain("cannot check admins.sqlite");
    expect(rebuilt.out).toContain("building admins.sqlite");
  });

  it("only compresses build scratch and removes the loose tiles after a successful extract", async () => {
    for (const tool of ["stat", "chattr", "btrfs"]) {
      writeFileSync(
        join(root, "bin", tool),
        `#!/bin/sh
echo "${tool} $*" >>"${root}/calls.log"
if [ "${tool}" = stat ]; then echo btrfs; fi
`,
        { mode: 0o755 },
      );
    }
    const option = { VALHALLA_BUILD_STORAGE: "btrfs-zstd" };
    const next = join(root, "data/valhalla-next");
    const failed = await buildRouting({ ...option, STUB_BUILD_EXIT: "137" });
    expect(failed.code).not.toBe(0);
    expect(existsSync(join(next, "valhalla_tiles/loose.gph"))).toBe(true);
    const result = await buildRouting(option);
    expect(result.code, result.out).toBe(0);
    expect(calls()).toContain(`chattr -C ${next}/valhalla_tiles\n`);
    expect(calls()).toContain(`btrfs property set ${next}/valhalla_tiles compression zstd\n`);
    expect(calls()).not.toContain(`btrfs property set ${next} `);
    expect(existsSync(join(next, "valhalla_tiles"))).toBe(false);
    expect(readFileSync(join(next, "valhalla_tiles.tar"), "utf8")).toBe("tiles\n");
    expect(readFileSync(join(next, "traffic.tar"), "utf8")).toBe("traffic\n");
  });

  it("rejects unsupported storage before replacing a pending build", async () => {
    writeFileSync(join(root, "bin/stat"), "#!/bin/sh\necho ext4\n", { mode: 0o755 });
    const next = join(root, "data/valhalla-next");
    mkdirSync(next);
    writeFileSync(join(next, "valhalla_tiles.tar"), "pending");
    const result = await buildRouting({ VALHALLA_BUILD_STORAGE: "btrfs-zstd" });
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("requires data/ on Btrfs");
    expect(readFileSync(join(next, "valhalla_tiles.tar"), "utf8")).toBe("pending");
    expect(calls()).toBe("");
  });

  it("rejects archives left by a failed graph container, even on a later swap", async () => {
    const r = await buildRouting({ STUB_BUILD_EXIT: "137" });
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toContain("routing graph build failed (exit 137)");
    expect((await buildRouting({}, "swap")).out).toContain("no finished build");
    expect(calls()).not.toContain("docker compose");
  });

  it("requires both graph and traffic archives on a successful exit", async () => {
    const r = await buildRouting({ STUB_MISSING_TRAFFIC: "1" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("routing graph build failed (missing archive)");
    expect(existsSync(join(root, "data/valhalla-next/valhalla_tiles.tar"))).toBe(false);
  });

  it("finds the elevation tiles behind a linked data/valhalla-elevation", async () => {
    const r = await buildRouting();
    expect(r.code, r.out).toBe(0);
    // the short tile is deleted (the downloader would skip it otherwise), the complete one kept
    expect(existsSync(join(root, "main-elevation/N50/N50E007.hgt"))).toBe(false);
    expect(existsSync(join(root, "main-elevation/N50/N50E006.hgt"))).toBe(true);
    expect(r.out).toContain("elevation tiles: 1 present");
    expect(r.out).toContain("elevation: 1 tiles");
  });
});

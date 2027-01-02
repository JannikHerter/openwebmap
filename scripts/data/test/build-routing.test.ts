// Run the actual builder and swap checks in a disposable checkout. A stub Docker
// writes the database, configuration and archives the build container would leave.
import { execFile, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = resolve(import.meta.dirname, "..");
const HGT_SIZE = 25934402;
const inputs = "germany-latest.osm.pbf netherlands-latest.osm.pbf";

let root = "";
const calls = () =>
  existsSync(join(root, "calls.log")) ? readFileSync(join(root, "calls.log"), "utf8") : "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-build-routing-"));
  mkdirSync(join(root, "scripts/data"), { recursive: true });
  for (const f of ["build-routing.sh", "packed-files.sh"])
    copyFileSync(join(SCRIPTS, f), join(root, "scripts/data", f));
  writeFileSync(
    join(root, "scripts/data/regions.sh"),
    `GEOFABRIK_EXTRACTS=(europe/germany europe/netherlands)\nCOUNTRY_RELATIONS=(90 91)\nCLOSED_STAMP=\${PAIRS:-}\nOVERTURE_COUNTRIES=(DE NL)\n`,
  );
  writeFileSync(
    join(root, "scripts/data/download.sh"),
    '#!/bin/sh\nexit "$STUB_BOUNDARIES_EXIT"\n',
    {
      mode: 0o755,
    },
  );
  mkdirSync(join(root, "scripts/data/default-speeds"));
  copyFileSync(
    join(SCRIPTS, "default-speeds/default_speeds.json.gz"),
    join(root, "scripts/data/default-speeds/default_speeds.json.gz"),
  );
  // compiles the patched image, prints its name
  writeFileSync(
    join(root, "scripts/data/build-routing-valhalla.sh"),
    `#!/bin/sh\necho compiled >>"${root}/calls.log"\necho localhost/valhalla-build:test\n`,
    { mode: 0o755 },
  );
  mkdirSync(join(root, "infra/valhalla"), { recursive: true });
  writeFileSync(join(root, "infra/valhalla/Dockerfile"), "ARG BASE=example/valhalla:1\n");
  mkdirSync(join(root, "data/valhalla"), { recursive: true });
  writeFileSync(join(root, "data/valhalla/region.osm.pbf"), "pbf");
  writeFileSync(join(root, "data/valhalla/region.inputs"), `${inputs}\n`);
  writeFileSync(join(root, "data/valhalla/valhalla_tiles.tar"), "live graph");
  // the elevation tiles as a git worktree has them (scripts/dev/setup-worktree.sh): a link to
  // the main checkout's folder. One complete tile, one cut short by an interrupted download.
  mkdirSync(join(root, "main-elevation/N50"), { recursive: true });
  writeFileSync(join(root, "main-elevation/N50/N50E006.hgt"), "");
  truncateSync(join(root, "main-elevation/N50/N50E006.hgt"), HGT_SIZE);
  writeFileSync(join(root, "main-elevation/N50/N50E007.hgt"), "short");
  symlinkSync(join(root, "main-elevation"), join(root, "data/valhalla-elevation"));

  mkdirSync(join(root, "bin"));
  // Include a subdivision to exercise the admin_level filter.
  writeFileSync(
    join(root, "bin/docker"),
    `#!/bin/sh
echo "docker $*" >>"${root}/calls.log"
admins() {
  python3 -I -c 'import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("create table admins (iso_code text, admin_level integer)")
db.executemany("insert into admins values (?, 2)", [(n,) for n in sys.argv[2].split()])
db.execute("insert into admins values (?, 4)", ("DE",))
db.execute("insert into admins values (null, 2)")
db.commit()' "$out/admins.sqlite" "$STUB_CODES"
}
case "$1" in
  run)
    out=$(echo "$*" | sed -n 's/.* -v \\([^ ]*\\):\\/custom_files .*/\\1/p')
    case "$*" in
      *"--entrypoint valhalla_build_admins"*) admins; exit "$STUB_ADMINS_EXIT" ;;
      *"--entrypoint valhalla_build_lower_bounds"*)
        echo bounds >"$out/lower-bounds.building/road.bounds"
        exit "\${STUB_BOUNDS_EXIT:-0}" ;;
      *"--entrypoint valhalla_pack_lower_bounds"*)
        dir=$(echo "$*" | sed -n 's/.* -v \\([^ ]*\\):\\/bounds .*/\\1/p')
        echo half >"$dir/road.bounds.part"
        [ "\${STUB_PACK_EXIT:-0}" = 0 ] || exit "$STUB_PACK_EXIT"
        echo packed >"$dir/road.bounds.part"
        mv "$dir/road.bounds.part" "$dir/road.bounds" ;;
      *"--name owm-valhalla-build"*)
        cp "$out/valhalla.json" "$out/build.json"
        [ "$STUB_RESET_CACHE" != 1 ] || echo '{"mjolnir":{"max_cache_size":200000000}}' >"$out/valhalla.json"
        mkdir -p "$out/valhalla_tiles"
        echo tile >"$out/valhalla_tiles/loose.gph"
        echo tiles >"$out/valhalla_tiles.tar"
        [ "$STUB_MISSING_TRAFFIC" = 1 ] || echo traffic >"$out/traffic.tar"
        exit "\${STUB_BUILD_EXIT:-0}" ;;
    esac ;;
  inspect) echo "\${STUB_BUILD_EXIT:-0}" ;;
esac
exit 0
`,
  );
  chmodSync(join(root, "bin/docker"), 0o755);
  // the download of default_speeds.json: STUB_SPEEDS, or a server that fails if that is empty
  writeFileSync(
    join(root, "bin/curl"),
    `#!/bin/sh
[ -n "$STUB_SPEEDS" ] || exit 22
while [ "$1" != -o ]; do shift; done
echo "$STUB_SPEEDS" >"$2"
`,
    { mode: 0o755 },
  );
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
          STUB_CODES: "DE NL",
          STUB_BOUNDARIES_EXIT: "0",
          STUB_ADMINS_EXIT: "0",
          STUB_SPEEDS: '["new"]',
          VALHALLA_IMAGE: "example/our-valhalla:1",
          ...env,
        },
        timeout: 30_000,
      },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

describe("build-routing.sh", () => {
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
    expect(existsSync(join(root, "data/valhalla-next/valhalla_tiles"))).toBe(false);
    expect(readFileSync(join(root, "data/valhalla-next/region.inputs"), "utf8")).toBe(
      `${inputs}\n`,
    );
    expect(calls()).not.toContain("docker compose");
    expect(config("build.json")).toEqual({ max_cache_size: 200_000_000 });
    expect(config("valhalla.json")).toEqual({
      max_cache_size: 1_000_000_000,
      owm_limit_speeds: true,
    });
  });

  it("takes the list of closed ferries along, and builds no extract made with another", async () => {
    const list = "region.closed-ferries";
    const other = await buildRouting({ PAIRS: "cy-tr" });
    expect(other.code).toBe(1);
    expect(other.out).toContain("run scripts/data/download.sh osm");
    expect(calls()).not.toContain("docker run");
    writeFileSync(join(root, "data/valhalla", list), "cy-tr\n");
    const same = await buildRouting({ PAIRS: "cy-tr" });
    expect(same.code, same.out).toBe(0);
    expect(readFileSync(join(root, "data/valhalla-next", list), "utf8")).toBe("cy-tr\n");
    // opened again: neither a new build nor the one that is ready
    expect((await buildRouting()).code).toBe(1);
    const swap = await buildRouting({}, "swap");
    expect(swap.code).toBe(1);
    expect(swap.out).toContain('was built with "cy-tr" closed, but regions.sh has ""');
    expect(calls()).not.toContain("docker compose");
  });

  it("builds with the patched image, the bounds with the service's, the rest with upstream's", async () => {
    const r = await buildRouting();
    expect(r.code, r.out).toBe(0);
    const runs = calls().match(/^docker run .*$/gm) ?? [];
    const build = runs.filter((run) => run.includes("--name owm-valhalla-build"));
    expect(build).toHaveLength(1);
    expect(build[0]).toContain("--entrypoint bash localhost/valhalla-build:test -c");
    expect(build[0]).toContain("-e VALHALLA_EXTRACT_MOVE=1 -e VALHALLA_RELEASE_INPUT=0 ");
    const others = runs.filter(
      (run) => run !== build[0] && !run.includes("--entrypoint valhalla_build_lower_bounds"),
    );
    expect(others.length).toBeGreaterThan(0);
    for (const run of others) expect(run).toContain("example/valhalla:1");
  });

  it("can build with upstream's image, without compiling ours", async () => {
    const r = await buildRouting({ VALHALLA_BUILD_IMAGE: "upstream" });
    expect(r.code, r.out).toBe(0);
    expect(calls()).not.toContain("compiled");
    expect(calls()).toContain("--entrypoint bash example/valhalla:1 -c");
    expect(config("valhalla.json")).not.toHaveProperty("owm_limit_speeds");
    expect(existsSync(join(root, "data/valhalla-next/valhalla_tiles"))).toBe(false);
  });

  it("computes the lower bounds with our image and publishes them with the graph", async () => {
    const r = await buildRouting();
    expect(r.code, r.out).toBe(0);
    expect(calls()).toContain(
      "--entrypoint valhalla_build_lower_bounds example/our-valhalla:1 /custom_files/valhalla.json /custom_files/lower-bounds.building",
    );
    const next = join(root, "data/valhalla-next");
    expect(readFileSync(join(next, "lower-bounds/road.bounds"), "utf8")).toBe("bounds\n");
    expect(existsSync(join(next, "lower-bounds.building"))).toBe(false);
  });

  it("packs the lower bounds only when told to, and keeps the plain ones if that fails", async () => {
    const folder = join(root, "data/valhalla-next/lower-bounds");
    expect((await buildRouting()).code).toBe(0);
    expect(calls()).not.toContain("valhalla_pack_lower_bounds");
    const failed = await buildRouting({ LOWER_BOUNDS_PACKED: "1", STUB_PACK_EXIT: "1" }, "bounds");
    expect(failed.code, failed.out).toBe(0);
    expect(failed.out).toContain("WARNING: road.bounds stays plain");
    expect(readdirSync(folder)).toEqual(["road.bounds"]);
    expect(readFileSync(join(folder, "road.bounds"), "utf8")).toBe("bounds\n");
    // (3: the plain file is damaged. The ones in use stay.)
    writeFileSync(join(folder, "road.bounds"), "good\n");
    const damaged = await buildRouting({ LOWER_BOUNDS_PACKED: "1", STUB_PACK_EXIT: "3" }, "bounds");
    expect(damaged.code).not.toBe(0);
    expect(readFileSync(join(folder, "road.bounds"), "utf8")).toBe("good\n");
    expect(existsSync(`${folder}.building`)).toBe(false);
    const packed = await buildRouting({ LOWER_BOUNDS_PACKED: "1" }, "bounds");
    expect(packed.code, packed.out).toBe(0);
    expect(calls()).toContain(
      "--entrypoint valhalla_pack_lower_bounds example/our-valhalla:1 /bounds/road.bounds /bounds/road.bounds",
    );
    expect(readFileSync(join(folder, "road.bounds"), "utf8")).toBe("packed\n");
  });

  it("still publishes the graph when the lower bounds fail, and can compute them later", async () => {
    expect((await buildRouting({ LOWER_BOUNDS: "0" })).code).toBe(0);
    expect(calls()).not.toContain("valhalla_build_lower_bounds");
    const failed = await buildRouting({ STUB_BOUNDS_EXIT: "137" });
    expect(failed.code, failed.out).toBe(0);
    expect(failed.out).toContain("WARNING: no lower bounds");
    const bounds = join(root, "data/valhalla-next/lower-bounds/road.bounds");
    expect(existsSync(bounds)).toBe(false);
    // half a set never replaces a whole one
    expect((await buildRouting({ STUB_BOUNDS_EXIT: "137" }, "bounds")).code).not.toBe(0);
    expect(existsSync(bounds)).toBe(false);
    const later = await buildRouting({}, "bounds");
    expect(later.code, later.out).toBe(0);
    expect(existsSync(bounds)).toBe(true);
    // for the finished build only: the stack isn't touched
    expect(calls()).not.toContain("docker compose");
  });

  it("can evict tiles on insert while building and restores all serving defaults", async () => {
    const r = await buildRouting({
      VALHALLA_BUILD_HARD_CACHE: "1",
      VALHALLA_BUILD_CACHE_MB: "160",
      VALHALLA_BUILD_RELEASE_OSM: "1",
    });
    expect(r.code, r.out).toBe(0);
    expect(calls()).toContain("-e VALHALLA_RELEASE_INPUT=1 ");
    expect(config("build.json")).toEqual({
      max_cache_size: 160_000_000,
      use_lru_mem_cache: true,
      lru_mem_cache_hard_control: true,
    });
    expect(config("valhalla.json")).toEqual({
      max_cache_size: 1_000_000_000,
      use_lru_mem_cache: false,
      lru_mem_cache_hard_control: false,
      owm_limit_speeds: true,
    });
  });

  it("builds with the limits of the season in which the graph is used", async () => {
    expect((await buildRouting()).code).toBe(0);
    expect(calls()).toMatch(/-e VALHALLA_SEASON=(0[1-9]|1[0-2])[0-3]\d /);
    expect((await buildRouting({ VALHALLA_SEASON: "0" })).code).toBe(0);
    expect(calls()).toContain("-e VALHALLA_SEASON=0 ");
    for (const VALHALLA_SEASON of ["2026-12-01", "0100", "0431", "1239"]) {
      const wrong = await buildRouting({ VALHALLA_SEASON });
      expect(wrong.code).toBe(1);
      expect(wrong.out).toContain("VALHALLA_SEASON must be a day as MMDD, or 0");
    }
  });

  it("checks cache and storage options before removing a pending graph", async () => {
    writeFileSync(join(root, "bin/stat"), "#!/bin/sh\necho ext4\n", { mode: 0o755 });
    const next = join(root, "data/valhalla-next");
    mkdirSync(next);
    writeFileSync(join(next, "valhalla_tiles.tar"), "pending");
    const invalid: Record<string, string>[] = [
      { VALHALLA_BUILD_HARD_CACHE: "yes" },
      { VALHALLA_BUILD_HARD_CACHE: "1", VALHALLA_BUILD_CACHE_MB: "0" },
      { VALHALLA_BUILD_CACHE_MB: "200m" },
      { VALHALLA_BUILD_STORAGE: "btrfs-zstd" },
      { VALHALLA_BUILD_IMAGE: "other" },
      { VALHALLA_BUILD_RELEASE_OSM: "yes" },
      { VALHALLA_BUILD_RELEASE_OSM: "1", VALHALLA_BUILD_IMAGE: "upstream" },
    ];
    for (const options of invalid) {
      const r = await buildRouting(options);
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
    for (const previous of [
      "",
      "netherlands-latest.osm.pbf",
      inputs.split(" ").reverse().join(" "),
    ]) {
      if (previous) writeFileSync(stamp, previous);
      const r = await buildRouting();
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("run scripts/data/download.sh osm");
    }
    expect(readFileSync(join(next, "valhalla_tiles.tar"), "utf8")).toBe("pending");
    expect(calls()).toBe("");
  });

  it("rejects a missing ISO even with extra countries, duplicates and subdivisions", async () => {
    const r = await buildRouting({ SWAP: "1", STUB_CODES: "NL XX XX" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("admins.sqlite missing countries: DE");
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
    writeFileSync(stamp, "netherlands-latest.osm.pbf");
    expect((await buildRouting({}, "swap")).out).toContain("different extracts");
    // (going back to a published graph: regions.sh has got another file since)
    const published = { STAGED_ROUTING_INPUTS: "netherlands-latest.osm.pbf" };
    writeFileSync(join(next, "admins.sqlite"), "broken");
    expect((await buildRouting(published, "swap")).out).toContain("cannot check admins.sqlite");
    writeFileSync(stamp, inputs);
    expect((await buildRouting(published, "swap")).out).toContain("different extracts");
    // The remote wrapper must not roll a healthy live graph back to an older
    // generation if the staged graph was rejected before the first rename.
    mkdirSync(join(root, "data/valhalla-old"));
    const staged = spawnSync("bash", [join(SCRIPTS, "swap-staged.sh"), root, "routing"], {
      env: { PATH: `${join(root, "bin")}:${process.env.PATH}` },
      encoding: "utf8",
    });
    expect(staged.status).toBe(1);
    expect(staged.stderr).toContain("cannot check admins.sqlite");
    expect(calls()).not.toContain("docker compose");
    expect(readFileSync(join(root, "data/valhalla/valhalla_tiles.tar"), "utf8")).toBe("live graph");
  });

  it("gives back the disk space of the traffic archive's zeros when it swaps", async () => {
    expect((await buildRouting()).code).toBe(0);
    const archive = Buffer.alloc(4 << 20);
    archive.write("speeds", 2 << 20);
    writeFileSync(join(root, "data/valhalla-next/traffic.tar"), archive);
    // (Valhalla answers at once)
    writeFileSync(join(root, "bin/curl"), "#!/bin/sh\n", { mode: 0o755 });
    const r = await buildRouting({}, "swap");
    expect(r.code, r.out).toBe(0);
    const live = join(root, "data/valhalla/traffic.tar");
    expect(readFileSync(live).equals(archive)).toBe(true);
    // (a file system without holes keeps all of it)
    writeFileSync(join(root, "probe"), archive);
    const probe = spawnSync("fallocate", ["--dig-holes", join(root, "probe")]);
    if (probe.status === 0) expect(statSync(live).blocks * 512).toBeLessThan(1 << 20);
  });

  it.each<[string, Record<string, string>]>([
    ["valhalla_build_admins failed", { STUB_ADMINS_EXIT: "137" }],
    ["could not prepare country outlines", { STUB_BOUNDARIES_EXIT: "1" }],
    ["routing graph build failed (exit 137)", { STUB_BUILD_EXIT: "137" }],
    ["expected both archives", { STUB_MISSING_TRAFFIC: "1" }],
    [
      "did not keep the requested hard tile cache",
      { VALHALLA_BUILD_HARD_CACHE: "1", STUB_RESET_CACHE: "1" },
    ],
  ])("never publishes a failed build (%s)", async (problem, options) => {
    const r = await buildRouting({ ...options, SWAP: "1" });
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toContain(problem);
    expect(existsSync(join(root, "data/valhalla-next"))).toBe(false);
    if (options.STUB_BOUNDARIES_EXIT) expect(calls()).not.toContain("--name owm-valhalla-build");
    expect(calls()).not.toContain("docker compose");
  });

  it("reuses a checked database unless new local outlines are required", async () => {
    const initial = await buildRouting({ STUB_CODES: "DE NL XX" });
    expect(initial.code, initial.out).toBe(0);
    for (const f of ["admins.sqlite", "admins.regions"]) {
      copyFileSync(join(root, "data/valhalla-next", f), join(root, "data/valhalla", f));
    }
    const reused = await buildRouting();
    expect(reused.code, reused.out).toBe(0);
    expect(reused.out).toContain("reusing admins.sqlite");
    const failed = await buildRouting({
      OSM_BOUNDARY_OVERPASS: "offline",
      STUB_BOUNDARIES_EXIT: "1",
    });
    expect(failed.code).not.toBe(0);
    expect(failed.out).toContain("could not prepare country outlines");
    writeFileSync(join(root, "data/valhalla/admins.sqlite"), "broken");
    const rebuilt = await buildRouting();
    expect(rebuilt.code, rebuilt.out).toBe(0);
    expect(rebuilt.out).toContain("cannot check admins.sqlite");
    expect(rebuilt.out).toContain("building admins.sqlite");
  });

  it("gets default_speeds.json before the build, or takes the kept copy", async () => {
    const speeds = () =>
      JSON.parse(readFileSync(join(root, "data/valhalla-next/default_speeds.json"), "utf8"));
    expect((await buildRouting()).code).toBe(0);
    expect(speeds()).toEqual(["new"]);
    // a failed download, an error page
    for (const answer of ["", "<html>"]) {
      const r = await buildRouting({ STUB_SPEEDS: answer });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("using the copy in scripts/data/default-speeds");
      expect(speeds()).toContainEqual(expect.objectContaining({ "iso3166-1": "LU" }));
    }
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
    const work = `${next}.building`;
    expect(existsSync(join(work, "valhalla_tiles/loose.gph"))).toBe(true);
    const result = await buildRouting(option);
    expect(result.code, result.out).toBe(0);
    expect(calls()).toContain(`chattr -C ${work}/valhalla_tiles\n`);
    expect(calls()).toContain(`btrfs property set ${work}/valhalla_tiles compression zstd\n`);
    expect(calls()).not.toContain(`btrfs property set ${work} `);
    expect(existsSync(join(next, "valhalla_tiles"))).toBe(false);
    expect(readFileSync(join(next, "valhalla_tiles.tar"), "utf8")).toBe("tiles\n");
    expect(readFileSync(join(next, "traffic.tar"), "utf8")).toBe("traffic\n");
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

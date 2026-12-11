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

const SCRIPTS = resolve(import.meta.dirname, "..");
const HGT_SIZE = 25934402;

let root = "";
const calls = () =>
  existsSync(join(root, "calls.log")) ? readFileSync(join(root, "calls.log"), "utf8") : "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-build-routing-"));
  mkdirSync(join(root, "scripts/data"), { recursive: true });
  for (const f of ["build-routing.sh", "regions.sh"]) {
    copyFileSync(join(SCRIPTS, f), join(root, "scripts/data", f));
  }
  mkdirSync(join(root, "infra/valhalla"), { recursive: true });
  writeFileSync(join(root, "infra/valhalla/Dockerfile"), "ARG BASE=example/valhalla:1\n");
  mkdirSync(join(root, "data/valhalla"), { recursive: true });
  writeFileSync(join(root, "data/valhalla/region.osm.pbf"), "pbf");
  writeFileSync(join(root, "data/valhalla/valhalla_tiles.tar"), "live graph");
  // the elevation tiles as a git worktree has them (scripts/dev/setup-worktree.sh): a link to
  // the main checkout's folder. One complete tile, one cut short by an interrupted download.
  mkdirSync(join(root, "main-elevation/N50"), { recursive: true });
  writeFileSync(join(root, "main-elevation/N50/N50E006.hgt"), "");
  truncateSync(join(root, "main-elevation/N50/N50E006.hgt"), HGT_SIZE);
  writeFileSync(join(root, "main-elevation/N50/N50E007.hgt"), "short");
  symlinkSync(join(root, "main-elevation"), join(root, "data/valhalla-elevation"));

  mkdirSync(join(root, "bin"));
  // docker: the graph build (the container named owm-valhalla-build) writes the tiles, the
  // traffic archive and admins.sqlite into the folder mounted at /custom_files and exits
  // with $STUB_BUILD_EXIT; `docker compose` (only the swap uses it) is logged
  writeFileSync(
    join(root, "bin/docker"),
    `#!/bin/sh
echo "docker $*" >>"${root}/calls.log"
case "$1" in
  run)
    case "$*" in
      *"--name owm-valhalla-build"*)
        out=$(echo "$*" | sed -n 's/.* -v \\([^ ]*\\):\\/custom_files .*/\\1/p')
        echo tiles >"$out/valhalla_tiles.tar"
        echo traffic >"$out/traffic.tar"
        python3 -I -c 'import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("create table admins (name, name_en, admin_level)")
db.executemany("insert into admins values (?, ?, 2)", [(n, n) for n in ("DE", "NL", "BE", "LU")])
db.commit()' "$out/admins.sqlite"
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

function buildRouting(env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(
      "bash",
      [join(root, "scripts/data/build-routing.sh")],
      {
        env: { PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, SWAP: "0", ...env },
        timeout: 30_000,
      },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

describe("build-routing.sh with SWAP=0", () => {
  it("exits 0 after a successful build and leaves the live graph alone", async () => {
    const r = await buildRouting();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("graph built in");
    expect(readFileSync(join(root, "data/valhalla-next/valhalla_tiles.tar"), "utf8")).toBe(
      "tiles\n",
    );
    expect(readFileSync(join(root, "data/valhalla/valhalla_tiles.tar"), "utf8")).toBe("live graph");
    expect(calls()).not.toContain("docker compose");
  });

  it("fails when the graph build fails", async () => {
    const r = await buildRouting({ STUB_BUILD_EXIT: "137" });
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toContain("routing graph build failed (exit 137)");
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

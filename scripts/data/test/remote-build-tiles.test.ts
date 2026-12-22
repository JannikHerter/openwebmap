// scripts/data/remote-build.sh with TILES_ON=serve: the serve host downloads the basemap, the
// world overview and the terrain itself (tiles phase), builds the road shields' tiles from the
// basemap (build-shields.sh), and swap-staged.sh renames them into data/tiles. Runs against a
// stub ssh (the "serve host" is a temporary home directory on this machine), a stub pmtiles
// (writes what it was asked for), a stub docker (the shield builder's container) and a stub
// curl (the build list).
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = resolve(import.meta.dirname, "..");
/** The region's box, as regions.sh has it. */
const TILES_BBOX = /^TILES_BBOX="([^"]+)"/m.exec(
  readFileSync(join(SCRIPTS, "regions.sh"), "utf8"),
)?.[1];

let root = "";
const serveData = () => join(root, "serve/openwebmap/data");
const tile = (name: string) => {
  const f = join(serveData(), "tiles", name);
  return existsSync(f) ? readFileSync(f, "utf8").trim() : undefined;
};
const pmtilesCalls = () => {
  const f = join(root, "pmtiles.log");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};
const stub = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/bash\n${body}`);
  chmodSync(path, 0o755);
};
const daysAgo = (path: string, days: number) => {
  const t = Date.now() / 1000 - days * 86400;
  utimesSync(path, t, t);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-remote-tiles-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  mkdirSync(join(root, "build/data/tiles"), { recursive: true });
  for (const d of ["tiles", "bin", "assets"]) mkdirSync(join(serveData(), d), { recursive: true });
  // ssh [options] host command…: the command runs in the serve host's home
  stub(
    join(bin, "fake-ssh"),
    `while [[ $# -gt 0 && $1 == -* ]]; do case $1 in -o|-i|-p) shift 2 ;; *) shift ;; esac; done
shift
export HOME="${join(root, "serve")}"
cd "$HOME" && exec bash -c "$*"
`,
  );
  stub(
    join(serveData(), "bin/pmtiles"),
    `echo "pmtiles $*" >>"${join(root, "pmtiles.log")}"
case "$1 $*" in
  *--dry-run*) echo "Extract transferred 2.0 MB (overfetch 0.05) for an archive size of 2.0 MB" ;;
  extract*) echo "new from $2" >"$3" ;;
  convert*) echo "converted $(basename "$2")" >"$3" ;;
  show*) echo "version 4.4.0" ;;
esac
`,
  );
  stub(join(bin, "curl"), `echo '[{"key":"20261208.pmtiles","version":"4.4.0"}]'`);
  stub(join(bin, "docker"), `echo "docker $*" >>"${join(root, "docker.log")}"`);
  // The serve host gives live services priority. At nice 19 even the stub downloads can
  // starve on a busy test machine. Keep the command and its exit status at normal priority.
  stub(join(bin, "nice"), '[[ $1 == -n && $2 == 19 ]] || exit 1; shift 2; exec "$@"');
  for (const f of ["basemap", "shields", "world-low", "terrain", "overlays"]) {
    writeFileSync(join(serveData(), `tiles/${f}.pmtiles`), `old ${f}\n`);
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(
  script: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(
      "bash",
      [join(SCRIPTS, script), ...args],
      {
        env: {
          PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
          HOME: root,
          SSH: "fake-ssh",
          BUILD_DIR: join(root, "build"),
          DISK_MARGIN_GB: "0",
          POLL_S: "0.1",
          ...env,
        },
        timeout: 60_000,
      },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}
const remoteBuild = (env: Record<string, string> = {}, phases: string[] = []) =>
  run("remote-build.sh", ["local", "serve-box", ...phases], { STEPS: "tiles terrain", ...env });

describe("remote-build.sh, TILES_ON=serve", () => {
  it("publishes the full junction files and complete, ordered cells, including empty ones", async () => {
    const dir = join(root, "build/data/tiles");
    // Just inside and outside 65 km north of the cell centre, then two equally near 7s.
    const rows = [
      [5.25, 52.83455, "12"],
      [5.25, 52.83457, "23"],
      [5.375, 52.25, "007"],
      [5.125, 52.25, "7"],
    ];
    writeFileSync(join(dir, "junctions-cycling.json"), JSON.stringify(rows));
    writeFileSync(join(dir, "junctions-hiking.json"), "[]");
    execFileSync(process.execPath, [
      join(SCRIPTS, "junction-tiles.ts"),
      dir,
      "5.25,52.25,5.5,52.25",
    ]);
    writeFileSync(join(dir, "junctions/unfinished.json.tmp"), "partial");
    const r = await remoteBuild({ STEPS: "overlays" }, ["fetch"]);
    expect(r.code, r.out).toBe(0);
    expect(tile("junctions-cycling.json")).toBe(JSON.stringify(rows));
    expect(tile("junctions-hiking.json")).toBe("[]");
    expect(JSON.parse(tile("junctions/cycling-10-104.json") ?? "null")).toEqual({
      tile: "cycling-10-104",
      radiusM: 65_000,
      junctions: [rows[0], rows[2], rows[3]],
    });
    expect(JSON.parse(tile("junctions/hiking-11-104.json") ?? "null")?.junctions).toEqual([]);
    expect(tile("junctions/unfinished.json.tmp")).toBeUndefined();

    // the next build has no cells: the served ones, now older than the full files, go
    rmSync(join(dir, "junctions"), { recursive: true });
    const next = JSON.stringify([...rows, [5.3, 52.3, "31"]]);
    writeFileSync(join(dir, "junctions-cycling.json"), next);
    writeFileSync(join(dir, "junctions-hiking.json"), "[]");
    // a day later: rsync takes a file of the same size and second for the same file
    for (const f of ["junctions-cycling.json", "junctions-hiking.json"]) daysAgo(join(dir, f), -1);
    const without = await remoteBuild({ STEPS: "overlays" }, ["fetch"]);
    expect(without.code, without.out).toBe(0);
    expect(tile("junctions-cycling.json")).toBe(next);
    expect(readdirSync(join(serveData(), "tiles/junctions"))).toEqual([]);
  });

  it("publishes the zones' Brotli copy, but never keeps one of other zones", async () => {
    const dir = join(root, "build/data/tiles");
    writeFileSync(join(dir, "lez.geojson"), "zones");
    writeFileSync(join(dir, "lez.geojson.br"), "copy");
    const r = await remoteBuild({ STEPS: "overlays" }, ["fetch"]);
    expect(r.code, r.out).toBe(0);
    expect([tile("lez.geojson"), tile("lez.geojson.br")]).toEqual(["zones", "copy"]);

    // a build host without the copy, its zones older than the served ones: rsync replaces them
    rmSync(join(dir, "lez.geojson.br"));
    writeFileSync(join(dir, "lez.geojson"), "other zones");
    daysAgo(join(dir, "lez.geojson"), 10);
    const without = await remoteBuild({ STEPS: "overlays" }, ["fetch"]);
    expect(without.code, without.out).toBe(0);
    expect([tile("lez.geojson"), tile("lez.geojson.br")]).toEqual(["other zones", undefined]);
  });

  it("downloads the basemap, world overview and terrain on the serve host and renames them in", async () => {
    daysAgo(join(serveData(), "tiles/terrain.pmtiles"), 100);
    // a request that is being served keeps its file: a rename, not an overwrite
    const open = openSync(join(serveData(), "tiles/basemap.pmtiles"), "r");
    const r = await remoteBuild();
    expect(r.code, r.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe("new from https://build.protomaps.com/20261208.pmtiles");
    expect(tile("world-low.pmtiles")).toBe("new from https://build.protomaps.com/20261208.pmtiles");
    expect(tile("terrain.pmtiles")).toBe("new from https://download.mapterhorn.com/planet.pmtiles");
    expect(tile("overlays.pmtiles")).toBe("old overlays");
    // the road shields from the new basemap, by the builder sent along, in a Node container
    expect(tile("shields.pmtiles")).toBe("converted shields.mbtiles");
    const docker = readFileSync(join(root, "docker.log"), "utf8");
    expect(docker).toMatch(
      /-v \S+\/tiles\/\.next\/basemap\.pmtiles\.tmp:\/in\/basemap\.pmtiles:ro/,
    );
    expect(docker).toMatch(
      /-v \S+\/build-shield-tiles\.bundle\.mjs:\/owm\/build-shield-tiles\.mjs:ro/,
    );
    const buf = Buffer.alloc(64);
    expect(buf.toString("utf8", 0, readSync(open, buf))).toBe("old basemap\n");
    closeSync(open);
    expect(
      readdirSync(join(serveData(), "tiles/.next")).filter((f) => f.endsWith(".pmtiles")),
    ).toEqual([]);
    // the region of this checkout, sent along
    expect(pmtilesCalls()).toContain(`basemap.pmtiles.tmp --bbox=${TILES_BBOX}`);
    // the fetch leaves them out (the build host's would be old)
    expect(r.out).not.toContain("include=basemap.pmtiles");
  });

  it("runs the tiles job again at the fetch when it failed", async () => {
    stub(join(root, "bin/curl"), "exit 22");
    const failed = await remoteBuild({}, ["tiles"]);
    expect(failed.code).not.toBe(0);
    stub(join(root, "bin/curl"), `echo '[{"key":"20261208.pmtiles","version":"4.4.0"}]'`);
    const r = await remoteBuild({}, ["fetch", "swap"]);
    expect(r.code, r.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe("new from https://build.protomaps.com/20261208.pmtiles");
  });

  it("keeps a served terrain younger than 90 days and reuses only its own stage", async () => {
    expect((await remoteBuild({}, ["tiles"])).code).toBe(0);
    expect(pmtilesCalls()).not.toContain("mapterhorn");
    writeFileSync(join(root, "pmtiles.log"), "");
    // the same request again (fetch runs the job once more): nothing downloaded
    const again = await remoteBuild({}, ["tiles"]);
    expect(again.code, again.out).toBe(0);
    expect(pmtilesCalls()).toBe("");
    // another request (here other terrain settings): the stage is made again
    const other = await remoteBuild({ TERRAIN_MAXZOOM: "11" }, ["tiles"]);
    expect(other.code, other.out).toBe(0);
    expect(pmtilesCalls()).toContain("basemap.pmtiles.tmp");
    expect(tile("terrain.pmtiles")).toBe("old terrain");
  });

  it("swaps only its own stage in, and a second swap is a no-op", async () => {
    expect((await remoteBuild({}, ["tiles"])).code).toBe(0);
    const foreign = await remoteBuild({ STEPS: "tiles" }, ["swap"]);
    expect(foreign.code).not.toBe(0);
    expect(foreign.out).toContain("staged for another request");
    expect(tile("basemap.pmtiles")).toBe("old basemap");
    const r = await remoteBuild({}, ["swap"]);
    expect(r.code, r.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe("new from https://build.protomaps.com/20261208.pmtiles");
    // e.g. after the routing check failed: the tiles are already in place
    const again = await remoteBuild({}, ["swap"]);
    expect(again.code, again.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe("new from https://build.protomaps.com/20261208.pmtiles");
  });

  it("refuses to start the download without room for it", async () => {
    const r = await remoteBuild({ DISK_MARGIN_GB: "1000000" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not enough disk for it");
    // only the dry run that measured the extract
    expect(pmtilesCalls()).not.toMatch(/extract(?!.*--dry-run)/);
    expect(tile("basemap.pmtiles")).toBe("old basemap");
  });

  it("doesn't swap a download that didn't finish, nor anything after it", async () => {
    mkdirSync(join(serveData(), "tiles/.next"));
    writeFileSync(join(serveData(), "tiles/.next/basemap.pmtiles"), "half\n");
    const r = await run("swap-staged.sh", [
      join(root, "serve/openwebmap"),
      "staged-tiles",
      "search",
    ]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("didn't finish");
    expect(r.out).not.toContain("no staged data/");
    expect(tile("basemap.pmtiles")).toBe("old basemap");
  });

  it("a dry run passes with last month's stage on the box (another request)", async () => {
    expect((await remoteBuild({ STEPS: "tiles" }, ["tiles", "swap"])).code).toBe(0);
    const r = await remoteBuild({ DRY_RUN: "1" }, ["swap"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("the tiles phase would stage");
  });

  it("changes nothing in a dry run", async () => {
    const r = await remoteBuild({ DRY_RUN: "1" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("detached job tiles on serve");
    expect(pmtilesCalls()).toBe("");
    expect(existsSync(join(serveData(), "tiles/.next"))).toBe(false);
  });

  it("TILES_ON=build: no tiles phase, the fetch brings the build host's basemap as before", async () => {
    const r = await remoteBuild({ TILES_ON: "build", DRY_RUN: "1" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("tiles: nothing for the serve host to download");
    expect(r.out).toContain("--include=basemap.pmtiles");
    expect(r.out).toContain("STEPS: tiles terrain");
    // and a stage left by an earlier TILES_ON=serve run is not swapped over the fetched files
    expect(r.out).not.toContain("staged-tiles");
  });

  it("refuses TILES_REGION, which isn't sent to the serve host", async () => {
    const r = await remoteBuild({ TILES_REGION: join(root, "region.geojson"), DRY_RUN: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("use TILES_ON=build");
  });
});

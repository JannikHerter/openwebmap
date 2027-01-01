// scripts/data/remote-build.sh with TILES_ON=serve: the serve host downloads the basemap, the
// world overview and the terrain itself (tiles phase), builds the road shields' tiles from the
// basemap (build-shields.sh), and swap-staged.sh renames them into data/tiles. Runs against a
// stub ssh (the "serve host" is a temporary home directory on this machine), a stub pmtiles
// (writes what it was asked for), a stub docker (the shield builder's and the converter's container) and a stub
// curl (the build list).
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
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
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NODE_BUNDLES_ONCE, remoteBuildScript } from "./bundle-once.ts";

const SCRIPTS = resolve(import.meta.dirname, "..");
const remoteScript = remoteBuildScript("tiles");
/** The region's boxes, as regions.sh has them: the large one, then the islands. */
const boxes = execFileSync(
  "bash",
  ["-ec", 'source "$1"; echo "$TILES_BOXES"', "bash", join(SCRIPTS, "regions.sh")],
  { encoding: "utf8" },
)
  .trim()
  .split(";")
  .map((box) => box.split(",").map(Number));
const bounds = boxes[0] ?? [];
/** What an archive's header says: one box around all of them. */
const around = [0, 1, 2, 3].map((i) =>
  (i < 2 ? Math.min : Math.max)(...boxes.map((box) => box[i] ?? 0)),
);

/** What the converter writes into an archive: what it was cut to and where the deep tiles are whole. */
const cutFor = JSON.stringify({
  "owm:coarser_tiles": `10:${boxes.join(";")}`,
  "owm:boxes": boxes.join(";"),
});

// A PMTiles v3 WebP header and enough payload to test truncation.
function archive(payload: string, area = around, max = 12, metadata = "") {
  const b = Buffer.alloc(127);
  const meta = metadata ? gzipSync(metadata) : Buffer.alloc(0);
  b.write("PMTiles\x03");
  b.writeBigUInt64LE(127n + BigInt(Buffer.byteLength(payload)), 24);
  b.writeBigUInt64LE(BigInt(meta.length), 32);
  b[97] = 2;
  b.writeBigUInt64LE(127n, 56);
  b.writeBigUInt64LE(BigInt(Buffer.byteLength(payload)), 64);
  b[99] = 4;
  b[101] = max;
  for (const [i, value] of area.entries()) b.writeInt32LE(Math.round(value * 1e7), 102 + 4 * i);
  return Buffer.concat([b, Buffer.from(payload), meta]);
}

const NEW_BASEMAP = "slim new from https://build.protomaps.com/20261208.pmtiles";

let root = "";
const serveData = () => join(root, "serve/openwebmap/data");
const tile = (name: string) => {
  const f = join(serveData(), "tiles", name);
  if (!existsSync(f)) return;
  const content = readFileSync(f);
  if (name !== "terrain.pmtiles") return content.toString("utf8").trim();
  // (only the tiles: the metadata comes after them)
  return content.toString("utf8", 127, Number(content.readBigUInt64LE(24))).trim();
};
/** curl: Protomaps' list of builds, and a web app that can show maps with tiles left out. */
const stubWeb = () =>
  stub(
    join(root, "bin/curl"),
    `case "$*" in *coarser-tile.txt*) printf owm:coarser ;;
*) echo '[{"key":"20261208.pmtiles","version":"4.4.0"}]' ;; esac`,
  );
const pmtilesCalls = () => {
  const f = join(root, "pmtiles.log");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};
/**
 * Every extract, the dry runs too, and the shields' packing has the settings that keep it within
 * the update's 2 GB, and convert's temporary file isn't in /tmp, which can be memory.
 */
const expectLittleMemory = () => {
  const calls = pmtilesCalls().match(/^pmtiles (extract|convert|verify) .*/gm) ?? [];
  expect(calls.some((call) => call.includes("--dry-run"))).toBe(true);
  expect(calls.filter((call) => !call.endsWith(" GOGC=50 GOMEMLIMIT=1500MiB"))).toEqual([]);
  const converts = calls.filter((call) => call.startsWith("pmtiles convert "));
  expect(converts).not.toEqual([]);
  const scratch = / (\S+\/shields\.mbtiles) \S+ --tmpdir=\1\.convert /;
  expect(converts.filter((call) => !scratch.test(call))).toEqual([]);
};
/** `docker run` of the shields' builder leaves an MBTiles file. */
const SHIELDS_BUILDER = `if [[ "$*" =~ \\ -v\\ ([^\\ ]+):/out\\ .*\\ /out/shields\\.mbtiles ]]; then echo tiles >"\${BASH_REMATCH[1]}/shields.mbtiles"; exit; fi`;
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
    `echo "pmtiles $*\${GOGC:+ GOGC=$GOGC}\${GOMEMLIMIT:+ GOMEMLIMIT=$GOMEMLIMIT}" >>"${join(root, "pmtiles.log")}"
case "$1 $*" in
  *--dry-run*) echo "Extract transferred 2.0 MB (overfetch 0.05) for an archive size of 2.0 MB" ;;
  *mapterhorn*) cp "${join(root, "terrain.next")}" "$3" ;;
  extract*) echo "new from $2" >"$3" ;;
  convert*) echo "converted $(basename "$2")" >"$3"
    [[ -z $(ls -A "\${4#--tmpdir=}") ]] || exit 1
    : >"\${4#--tmpdir=}/pmtiles123"; [[ ! -e "${root}/convert.fails" ]] || exit "$(cat "${root}/convert.fails")" ;;
  verify*) [[ ! -e "${root}/verify.fails" ]] || exit 1 ;;
  show*) echo "version 4.4.0" ;;
esac
`,
  );
  stub(join(bin, "curl"), `echo '[{"key":"20261208.pmtiles","version":"4.4.0"}]'`);
  // The containers: the shields' builder leaves an MBTiles file, the converter's output says what it was made from. It fails while <command>.fails is there.
  stub(
    join(bin, "docker"),
    `echo "docker $*" >>"${join(root, "docker.log")}"
${SHIELDS_BUILDER}
[[ $1 == run && "$*" =~ \\ (slim|terrain)\\ (/in/|https:) ]] || exit 0
[[ ! -e "${root}/\${BASH_REMATCH[1]}.fails" ]] || exit 137
while [[ $# -gt 0 ]]; do case $1 in -v) case $2 in
  *:/in:ro) in=\${2%%:*} ;; *:/out) out=\${2%%:*} ;; esac ;;
  slim) from=$2 to=$3 ;;
  terrain) from=$2 to=$3 ;; esac; shift; done
if [[ $from == https:* ]]; then echo "slim new from $from"; else sed "s/new from/CONV-FRM/" "$in/\${from#/in/}"; fi >"$out/\${to#/out/}"`,
  );
  mkdirSync(join(serveData(), "../infra"));
  writeFileSync(
    join(serveData(), "../infra/.env"),
    "OWM_IMAGES=registry.example/owm\nOWM_VERSION=abc\n",
  );
  stub(join(bin, "node"), NODE_BUNDLES_ONCE);
  // The serve host gives live services priority. At nice 19 even the stub downloads can
  // starve on a busy test machine. Keep the command and its exit status at normal priority.
  stub(join(bin, "nice"), '[[ $1 == -n && $2 == 19 ]] || exit 1; shift 2; exec "$@"');
  writeFileSync(
    join(serveData(), "tiles/terrain.pmtiles"),
    archive("old terrain", around, 12, cutFor),
  );
  writeFileSync(
    join(root, "terrain.next"),
    archive("new from https://download.mapterhorn.com/planet.pmtiles"),
  );
  for (const f of ["basemap", "shields", "world-low", "overlays"]) {
    writeFileSync(join(serveData(), `tiles/${f}.pmtiles`), `old ${f}\n`);
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(
  script: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; out: string }> {
  return new Promise((done, reject) => {
    execFile(
      "bash",
      [resolve(SCRIPTS, script), ...args],
      {
        env: {
          PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
          HOME: root,
          SSH: "fake-ssh",
          // the whole map, whichever countries are served ("with a country at the edge" has the other)
          COARSE_AROUND: "",
          BUILD_DIR: join(root, "build"),
          DISK_MARGIN_GB: "0",
          POLL_S: "0.1",
          ...env,
        },
        timeout: 60_000,
      },
      (err, stdout, stderr) => {
        // A timeout must not count as an expected nonzero exit.
        if (err?.killed) return reject(err);
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr });
      },
    );
  });
}
const remoteBuild = (env: Record<string, string> = {}, phases: string[] = []) =>
  run(remoteScript(), ["local", "serve-box", ...phases], { STEPS: "tiles terrain", ...env });

// What the overlays step always writes, next to the optional junction cells.
const OVERLAYS = [
  "overlays.pmtiles",
  "pois.pmtiles",
  "boundaries.pmtiles",
  "transit.pmtiles",
  "junctions-cycling.json",
  "junctions-hiking.json",
  "carparks.json",
  "subway-entrances.json",
  "hiking-routes.json",
];

describe("remote-build.sh, TILES_ON=serve", () => {
  it.each(["0", "1"])(
    "publishes the full junction files and complete, ordered cells (UPDATE_SERIAL=%s)",
    async (UPDATE_SERIAL) => {
      const env = { STEPS: "overlays", UPDATE_SERIAL };
      const dir = join(root, "build/data/tiles");
      for (const name of OVERLAYS) writeFileSync(join(dir, name), "complete");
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
      const r = await remoteBuild(env, ["fetch"]);
      expect(r.code, r.out).toBe(0);
      if (UPDATE_SERIAL === "1") {
        expect(tile("overlays.pmtiles")).toBe("old overlays");
        expect(tile("junctions/cycling-10-104.json")).toBeUndefined();
        // a retry finds the cells in place
        const swapped = await remoteBuild(env, ["swap", "swap"]);
        expect(swapped.code, swapped.out).toBe(0);
      }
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
      for (const f of ["junctions-cycling.json", "junctions-hiking.json"]) {
        daysAgo(join(dir, f), -1);
      }
      const without = await remoteBuild(env, ["fetch", "swap"]);
      expect(without.code, without.out).toBe(0);
      expect(tile("junctions-cycling.json")).toBe(next);
      expect(readdirSync(join(serveData(), "tiles/junctions"))).toEqual([]);
    },
  );

  it.each(["0", "1"])(
    "publishes the zones' Brotli copy, but never keeps one of other zones (UPDATE_SERIAL=%s)",
    async (UPDATE_SERIAL) => {
      const env = { STEPS: "download", UPDATE_SERIAL };
      const dir = join(root, "build/data/tiles");
      writeFileSync(join(dir, "lez.geojson"), "zones");
      writeFileSync(join(dir, "lez.geojson.br"), "copy");
      const r = await remoteBuild(env, ["fetch", "swap"]);
      expect(r.code, r.out).toBe(0);
      expect([tile("lez.geojson"), tile("lez.geojson.br")]).toEqual(["zones", "copy"]);

      // the copy of an upload that never went live
      writeFileSync(join(dir, "lez.geojson.br"), "abandoned");
      if (UPDATE_SERIAL === "1") expect((await remoteBuild(env, ["fetch"])).code).toBe(0);

      // a build host without the copy, its zones older than the served ones: rsync replaces them
      rmSync(join(dir, "lez.geojson.br"));
      writeFileSync(join(dir, "lez.geojson"), "other zones");
      daysAgo(join(dir, "lez.geojson"), 10);
      const without = await remoteBuild(env, ["fetch", "swap"]);
      expect(without.code, without.out).toBe(0);
      expect([tile("lez.geojson"), tile("lez.geojson.br")]).toEqual(["other zones", undefined]);
    },
  );

  it("downloads the basemap, world overview and terrain on the serve host and renames them in", async () => {
    daysAgo(join(serveData(), "tiles/terrain.pmtiles"), 100);
    // a request that is being served keeps its file: a rename, not an overwrite
    const open = openSync(join(serveData(), "tiles/basemap.pmtiles"), "r");
    const r = await remoteBuild();
    expect(r.code, r.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe(NEW_BASEMAP);
    expect(tile("world-low.pmtiles")).toBe("new from https://build.protomaps.com/20261208.pmtiles");
    expect(tile("terrain.pmtiles")).toBe("CONV-FRM https://download.mapterhorn.com/planet.pmtiles");
    // … and what the apps may show of it
    expect(JSON.parse(tile("region.json") ?? "null")).toMatchObject({
      version: "20261208",
      bounds,
      islands: boxes.slice(1),
    });
    expect(tile("overlays.pmtiles")).toBe("old overlays");
    // the road shields from the new basemap, by the builder sent along, in a Node container
    expect(tile("shields.pmtiles")).toBe("converted shields.mbtiles");
    const docker = readFileSync(join(root, "docker.log"), "utf8");
    expect(docker).toMatch(
      /-v \S+\/tiles\/\.next\/basemap\.slim\.pmtiles:\/in\/basemap\.pmtiles:ro/,
    );
    expect(docker).toMatch(
      /-v \S+\/build-shield-tiles\.bundle\.mjs:\/owm\/build-shield-tiles\.mjs:ro/,
    );
    // made smaller by the served version's tool and this checkout's rules, sent along
    expect(docker).toMatch(
      /-v \S+\/tile-scripts\/apps\/tiles\/keep\.json:\/keep\.json:ro .*registry\.example\/owm\/tiles:abc slim /,
    );
    const buf = Buffer.alloc(64);
    expect(buf.toString("utf8", 0, readSync(open, buf))).toBe("old basemap\n");
    closeSync(open);
    expect(
      readdirSync(join(serveData(), "tiles/.next")).filter((f) => f.endsWith(".pmtiles")),
    ).toEqual([]);
    // the region of this checkout, sent along
    const outline = join(serveData(), "bin/tiles-area.geojson");
    expect(pmtilesCalls()).toContain(`basemap.pmtiles.tmp --region=${outline}`);
    const { type, coordinates } = JSON.parse(readFileSync(outline, "utf8"));
    expect(type).toBe("MultiPolygon");
    expect(
      coordinates.map(([ring]: number[][][]) => [...(ring?.[0] ?? []), ...(ring?.[2] ?? [])]),
    ).toEqual(boxes);
    expectLittleMemory();
    // the fetch leaves them out (the build host's would be old)
    expect(r.out).not.toContain("include=basemap.pmtiles");
  });

  it("converts the terrain with the served version's converter and goes on after a failure", async () => {
    writeFileSync(join(root, "terrain.fails"), "");
    const env = { STEPS: "terrain", FORCE: "1" };
    expect((await remoteBuild(env, ["tiles"])).code).not.toBe(0);
    expect(tile("terrain.pmtiles")).toBe("old terrain");
    writeFileSync(join(root, "pmtiles.log"), "");
    rmSync(join(root, "terrain.fails"));
    const r = await remoteBuild(env, ["tiles", "swap"]);
    expect(r.code, r.out).toBe(0);
    expect(pmtilesCalls()).not.toContain("mapterhorn");
    expect(tile("terrain.pmtiles")).toMatch(/^CONV-FRM/);
    const converted = readFileSync(join(root, "docker.log"), "utf8").match(
      /registry\.example\/owm\/tiles:abc terrain \/in\/terrain-raw-\d+\.pmtiles \/out\/terrain\.pmtiles\.tmp \d+ (\S+)/,
    );
    // it notes what the archive was cut to: the header has only the box around the islands and all
    const noted = converted?.[1]?.split(";").map((b) => b.split(",").map(Number));
    expect(noted).toEqual(boxes);
    expect(readdirSync(join(serveData(), "tiles/.next")).filter((f) => !f.startsWith("."))).toEqual(
      [],
    );
  });

  describe("with a country at the edge", () => {
    const env = { OWM_COUNTRIES: "de tr", COARSE_AROUND: "tr" };
    const box = [5.8, 35.8, 44.9, 55.1];
    const rule = "10:5.8,47.2,15.1,55.1;25.1,35.3,45.4,42.7";
    /** What the web app that runs answers: older ones have no such file, or answer with the app. */
    const webApp = (answer: string) =>
      stub(
        join(root, "bin/curl"),
        `case "$*" in *coarser-tile.txt*) ${answer} ;;
*) echo '[{"key":"20261208.pmtiles","version":"4.4.0"}]' ;; esac`,
      );
    const converted = () =>
      existsSync(join(root, "docker.log"))
        ? [
            ...readFileSync(join(root, "docker.log"), "utf8").matchAll(
              /tiles:abc (?:--coarse-outside=(\S+) )?(slim|terrain) /g,
            ),
          ].map((m) => `${m[2]} ${m[1] ?? "whole"}`)
        : [];

    // Four successive builds can take over a minute on a busy host.
    it("leaves tiles out once the web app that runs can show that", async () => {
      writeFileSync(join(root, "terrain.next"), archive("new from mapterhorn", box));
      // (the one in service: from before that country)
      const live = join(serveData(), "tiles/terrain.pmtiles");
      writeFileSync(live, archive("old terrain", [5.8, 47.2, 15.1, 55.1]));
      for (const old of ["exit 22", "echo '<!doctype html>'"]) {
        webApp(old);
        const r = await remoteBuild(env, ["tiles"]);
        expect(r.code).not.toBe(0);
        expect(r.out).toContain("can't show a map with tiles left out");
        expect(converted()).toEqual([]);
      }
      // the way out: the whole map
      expect((await remoteBuild({ ...env, COARSE_AROUND: "" }, ["tiles"])).code).toBe(0);
      expect(converted()).toEqual(["slim whole", "terrain whole"]);
      rmSync(join(root, "docker.log"));

      webApp("printf owm:coarser");
      const r = await remoteBuild(env, ["tiles"]);
      expect(r.code, r.out).toBe(0);
      expect(converted()).toEqual([`slim ${rule}`, `terrain ${rule}`]);
    }, 120_000);

    it("doesn't put them into service in front of an older web app", async () => {
      const next = join(serveData(), "tiles/.next");
      mkdirSync(next);
      const meta = `{"owm:coarser_tiles":"${rule}"}`;
      writeFileSync(join(next, "terrain.pmtiles"), archive("coarse", box, 12, meta));
      writeFileSync(join(next, "basemap.pmtiles"), archive("whole", box, 15, "{}"));
      const list = ["basemap.pmtiles", "terrain.pmtiles"].map((f) => {
        const { ino, size } = statSync(join(next, f));
        return `${f} ${ino} ${size}\n`;
      });
      writeFileSync(join(next, ".done"), list.join(""));
      const swap = () => run("swap-staged.sh", [join(serveData(), ".."), "staged-tiles"]);
      webApp("exit 7");
      const refused = await swap();
      expect(refused.code).not.toBe(0);
      expect(refused.out).toContain("deploy a newer version first");
      expect(tile("basemap.pmtiles")).toBe("old basemap");
      expect(tile("terrain.pmtiles")).toBe("old terrain");
      webApp("printf owm:coarser");
      const r = await swap();
      expect(r.code, r.out).toBe(0);
      expect(tile("terrain.pmtiles")).toMatch(/^coarse/);
    });

    it("makes the terrain again when its tiles are left out elsewhere than wanted", async () => {
      const check = async (metadata: string, more = {}) => {
        const file = join(root, "checked.pmtiles");
        writeFileSync(file, archive("x", box, 12, metadata));
        return (await run("download-terrain.sh", ["--check", file], { ...env, ...more })).code;
      };
      expect(await check("{}")).toBe(0);
      // the box around Portugal and its islands: it doesn't say what was cut between them
      const around = { OWM_COUNTRIES: "pt", COARSE_AROUND: "" };
      const file = join(root, "checked.pmtiles");
      writeFileSync(file, archive("x", [-31.3, 30, -6.1, 42.3], 12, "{}"));
      const { code, out } = await run("download-terrain.sh", ["--check", file], {
        ...env,
        ...around,
      });
      expect(code).not.toBe(0);
      expect(out).toContain("doesn't say which areas it was cut for");
      // nor is a smaller box in that one sure to be there
      const part = { REGION_BBOX: "-20,35,-19,36", OWM_COUNTRIES: "", COARSE_AROUND: "" };
      const sea = await run("download-terrain.sh", ["--check", file], { ...env, ...part });
      expect(sea.code).not.toBe(0);
      expect(sea.out).toContain("doesn't say which areas it was cut for");
      expect(await check(`{"owm:coarser_tiles":"${rule}"}`)).toBe(0);
      expect(await check(`{"owm:coarser_tiles":"${rule}"}`, { COARSE_AROUND: "" })).not.toBe(0);
      expect(await check('{"owm:coarser_tiles":"10:1,2,3,4"}')).not.toBe(0);
      // back to the countries of before: all of theirs is whole
      expect(await check(`{"owm:coarser_tiles":"${rule}"}`, { OWM_COUNTRIES: "de" })).toBe(0);
      expect(await check(`{"owm:coarser_tiles":"${rule}"}`, { OWM_COUNTRIES: "de pl" })).not.toBe(
        0,
      );
    });

    it("takes the terrain with islands again only for what it was cut to", async () => {
      const cut = "-9.6,35.8,44.9,42.2;-31.3,36.9,-24.7,39.8;-17.3,30.0,-15.8,33.2";
      const whole =
        "-9.6,36.9,-6.1,42.2;25.1,35.3,45.4,42.7;-31.3,36.9,-24.7,39.8;-17.3,30.0,-15.8,33.2";
      const file = join(root, "checked.pmtiles");
      const notes = { "owm:coarser_tiles": `10:${whole}`, "owm:boxes": cut };
      writeFileSync(file, archive("x", [-31.3, 30, 44.9, 42.2], 12, JSON.stringify(notes)));
      const check = (more: Record<string, string>) =>
        run("download-terrain.sh", ["--check", file], { ...env, OWM_COUNTRIES: "pt tr", ...more });
      const same = await check({});
      expect(same.code, same.out).toBe(0);
      // back to the map without the islands: no download of the whole terrain
      const without = await check({ REGION_ISLANDS: "" });
      expect(without.code, without.out).toBe(0);
      // the rule's areas reach half a degree further than the archive (south of Turkey's box)
      const beyond = await check({ REGION_BBOX: "25.1,35.3,25.3,35.5" });
      expect(beyond.code).not.toBe(0);
      expect(beyond.out).toContain("does not cover");
      // between the islands and the mainland there is nothing, whatever the header says
      const sea = await check({ REGION_BBOX: "-20,37,-19,38" });
      expect(sea.code).not.toBe(0);
      expect(sea.out).toContain("does not cover");
    });
  });

  it("runs the tiles job again at the fetch when it failed", async () => {
    stub(join(root, "bin/curl"), "exit 22");
    const failed = await remoteBuild({}, ["tiles"]);
    expect(failed.code).not.toBe(0);
    stubWeb();
    const r = await remoteBuild({}, ["fetch", "swap"]);
    expect(r.code, r.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe(NEW_BASEMAP);
  });

  it("goes on with the same build after a cut, as long as Protomaps has it", async () => {
    const builds = (...days: string[]) =>
      stub(
        join(root, "bin/curl"),
        `echo '${JSON.stringify(days.map((d) => ({ key: `${d}.pmtiles`, version: "4.4.0" })))}'`,
      );
    writeFileSync(join(root, "slim.fails"), "");
    expect((await remoteBuild({ STEPS: "tiles" }, ["tiles"])).code).not.toBe(0);
    expect(tile(".next/basemap.pmtiles")).toBeUndefined();
    rmSync(join(root, "slim.fails"));
    builds("20261208", "20261209");
    const r = await remoteBuild({ STEPS: "tiles" }, ["tiles", "swap"]);
    expect(r.code, r.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe(NEW_BASEMAP);
    expect(tile("shields.pmtiles")).toBe("converted shields.mbtiles");
    expect(readdirSync(join(serveData(), "tiles/.next")).filter((f) => !f.startsWith("."))).toEqual(
      [],
    );
    // the whole basemap was never there
    expect(pmtilesCalls()).not.toMatch(/^pmtiles extract(?!.*--dry-run).*--(bbox|region)=/m);

    writeFileSync(join(root, "slim.fails"), "");
    expect((await remoteBuild({ STEPS: "tiles" }, ["tiles"])).code).not.toBe(0);
    rmSync(join(root, "slim.fails"));
    builds("20261210");
    const later = await remoteBuild({ STEPS: "tiles" }, ["tiles", "swap"]);
    expect(later.code, later.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe(NEW_BASEMAP.replace("20261208", "20261210"));
  });

  // Five successive builds can take over a minute on a busy host.
  it("packs the shields' tiles again after a run was killed there, without building them again", async () => {
    const built = () => {
      const log = readFileSync(join(root, "docker.log"), "utf8");
      return log.match(/^docker run .*\/out\/shields\.mbtiles/gm)?.length ?? 0;
    };
    const keptFiles = () => {
      const dir = join(serveData(), "tiles/.next/.shields-built");
      return existsSync(dir) ? readdirSync(dir).sort() : [];
    };
    const update = () => remoteBuild({ STEPS: "tiles" }, ["tiles"]);
    writeFileSync(join(root, "convert.fails"), "137");
    expect((await update()).code).not.toBe(0);
    expect(built()).toBe(1);
    expect(keptFiles()).toEqual(["from", "shields.mbtiles"]);
    // killed with the script around it, so that convert's file stayed: gone, and the tiles still there
    const scratch = join(serveData(), "tiles/.next/.shields-built/shields.mbtiles.convert");
    mkdirSync(scratch);
    writeFileSync(join(scratch, "pmtiles456"), "");
    expect((await update()).code).not.toBe(0);
    expect(built()).toBe(1);
    expect(keptFiles()).toEqual(["from", "shields.mbtiles"]);
    // kept tiles that can't be packed for another reason aren't tried for ever
    writeFileSync(join(root, "convert.fails"), "1");
    expect((await update()).code).not.toBe(0);
    expect(keptFiles()).toEqual([]);
    writeFileSync(join(root, "convert.fails"), "137");
    expect((await update()).code).not.toBe(0);
    expect(built()).toBe(2);
    // another basemap file: built from that one
    const slim = join(serveData(), "tiles/.next/basemap.slim.pmtiles");
    daysAgo(slim, 1);
    rmSync(join(root, "convert.fails"));
    const r = await update();
    expect(r.code, r.out).toBe(0);
    expect(built()).toBe(3);
    expect(keptFiles()).toEqual([]);
    expect(tile(".next/shields.pmtiles")).toBe("converted shields.mbtiles");
  }, 120_000);

  it("drops the shields' built tiles with their basemap, and builds them once at a time", async () => {
    const next = join(serveData(), "tiles/.next");
    writeFileSync(join(root, "convert.fails"), "137");
    expect((await remoteBuild({ STEPS: "tiles" }, ["tiles"])).code).not.toBe(0);
    expect(existsSync(join(next, ".shields-built"))).toBe(true);
    // another request, whose basemap doesn't come: the stage has nothing of the old one
    writeFileSync(join(root, "slim.fails"), "");
    const other = { STEPS: "tiles", TERRAIN_MAXZOOM: "11" };
    /** Somebody else builds there. */
    const whileLocked = async (message: string) => {
      const holder = spawn("flock", [next, "sh", "-c", "echo locked; cat"]);
      try {
        await once(holder.stdout, "data");
        const r = await remoteBuild(other, ["tiles"]);
        expect(r.code).not.toBe(0);
        expect(r.out).toContain(message);
      } finally {
        holder.stdin.end();
        await once(holder, "exit");
      }
    };
    await whileLocked("a build of the road shields is running");
    expect(existsSync(join(next, ".shields-built/shields.mbtiles"))).toBe(true);
    expect((await remoteBuild(other, ["tiles"])).code).not.toBe(0);
    expect(existsSync(join(next, ".shields-built"))).toBe(false);
    rmSync(join(root, "slim.fails"));
    rmSync(join(root, "convert.fails"));
    await whileLocked("another build of the road shields is running");
    // a basemap that fails its check takes them along
    writeFileSync(join(root, "convert.fails"), "137");
    expect((await remoteBuild(other, ["tiles"])).code).not.toBe(0);
    expect(existsSync(join(next, ".shields-built"))).toBe(true);
    writeFileSync(join(root, "verify.fails"), "");
    // (not while somebody packs them: then both stay)
    await whileLocked("a build of the road shields is running");
    expect(readdirSync(next).filter((f) => /slim\.pmtiles$|shields-built/.test(f)).length).toBe(2);
    expect((await remoteBuild(other, ["tiles"])).code).not.toBe(0);
    expect(readdirSync(next).filter((f) => /slim\.pmtiles$|shields-built/.test(f))).toEqual([]);
    rmSync(join(root, "verify.fails"));
    rmSync(join(root, "convert.fails"));
    const r = await remoteBuild(other, ["tiles"]);
    expect(r.code, r.out).toBe(0);
  });

  it("says before the download that the served version has no tool to make it smaller", async () => {
    stub(join(root, "bin/docker"), `${SHIELDS_BUILDER}\n[[ "$*" != *tiles:abc* ]]`);
    const r = await remoteBuild({ STEPS: "tiles" }, ["tiles"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("deploy a version that has it first");
    expect(pmtilesCalls()).not.toContain("extract");
    // the whole one needs no tool
    const whole = await remoteBuild({ STEPS: "tiles", SLIM_BASEMAP: "0" }, ["tiles", "swap"]);
    expect(whole.code, whole.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe(NEW_BASEMAP.replace("slim ", ""));
    expectLittleMemory();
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

  it("replaces fresh terrain when the region grew, even if an old stage exists", async () => {
    const smaller = archive("before expansion", [2.5, 47.2, 15.1, 55.1]);
    writeFileSync(join(serveData(), "tiles/terrain.pmtiles"), smaller);
    // (a version without the converter: the extract is used as it is)
    rmSync(join(serveData(), "../infra/.env"));
    const args = { STEPS: "terrain" };
    const first = await remoteBuild(args, ["tiles"]);
    expect(first.code, first.out).toBe(0);
    expect(pmtilesCalls()).toContain("mapterhorn");
    writeFileSync(join(serveData(), "tiles/.next/terrain.pmtiles"), smaller);
    writeFileSync(join(root, "pmtiles.log"), "");
    const again = await remoteBuild(args, ["tiles", "swap"]);
    expect(again.code, again.out).toBe(0);
    expect(pmtilesCalls()).toContain("mapterhorn");
    expect(tile("terrain.pmtiles")).toMatch(/^new from/);
  });

  it("notes no boxes in a terrain that was cut to an outline", async () => {
    const outline = join(root, "outline.geojson");
    writeFileSync(outline, "{}");
    const env = {
      OWM_DATA: serveData(),
      FORCE: "1",
      TILES_IMAGE: "registry.example/owm/tiles:abc",
    };
    const args = async (more = {}) => {
      rmSync(join(root, "docker.log"), { force: true });
      const r = await run("download-terrain.sh", [], { ...env, ...more });
      expect(r.code, r.out).toBe(0);
      const log = readFileSync(join(root, "docker.log"), "utf8");
      return log.match(/terrain\.pmtiles\.tmp \d+(.*)/)?.[1]?.trim();
    };
    expect(await args()).toMatch(/^-?\d.*;/);
    expect(await args({ TILES_REGION: outline })).toBe("");
  });

  it("says when Mapterhorn has a source our legal pages don't credit, and goes on", async () => {
    const known = JSON.parse(readFileSync(join(SCRIPTS, "terrain-sources.json"), "utf8"));
    const list = join(root, "attribution.json");
    stub(join(root, "bin/curl"), `cat "${list}"`);
    const env = { STEPS: "terrain", FORCE: "1" };
    writeFileSync(list, JSON.stringify(known));
    const same = await remoteBuild(env, ["tiles"]);
    expect(same.code, same.out).toBe(0);
    expect(same.out).toContain("Done:");
    expect(same.out).not.toMatch(/WARNING|could not compare/);
    const added = { ...known[0], source: "newland" };
    writeFileSync(list, JSON.stringify([...known, added]));
    const env2 = { OWM_DATA: serveData(), FORCE: "1" };
    const more = await run("download-terrain.sh", [], env2);
    expect(more.code, more.out).toBe(0);
    expect(more.out).toMatch(/WARNING.*: newland\n/);
    writeFileSync(list, "");
    const none = await run("download-terrain.sh", [], env2);
    expect(none.code, none.out).toBe(0);
    expect(none.out).toContain("could not compare");
  });

  it("keeps the previous file if an extract lacks detail or is truncated", async () => {
    const live = join(serveData(), "tiles/terrain.pmtiles");
    const previous = archive("z11", around, 11);
    writeFileSync(live, previous);
    writeFileSync(join(root, "terrain.next"), archive("cut off").subarray(0, 128));
    const env = { OWM_DATA: serveData() };
    const invalid = await run("download-terrain.sh", [], env);
    expect(invalid.code).not.toBe(0);
    expect(invalid.out).toContain("truncated");
    expect(readFileSync(live)).toEqual(previous);
    writeFileSync(join(root, "terrain.next"), archive("z12", around, 12, cutFor));
    const valid = await run("download-terrain.sh", [], env);
    expect(valid.code, valid.out).toBe(0);
    expect(tile("terrain.pmtiles")).toBe("z12");
    writeFileSync(join(root, "pmtiles.log"), "");
    expect((await run("download-terrain.sh", [], env)).code).toBe(0);
    expect(pmtilesCalls()).toBe("");
  });

  it("swaps only its own stage in, and a second swap is a no-op", async () => {
    stubWeb();
    expect((await remoteBuild({}, ["tiles"])).code).toBe(0);
    const foreign = await remoteBuild({ STEPS: "tiles" }, ["swap"]);
    expect(foreign.code).not.toBe(0);
    expect(foreign.out).toContain("staged for another request");
    expect(tile("basemap.pmtiles")).toBe("old basemap");
    const r = await remoteBuild({}, ["swap"]);
    expect(r.code, r.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe(NEW_BASEMAP);
    // e.g. after the routing check failed: the tiles are already in place
    const again = await remoteBuild({}, ["swap"]);
    expect(again.code, again.out).toBe(0);
    expect(tile("basemap.pmtiles")).toBe(NEW_BASEMAP);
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

  it("installs pmtiles for overlays on a fresh builder with tiles downloaded elsewhere", async () => {
    const data = join(root, "build/data");
    const tool = join(data, "bin/pmtiles");
    mkdirSync(join(data, "osm"));
    writeFileSync(join(data, "osm/admin-boundaries.osm.pbf"), "boundaries");
    stub(join(root, "pmtiles"), "echo ready");
    stub(
      join(root, "bin/curl"),
      `[[ "$*" == *"/go-pmtiles_"* ]] || exit 1
tar -cz - -C "${root}" pmtiles
exit "$CURL_EXIT"`,
    );
    // Stop before filtering the extract. The converter must be ready by then.
    stub(join(root, "bin/docker"), `[[ "$("${tool}")" == ready ]] && exit 42; exit 1`);
    const build = (status: string) =>
      run("build-overlays.sh", [], { OWM_DATA: data, CURL_EXIT: status });
    expect((await build("22")).code).not.toBe(0);
    expect(existsSync(tool)).toBe(false);
    expect((await build("0")).code).toBe(42);
    expect((await build("22")).code).toBe(42);
    expect(readdirSync(join(data, "bin"))).toEqual(["pmtiles"]);
    expect(readdirSync(join(data, "tiles"))).toEqual([]);
  });

  it("aborts a resumed upload with missing or empty archives before touching the old region", async () => {
    const src = join(root, "build/data/tiles");
    const sent = join(root, "uploaded");
    stub(join(root, "bin/rsync"), `touch "${sent}"`);
    for (const name of OVERLAYS) {
      if (name !== "pois.pmtiles") writeFileSync(join(src, name), "complete");
    }
    const upload = () => remoteBuild({ STEPS: "overlays" }, ["fetch"]);
    for (const missing of [true, false]) {
      if (!missing) writeFileSync(join(src, "pois.pmtiles"), "");
      const result = await upload();
      expect(result.code, result.out).not.toBe(0);
      expect(result.out).toContain("pois.pmtiles");
      expect(existsSync(sent)).toBe(false);
    }
    writeFileSync(join(src, "pois.pmtiles"), "complete");
    expect((await upload()).code).toBe(0);
    expect(existsSync(sent)).toBe(true);
  });

  it("TILES_ON=build: no tiles phase, the fetch brings the build host's basemap as before", async () => {
    const r = await remoteBuild({ TILES_ON: "build", DRY_RUN: "1" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("tiles: nothing for the serve host to download");
    expect(r.out).toContain("--include=basemap.pmtiles");
    expect(r.out).toContain("--include=terrain.pmtiles");
    expect(r.out).not.toContain("--include=overlays.pmtiles");
    expect(r.out).not.toContain("--include=lez.geojson");
    expect(r.out).toContain("STEPS: tiles terrain");
    // and a stage left by an earlier TILES_ON=serve run is not swapped over the fetched files
    expect(r.out).not.toContain("staged-tiles");
  });

  it("holds serial uploads for swap and distinguishes a missing file from a completed rename", async () => {
    const env = { UPDATE_SERIAL: "1", TILES_ON: "build", STEPS: "terrain" };
    const name = "terrain.pmtiles";
    writeFileSync(join(root, "build/data/tiles", name), archive("uploaded"));
    stub(
      join(root, "bin/rsync"),
      `set -eu
dest=\${!#}
cp "${root}/build/data/tiles/${name}" "\${dest#*:}"`,
    );
    const fetched = await remoteBuild(env, ["fetch"]);
    expect(fetched.code, fetched.out).toBe(0);
    expect(tile(name)).toBe("old terrain");
    const stage = join(serveData(), "tiles/.upload", name);
    rmSync(stage);
    const missing = await remoteBuild(env, ["swap"]);
    expect(missing.code).not.toBe(0);
    expect(missing.out).toContain("missing or changed staged tile");
    expect(tile(name)).toBe("old terrain");
    const retry = await remoteBuild(env, ["fetch", "swap", "swap"]);
    expect(retry.code, retry.out).toBe(0);
    expect(tile(name)).toBe("uploaded");
  });

  it("refuses TILES_REGION, which isn't sent to the serve host", async () => {
    const r = await remoteBuild({ TILES_REGION: join(root, "region.geojson"), DRY_RUN: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("use TILES_ON=build");
  });
});

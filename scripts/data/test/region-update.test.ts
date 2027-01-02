// scripts/data/region-update.sh: a generation from a release goes into service part by part,
// each only after its checks, and an interrupted or refused update can go on. The real script,
// region-release.py and swap-staged.sh, against an HTTP server that plays GitHub, a stub
// docker (compose says everything runs) and stub downloads, on a temporary data folder.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NORMAL_PRIORITY } from "./build-stubs.ts";

// a whole update is some fifty processes
vi.setConfig({ testTimeout: 180_000 });

const SCRIPTS = resolve(import.meta.dirname, "..");
const GENERATION = "data-20261223-1200";
const INPUTS = "belgium-latest.osm.pbf luxembourg-latest.osm.pbf";

let root = "";
let url = "";
let server: Server;
const data = (path = "") => join(root, "data", path);
const read = (path: string) => readFileSync(data(path), "utf8");
const log = () => (existsSync(join(root, "log")) ? readFileSync(join(root, "log"), "utf8") : "");
const write = (path: string, content: string) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), content);
};
const script = (path: string, body: string) => {
  write(path, `#!/bin/bash\n${body}`);
  chmodSync(join(root, path), 0o755);
};

const meta = (docs: number) =>
  JSON.stringify({ docs, housenumbers: 0, country_codes: ["be", "lu"] });

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const MTIME = Math.floor(Date.now() / 1000);
/** A tar header and the file, as region-release.py packs it. */
function tarEntry(name: string, content: Buffer) {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124);
  h.write(`${MTIME.toString(8).padStart(11, "0")}\0`, 136);
  h.write("        ", 148);
  h.write("0", 156);
  h.write("ustar  \0", 257);
  const sum = h.reduce((a, b) => a + b, 0);
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([h, content, Buffer.alloc((512 - (content.length % 512)) % 512)]);
}

/** Publishes a generation; `change` replaces files in it, `only`: a release of these parts. */
function publish(
  name = GENERATION,
  change: Record<string, string> = {},
  only = ["layers", "routing", "search"],
) {
  const parts: Record<string, Record<string, string>> = {
    layers: {
      "tiles/overlays.pmtiles": "new overlays",
      "tiles/junctions-cycling.json": "[1]",
      "tiles/junctions-hiking.json": "[2]",
      "tiles/junctions/cycling-10-1.json": "new cell",
      "tiles/lez.geojson": "new zones",
      "tiles/lez.geojson.br": "new zones, small",
      "geocoder/venues.geojsonl": "venues",
      "tools/build-shield-tiles.bundle.mjs": "bundle",
    },
    routing: {
      "valhalla-next/valhalla_tiles.tar": "new graph",
      "valhalla-next/traffic.tar": "traffic",
      "valhalla-next/region.inputs": INPUTS,
    },
    search: { "geocoder/index/meta.json": meta(1000), "geocoder/index/data": "new index" },
    packs: { "packs/graph.pack": "roads", "packs/hierarchy.car.pack": "routes" },
  };
  const described: Record<string, unknown> = {};
  mkdirSync(join(root, "web", name), { recursive: true });
  for (const [part, files] of Object.entries(parts)) {
    if (!only.includes(part)) continue;
    const list = [];
    const tar = [];
    for (const [path, original] of Object.entries(files)) {
      const content = Buffer.from(change[path] ?? original);
      list.push({ path, size: content.length, mtime: MTIME, sha256: sha(content) });
      tar.push(tarEntry(path, content));
    }
    const chunk = zstdCompressSync(Buffer.concat([...tar, Buffer.alloc(1024)]));
    writeFileSync(join(root, "web", name, `${part}.tar.zst.000`), chunk);
    described[part] = {
      files: list,
      chunks: [{ name: `${part}.tar.zst.000`, size: chunk.length, sha256: sha(chunk) }],
    };
  }
  const about = {
    ...{ format: 1, generation: name, countries: "be lu", bbox: "2.5,49.4,6.6,51.6" },
    ...{ routing_inputs: INPUTS, basemap_build: "20261223.pmtiles", parts: described },
  };
  writeFileSync(join(root, "web", name, "generation.json"), JSON.stringify(about));
}

function run(args: string[] = [], env: Record<string, string> = {}) {
  return new Promise<{ code: number; out: string }>((done) => {
    execFile(
      // (a process group of its own: $CUT kills all of it, and must not kill Vitest)
      "setsid",
      ["--wait", "bash", join(root, "scripts/data/region-update.sh"), ...args],
      {
        env: {
          PATH: `${root}/bin:${process.env.PATH}`,
          HOME: root,
          GITHUB_API: url,
          RELEASE_URL: `${url}/web`,
          POLL_S: "0.01",
          DISK_MARGIN_GB: "0",
          HEALTH_TIMEOUT: "0",
          DROP_PREVIOUS_GRAPH: "1",
          ...env,
        },
      },
      (error, out, err) => done({ code: error ? Number(error.code) : 0, out: out + err }),
    );
  });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "owm-update-"));
  for (const f of [
    ...["region-update.sh", "region-release.py", "swap-staged.sh", "check-search-index.py"],
    ...["regions.sh", "packed-files.sh"],
  ]) {
    mkdirSync(join(root, "scripts/data"), { recursive: true });
    copyFileSync(join(SCRIPTS, f), join(root, "scripts/data", f));
  }
  write(
    ".config/openwebmap/region-update.env",
    "REGION_UPDATE_TOKEN=secret\nREGION_UPDATE_REPO=owner/map\n",
  );
  write("infra/.env", "OWM_IMAGES=ghcr.io/owner/map\nOWM_VERSION=abc\n");
  // in service: last month's
  write("data/geocoder/index/meta.json", meta(1000));
  write("data/geocoder/index/data", "old index");
  write("data/valhalla/valhalla_tiles.tar", "old graph");
  write("data/tiles/overlays.pmtiles", "old overlays");
  write("data/tiles/basemap.pmtiles", "old basemap");
  write("data/tiles/junctions/cycling-9-9.json", "old cell");
  const lastMonth = Date.now() / 1000 - 30 * 86400;
  utimesSync(data("tiles/junctions/cycling-9-9.json"), lastMonth, lastMonth);
  mkdirSync(data("assets"));
  const LOG = `echo "$(basename "$0") $*" >>"${root}/log"`;
  script(
    "scripts/data/download.sh",
    `${LOG}
if [[ $1 == basemap-build ]]; then [[ $BASEMAP_BUILD != gone ]] && echo "\${BASEMAP_BUILD:-newest}"; exit; fi
if [[ $1 == tiles-check ]]; then
  echo "check $BASEMAP_BUILD with $EXTRACT_FREED freed, previous: $(cat "${root}/data/valhalla-previous/valhalla_tiles.tar")" >>"${root}/log"
  [[ $BROKEN != room ]]; exit
fi
[[ -s $SHIELDS_BUNDLE ]] || exit 1
echo "$1 $BASEMAP_BUILD $TILES_BBOX$REGION_BBOX islands=$REGION_ISLANDS." >>"${root}/log"
echo "converter $TILES_IMAGE" >>"${root}/log"
echo "goes on from $(cat "$TILES_OUT/basemap.slim.pmtiles.part" 2>/dev/null)" >>"${root}/log"
[[ $BROKEN != tiles ]] || { echo half >"$TILES_OUT/basemap.slim.pmtiles.part"; exit 1; }
for f in basemap shields world-low; do echo "new $f" >"$TILES_OUT/$f.pmtiles"; done
echo "{\\"countries\\":[\\"\${REGION_COUNTRIES// /\\",\\"}\\"]}" >"$TILES_OUT/region.json"`,
  );
  script(
    "scripts/data/download-terrain.sh",
    `${LOG}
if [[ $1 == --check ]]; then exit 0; fi
echo "new terrain" >"$TILES_OUT/terrain.pmtiles"`,
  );
  script(
    "scripts/data/build-routing.sh",
    `${LOG}
cd "${root}/data"
if [[ $1 == swap ]]; then mv valhalla valhalla-old; mv valhalla-next valhalla
else mv valhalla valhalla-next; mv valhalla-old valhalla; fi`,
  );
  script("scripts/data/build-offline.sh", `${LOG}\necho "$OFFLINE_SEARCH" >"${root}/search-files"`);
  script("bin/nice", NORMAL_PRIORITY);
  // every service runs; what is restarted goes to the log
  script(
    "bin/docker",
    `case "$*" in
  *" ps -q "*) echo "id-\${!#}" ;;
  *inspect*) echo ghcr.io/owner/map/geocoder:abc ;;
  *) all="$*"; echo "docker \${all##*yml }" >>"${root}/log" ;;
esac`,
  );
  // health checks: $BROKEN fails, $CUT kills the whole update; downloads are the real curl's
  script(
    "bin/curl",
    `case "$CUT $*" in
  search*127.0.0.1:2322* | routing*127.0.0.1:8002*) kill -9 0 ;;
esac
case "$*" in
  *${"127.0.0.1:2322"}*) [[ $BROKEN != search ]] && echo '{"features":[{}]}' ;;
  *127.0.0.1:8002*) [[ $BROKEN != routing ]] && echo '{"trip":1}' ;;
  *) echo "GET \${!#}" >>"${root}/log"; exec /usr/bin/curl "$@" ;;
esac`,
  );
  server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (path.startsWith("/web/")) {
        const file = join(root, path);
        return existsSync(file) ? res.end(readFileSync(file)) : res.writeHead(404).end();
      }
      if (path.endsWith("/dispatches")) {
        const { inputs } = JSON.parse(body);
        writeFileSync(join(root, "log"), `${log()}dispatch ${JSON.stringify(inputs)}\n`);
        publish(inputs.generation);
        return res.end(JSON.stringify({ workflow_run_id: 7 }));
      }
      if (path.endsWith("/actions/runs/7"))
        return res.end('{"status": "completed", "conclusion": "failure", "html_url": ""}');
      const tag = /releases\/tags\/(.*)/.exec(path)?.[1];
      const file = join(root, "web", tag ?? "none", "generation.json");
      if (!existsSync(file)) return res.writeHead(404).end("{}");
      const assets = [{ name: "generation.json", size: statSync(file).size }];
      return res.end(JSON.stringify({ assets }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(root, { recursive: true, force: true });
});

/** The new files are in service, and no staged or old ones are left on the disk. */
function expectInService() {
  expect(read("geocoder/index/data")).toBe("new index");
  expect(read("valhalla/valhalla_tiles.tar")).toBe("new graph");
  expect(read("tiles/overlays.pmtiles")).toBe("new overlays");
  expect(read("tiles/basemap.pmtiles")).toBe("new basemap\n");
  expect(JSON.parse(read("tiles/region.json"))).toEqual({ countries: ["be", "lu"] });
  expect(read("tiles/terrain.pmtiles")).toBe("new terrain\n");
  expect(read("tiles/lez.geojson.br")).toBe("new zones, small");
  expect(read("geocoder/venues.geojsonl")).toBe("venues");
  // the new cells stay, the previous build's go
  expect(readdirSync(data("tiles/junctions"))).toEqual(["cycling-10-1.json"]);
  for (const gone of ["geocoder/index.old", "geocoder/index.next", "valhalla-old", "valhalla-next"])
    expect(existsSync(data(gone)), gone).toBe(false);
  expect(existsSync(data("valhalla-previous"))).toBe(false);
}

it("starts a run and puts all of it into service, one part after the other", async () => {
  const r = await run();
  expect(r.code, r.out).toBe(0);
  expectInService();
  expect(r.out).not.toContain("secret");
  const lines = log().trim().split("\n");
  expect(lines[0]).toMatch(
    /^dispatch {"generation":"data-\d{8}-\d{4}","geocoder_image":"ghcr.io\/owner\/map\/geocoder:abc"}$/,
  );
  // each part is fetched only after the one before it is in service
  const order = lines.map((l) => l.replace(/^GET .*\//, "GET "));
  const at = (what: string) => order.findIndex((l) => l.startsWith(what));
  const steps = ["GET search", "docker restart geocoder", "GET layers"];
  // (the new basemap waits until the previous graph is gone)
  const all = [
    ...steps,
    "GET routing",
    "build-routing.sh swap",
    "check 20261223",
    "tiles 20261223",
    "build-offline.sh",
  ].map(at);
  expect(all).toEqual([...all].sort((a, b) => a - b));
  expect(all).not.toContain(-1);
  // the box compiles nothing: the converter is the running version's
  expect(lines).toContain("converter ghcr.io/owner/map/tiles:abc");
  // done: the next call starts a new one
  expect(existsSync(data("jobs/region-update/current"))).toBe(false);
});

it("changes nothing while the web app can't show the new map", async () => {
  const about = join(root, "web", GENERATION, "generation.json");
  publish();
  const release = JSON.parse(readFileSync(about, "utf8"));
  writeFileSync(about, JSON.stringify({ ...release, countries: "bg tr", bbox: "" }));
  const env = { GENERATION, WEB_URL: `${url}/old-web-app` };
  const refused = await run([], env);
  expect(refused.code).not.toBe(0);
  expect(refused.out).toContain("can't show a map with tiles left out around tr");
  expect(read("geocoder/index/data")).toBe("old index");
  // the whole map needs no newer one
  const r = await run(["search"], { ...env, COARSE_AROUND: "" });
  expect(r.out).not.toContain("can't show");
});

it("makes the maps with the islands of the generation, not with today's", async () => {
  publish(GENERATION, {}, ["layers"]);
  const about = join(root, "web", GENERATION, "generation.json");
  const release = JSON.parse(readFileSync(about, "utf8"));
  const madeWith = async (more: object) => {
    writeFileSync(about, JSON.stringify({ ...release, countries: "pt", ...more }));
    writeFileSync(join(root, "log"), "");
    rmSync(data("jobs"), { recursive: true, force: true });
    const r = await run(["wait", "layers", "basemap"], { GENERATION });
    expect(r.code, r.out).toBe(0);
    return /^tiles .* islands=(.*)\.$/m.exec(log())?.[1];
  };
  // from before the islands came
  expect(await madeWith({})).toBe("");
  // (the same generation's stage without them isn't taken for one with them)
  expect(await madeWith({ islands: "-17.3,30.0,-15.8,33.2" })).toBe("-17.3,30.0,-15.8,33.2");
});

it("goes back to the previous index when the new one fails, and stops there", async () => {
  publish();
  const r = await run([], { GENERATION, BROKEN: "search" });
  expect(r.code).not.toBe(0);
  expect(read("geocoder/index/data")).toBe("old index");
  expect(read("tiles/overlays.pmtiles")).toBe("old overlays");
  expect(read("valhalla/valhalla_tiles.tar")).toBe("old graph");
  // and goes on from there once that is repaired, with the index it has already
  writeFileSync(join(root, "log"), "");
  const again = await run();
  expect(again.code, again.out).toBe(0);
  expectInService();
  expect(log()).not.toContain("search.tar.zst");
});

it("goes on after the graph's health check failed, without the finished parts", async () => {
  publish();
  const r = await run([], { GENERATION, BROKEN: "routing" });
  expect(r.code).not.toBe(0);
  expect(read("valhalla/valhalla_tiles.tar")).toBe("old graph");
  expect(read("geocoder/index/data")).toBe("new index");
  writeFileSync(join(root, "log"), "");
  const again = await run();
  expect(again.code, again.out).toBe(0);
  expectInService();
  // the graph was still staged, the basemap in place: nothing is downloaded again
  expect(log()).not.toMatch(/^GET/m);
});

it("stops with the new graph live and the previous one kept, until the basemap's step", async () => {
  publish();
  const wait = { GENERATION, DROP_PREVIOUS_GRAPH: "" };
  for (const _ of ["first", "again"]) {
    const r = await run([], wait);
    expect(r.code, r.out).toBe(10);
    expect(r.out).toContain("graph-back");
    expect(read("valhalla/valhalla_tiles.tar")).toBe("new graph");
    expect(read("valhalla-previous/valhalla_tiles.tar")).toBe("old graph");
    expect(read("tiles/basemap.pmtiles")).toBe("old basemap");
  }
  // it stays when the new one doesn't answer, or when the basemap wouldn't fit without it either
  for (const BROKEN of ["routing", "room"]) {
    const r = await run(["basemap"], { ...wait, BROKEN });
    expect(r.code).toBe(1);
    expect(read("valhalla-previous/valhalla_tiles.tar")).toBe("old graph");
    expect(log()).not.toContain("tiles 20261223");
  }
  const r = await run(["basemap", "offline"], wait);
  expect(r.code, r.out).toBe(0);
  // the regions' search files of the same generation, not cut here
  expect(readFileSync(join(root, "search-files"), "utf8")).toMatch(
    new RegExp(`^https://github.com/[^/]+/[^/]+/releases/download/offline-${GENERATION}\n$`),
  );
  expect(r.out).toContain("Deleting the previous one, data/valhalla-previous");
  expect(log()).toMatch(/check 20261223.pmtiles with [1-9]\d* freed, previous: old graph/);
  expectInService();
  expect(existsSync(data("jobs/region-update/current"))).toBe(false);
  // (empty: cut here, only when asked for)
  const cut = await run(["wait", "offline"], { ...wait, OFFLINE_SEARCH: "" });
  expect(cut.code, cut.out).toBe(0);
  expect(readFileSync(join(root, "search-files"), "utf8")).toBe("\n");
});

it("counts no room for a previous graph that has a copy of links", async () => {
  publish();
  mkdirSync(data("keep"));
  linkSync(data("valhalla/valhalla_tiles.tar"), data("keep/valhalla_tiles.tar"));
  const r = await run([], { GENERATION });
  expect(r.code, r.out).toBe(0);
  expect(log()).toContain("with 0 freed");
  expect(read("keep/valhalla_tiles.tar")).toBe("old graph");
});

it("goes back to the previous graph, also after a cut, and forward again", async () => {
  publish();
  const wait = { GENERATION, DROP_PREVIOUS_GRAPH: "" };
  expect((await run(["graph-back"], wait)).code).toBe(1);
  await run([], wait);
  await run(["graph-back"], { ...wait, CUT: "routing" });
  expect(existsSync(data("jobs/region-update/graph-back"))).toBe(true);
  // half way: nothing else goes on from here
  expect((await run(["graph"], wait)).out).toContain("run the step graph-back again");
  const back = await run(["graph-back"], wait);
  expect(back.code, back.out).toBe(0);
  expect(log()).toMatch(/docker restart valhalla\n(.*\n)*docker restart traffic/);
  expect(read("valhalla/valhalla_tiles.tar")).toBe("old graph");
  expect(read("valhalla-next/valhalla_tiles.tar")).toBe("new graph");
  expect((await run(["basemap"], wait)).out).toContain("the step graph comes first");
  // a run without a step (the timer) must not undo it
  const timer = await run([], { GENERATION });
  expect(timer.code).toBe(1);
  expect(timer.out).toContain(`you went back to the graph before ${GENERATION}`);
  expect(read("valhalla/valhalla_tiles.tar")).toBe("old graph");
  writeFileSync(join(root, "log"), "");
  expect((await run(["graph"], wait)).code).toBe(0);
  const forward = await run([], { GENERATION });
  expect(forward.code, forward.out).toBe(0);
  expectInService();
  expect(log()).not.toContain("GET");
});

it("begins a new update after going back, once the left one is forgotten", async () => {
  publish();
  const back = await run(["wait", "graph", "graph-back"], { GENERATION });
  expect(back.code, back.out).toBe(0);
  expect(read("valhalla/valhalla_tiles.tar")).toBe("old graph");
  rmSync(data("jobs/region-update/current"));
  // Dispatch a fresh run, but stop before a graph swap can clear the rollback marker.
  const started = await run([], { DISK_MARGIN_GB: "1000000" });
  expect(log()).toContain("dispatch");
  expect(started.out).toContain("not enough disk for the search download");
  // A different named release is allowed with that same marker.
  const next = "data-20270123-1200";
  publish(next);
  const taken = await run([], { GENERATION: next });
  expect(taken.code, taken.out).toBe(0);
  expectInService();
});

it("goes back to the previous release's graph once the previous one is deleted", async () => {
  const before = "data-20261123-1200";
  publish(before, { "valhalla-next/valhalla_tiles.tar": "old graph from its release" });
  publish();
  expect((await run([], { GENERATION })).code).toBe(0);
  const back = await run(["wait", "graph"], { GENERATION: before });
  expect(back.code, back.out).toBe(0);
  expect(read("valhalla/valhalla_tiles.tar")).toBe("old graph from its release");
  expect(read("valhalla-previous/valhalla_tiles.tar")).toBe("new graph");
  expect(read("geocoder/index/data")).toBe("new index");
});

it("leaves a basemap that was cut short for download.sh to go on with", async () => {
  publish();
  expect((await run([], { GENERATION, BROKEN: "tiles" })).code).not.toBe(0);
  expect(log()).not.toContain("goes on from half");
  const again = await run();
  expect(again.code, again.out).toBe(0);
  expect(log()).toContain("goes on from half");
  expectInService();
});

it("drops the shields' tiles of a basemap that was cut short with that basemap", async () => {
  publish();
  const left = [data("tiles/.next/basemap.slim.pmtiles"), data("tiles/.next/.shields-built/from")];
  mkdirSync(data("tiles/.next/.shields-built"), { recursive: true });
  for (const f of left) writeFileSync(f, "x");
  const r = await run(["wait", "terrain"], { GENERATION });
  expect(r.code, r.out).toBe(0);
  expect(left.filter((f) => existsSync(f))).toEqual([]);
});

it("does a swap again that was cut before its health check passed", async () => {
  publish();
  // killed (a reboot) at the check, with the new data in place and unverified
  const cut = (service: string) => run([], { GENERATION, CUT: service });
  const again = async () => {
    writeFileSync(join(root, "log"), "");
    return run([], { GENERATION });
  };
  await cut("search");
  expect(read("geocoder/index/data")).toBe("new index");
  expect(existsSync(data("geocoder/index.old"))).toBe(true);
  await cut("routing");
  // (the cut index went back and in again, without a download)
  expect(log().match(/GET .*search\.tar\.zst/g)).toHaveLength(1);
  expect(read("valhalla/valhalla_tiles.tar")).toBe("new graph");
  expect(existsSync(data("valhalla-old"))).toBe(true);
  const r = await again();
  expect(r.code, r.out).toBe(0);
  expectInService();
  expect(log()).toMatch(/build-routing\.sh rollback\n(.*\n)*build-routing\.sh swap/);
  expect(log()).not.toContain("routing.tar.zst");
});

it("hands the engine's packs of a release to publish-packs.py, also after a cut", async () => {
  publish(GENERATION, {}, ["packs"]);
  // (the packs themselves: publish-packs.test.ts) Takes one and dies, the first time.
  write(
    "scripts/data/publish-packs.py",
    `import os, sys
files = [a.partition("=") for a in sys.argv[4:]]
print(sys.argv[1:4], [(name, open(path).read()) for name, _, path in files])
if not os.path.exists("${root}/cut"):
    os.remove(files[0][2])
    open("${root}/cut", "w")
    sys.exit("cut")`,
  );
  expect((await run(["wait", "packs"], { GENERATION })).code).not.toBe(0);
  // (as the service starts it again: a release of nothing else needs none of the other steps)
  const r = await run();
  expect(r.code, r.out).toBe(0);
  expect(r.out).toContain(
    `['${data("tiles/.engine")}', 'publish', 'europe'] [('graph', 'roads'), ('hierarchy.car', 'routes')]`,
  );
  expect(existsSync(data(`jobs/region-update/${GENERATION}/packs`))).toBe(false);
  expect(existsSync(data("jobs/region-update/current"))).toBe(false);
  expect(read("tiles/basemap.pmtiles")).toBe("old basemap");
});

it("forgets a run that failed for good: the next call starts another", async () => {
  await run(["start"]);
  const current = read("jobs/region-update/current").trim();
  rmSync(join(root, "web", current), { recursive: true });
  const r = await run([], { RERUNS: "0" });
  expect(r.out).toContain("the run ended with failure");
  expect(r.code).not.toBe(0);
  expect(existsSync(data("jobs/region-update/current"))).toBe(false);
  // a release that doesn't exist (a typo, or deleted since) isn't waited for either
  const typo = await run([], { GENERATION: "data-20261232-1200" });
  expect(typo.out).toContain("has no published release data-20261232-1200");
  expect(typo.code).not.toBe(0);
  expect(existsSync(data("jobs/region-update/current"))).toBe(false);
});

it("packs the graph while it downloads on a host that can, and drops a wrong image", async () => {
  const graph = "new graph ".repeat(200_000);
  publish(GENERATION, { "valhalla-next/valhalla_tiles.tar": graph });
  // stand-ins for pack-stream.py and the root helper: the image is a tar (packed-files.test.ts)
  script(
    "scripts/data/pack-stream.py",
    `[[ $1 != --check ]] || exit 0
echo "pack-stream" >>"${root}/log"
t=$(mktemp -d "${root}/XXXX"); cat >"$t/valhalla_tiles.tar"
[[ $STUB_IMAGE != wrong ]] || echo X >>"$t/valhalla_tiles.tar"
touch -d "@${MTIME}" "$t/valhalla_tiles.tar"; tar -cf "$1" -C "$t" .`,
  );
  script(
    "bin/helper",
    `case $1 in
  mount) tar -xf "$2/packed.erofs" -C "$2/packed" ;;
  unmount) [[ ! $STUB_CUT ]] || exit 1; rm -rf "$2/packed"; mkdir "$2/packed" ;;
esac`,
  );
  const packing = { GENERATION, PACKED_FILES_HELPER: join(root, "bin/helper") };
  // the health check fails first: the graph stays staged
  expect((await run([], { ...packing, BROKEN: "routing" })).code).not.toBe(0);
  expect(readlinkSync(data("valhalla-next/valhalla_tiles.tar"))).toBe("packed/valhalla_tiles.tar");
  const r = await run([], packing);
  expect(r.code, r.out).toBe(0);
  expect(read("valhalla/valhalla_tiles.tar")).toBe(graph);
  expect(existsSync(data("valhalla/packed.sha256"))).toBe(false);
  expect(existsSync(data("valhalla-old"))).toBe(false);
  expect(log().match(/^pack-stream$/gm)).toHaveLength(1);

  // the next month's image is wrong: never live, and the run after that takes the plain graph
  const next = "data-20270123-1200";
  publish(next, { "valhalla-next/valhalla_tiles.tar": `newer ${graph}` });
  const later = { ...packing, GENERATION: next };
  // (cut while it deletes that one: what is left has another name, no run takes it for a graph)
  const wrong = await run([], { ...later, STUB_IMAGE: "wrong", STUB_CUT: "1" });
  expect(wrong.code).toBe(1);
  expect(existsSync(data("valhalla-next.deleted/packed.erofs"))).toBe(true);
  expect(wrong.out).toContain("isn't the release's");
  expect(read("valhalla/valhalla_tiles.tar")).toBe(graph);
  expect(existsSync(data("valhalla-next"))).toBe(false);
  const plain = await run([], later);
  expect(plain.code, plain.out).toBe(0);
  expect(existsSync(data("valhalla-next.deleted"))).toBe(false);
  expect(read("valhalla/valhalla_tiles.tar")).toBe(`newer ${graph}`);
  expect(lstatSync(data("valhalla/valhalla_tiles.tar")).isSymbolicLink()).toBe(false);
  expect(log().match(/^pack-stream$/gm)).toHaveLength(2);
});

it("goes on after a cut while it deleted a wrong image", async () => {
  publish();
  expect((await run([], { GENERATION, BROKEN: "routing" })).code).not.toBe(0);
  // the folder is the noted one still, but its graph is gone
  rmSync(data("valhalla-next/valhalla_tiles.tar"));
  const r = await run();
  expect(r.code).toBe(1);
  expect(r.out).toContain("Run this again");
  const again = await run();
  expect(again.code, again.out).toBe(0);
  expectInService();
});

it("refuses a much smaller layer or index, unless it is wanted", async () => {
  publish(GENERATION, { "tiles/overlays.pmtiles": "small" });
  const r = await run([], { GENERATION });
  expect(r.code).toBe(1);
  expect(r.out).toContain("overlays.pmtiles: 5 bytes, the live one 12");
  expect(read("tiles/overlays.pmtiles")).toBe("old overlays");
  const wanted = await run([], { ALLOW_SHRINK: "1" });
  expect(wanted.code, wanted.out).toBe(0);
  expect(read("tiles/overlays.pmtiles")).toBe("small");
  // the index, on a generation of its own
  publish("data-2", { "geocoder/index/meta.json": meta(500) });
  const index = await run([], { GENERATION: "data-2" });
  expect(index.code).toBe(1);
  expect(index.out).toContain("500 documents");
  expect(JSON.parse(read("geocoder/index/meta.json")).docs).toBe(1000);
});

it("checks the disk before it downloads a part", async () => {
  publish();
  const r = await run([], { GENERATION, DISK_MARGIN_GB: "1000000" });
  expect(r.code).toBe(1);
  expect(r.out).toContain("not enough disk for the search download");
  expect(log()).not.toMatch(/^GET/m);
});

it("leaves another job's stage alone", async () => {
  publish();
  write("data/geocoder/index.next/data", "built here");
  const r = await run([], { GENERATION });
  expect(r.code).toBe(1);
  expect(r.out).toContain("data/geocoder/index.next is there, and not from this script");
  expect(read("geocoder/index.next/data")).toBe("built here");
});

it("fetches map and layers again after somebody went back to a copy of the previous ones", async () => {
  publish();
  // the runbook's copy: links to the files, made before the update, put back with cp -alf
  write("data/tiles/region.json", "be");
  mkdirSync(data("keep"));
  const kept = ["basemap.pmtiles", "region.json", "overlays.pmtiles"];
  for (const f of kept) linkSync(data(`tiles/${f}`), data(`keep/${f}`));
  const steps = await run(["wait", "search", "layers", "graph", "basemap"], { GENERATION });
  expect(steps.code, steps.out).toBe(0);
  const downloads = () =>
    [/^tiles 20261223/gm, /^GET .*layers\.tar/gm].map((r) => log().match(r)?.length);
  expect(downloads()).toEqual([1, 1]);
  // the same steps again have nothing to do
  expect((await run(["layers", "basemap"])).code).toBe(0);
  expect(downloads()).toEqual([1, 1]);
  await promisify(execFile)("cp", ["-alf", `${data("keep")}/.`, data("tiles/")]);
  expect(read("tiles/basemap.pmtiles")).toBe("old basemap");
  const again = await run(["layers", "basemap"]);
  expect(again.code, again.out).toBe(0);
  expect(downloads()).toEqual([2, 2]);
  expect(read("tiles/basemap.pmtiles")).toBe("new basemap\n");
  expect(JSON.parse(read("tiles/region.json"))).toEqual({ countries: ["be", "lu"] });
  expect(read("tiles/overlays.pmtiles")).toBe("new overlays");
});

it("goes forward again after steps of an older release in between", async () => {
  const before = "data-20261123-1200";
  publish(before, { "valhalla-next/valhalla_tiles.tar": "graph of the release before" });
  publish();
  const kept = { DROP_PREVIOUS_GRAPH: "" };
  const there = await run(["wait", "search", "layers", "graph"], { GENERATION, ...kept });
  expect(there.code, there.out).toBe(0);
  // back with the search alone, then with the graph: the message names the release it belongs to
  expect((await run(["wait", "search"], { GENERATION: before, ...kept })).code).toBe(0);
  const back = await run(["graph-back"], kept);
  expect(back.code, back.out).toBe(0);
  expect(back.out).toContain(`GENERATION=${GENERATION} `);
  const timer = await run([], kept);
  expect(timer.code).toBe(1);
  expect(timer.out).toContain(`you went back to the graph before ${GENERATION}`);
  // the shields' builder came with the layers, into a folder that is gone since
  const forward = await run([], { GENERATION, DROP_PREVIOUS_GRAPH: "1" });
  expect(forward.code, forward.out).toBe(0);
  expectInService();
});

it("takes a release of the search index alone, and goes back, without touching the rest", async () => {
  publish();
  const steps = ["wait", "search", "layers", "terrain", "graph", "basemap"];
  const whole = await run(steps, { GENERATION });
  expect(whole.code, whole.out).toBe(0);
  const rest = ["valhalla/valhalla_tiles.tar", "tiles/overlays.pmtiles", "tiles/basemap.pmtiles"];
  const files = [...rest, "tiles/terrain.pmtiles", "tiles/region.json"];
  const inodes = () => files.map((f) => statSync(data(f)).ino);
  const live = inodes();
  const newer = "data-search-20261226";
  publish(newer, { "geocoder/index/data": "newer index" }, ["search"]);
  writeFileSync(join(root, "log"), "");
  const taken = await run(["wait", "search"], { GENERATION: newer });
  expect(taken.code, taken.out).toBe(0);
  expect(read("geocoder/index/data")).toBe("newer index");
  // the regions' search files are those cut from the live index, whichever generation is under way
  const filesOf = () => readFileSync(join(root, "search-files"), "utf8").trim().split("/").at(-1);
  const offline = async (args: string[], env = {}) => {
    const r = await run(args, env);
    expect(r.code, r.out).toBe(0);
    return filesOf();
  };
  expect(await offline(["offline"])).toBe(`offline-${newer}`);
  expect(await offline(["wait", "offline"], { GENERATION })).toBe(`offline-${newer}`);
  // back, at first with a health check that fails: the index that stays live is still the newer one
  expect((await run(["wait", "search"], { GENERATION, BROKEN: "search" })).code).not.toBe(0);
  expect(read("geocoder/index/data")).toBe("newer index");
  expect(await offline(["offline"])).toBe(`offline-${newer}`);
  // the same after a cut at the health check, whose repetition fails: no files before that is sorted out
  await run(["wait", "search"], { GENERATION, CUT: "search" });
  expect(read("geocoder/index/data")).toBe("new index");
  const early = await run(["offline"]);
  expect(early.code).not.toBe(0);
  expect(early.out).toContain("run the step search again first");
  expect((await run(["wait", "search"], { GENERATION, BROKEN: "search" })).code).not.toBe(0);
  expect(read("geocoder/index/data")).toBe("newer index");
  expect(await offline(["offline"])).toBe(`offline-${newer}`);
  const back = await run(["wait", "search"], { GENERATION });
  expect(back.code, back.out).toBe(0);
  expect(read("geocoder/index/data")).toBe("new index");
  expect(await offline(["offline"])).toBe(`offline-${GENERATION}`);
  expect(inodes()).toEqual(live);
  // a way back that got no further: the live map has a country more, whose region would be left out
  writeFileSync(join(root, "search-files"), "none");
  writeFileSync(data("tiles/region.json"), JSON.stringify({ countries: ["be", "ge", "lu"] }));
  for (const OFFLINE_SEARCH of [undefined, ""]) {
    const fewer = await run(["offline"], OFFLINE_SEARCH === undefined ? {} : { OFFLINE_SEARCH });
    expect(fewer.code).not.toBe(0);
    expect(fewer.out).toContain("other countries than this generation: ge");
    expect(filesOf()).toBe("none");
  }
  // nor one of the same countries with islands that this generation doesn't have, or the other way round
  const islands = [[-17.3, 30, -15.8, 33.2]];
  writeFileSync(data("tiles/region.json"), JSON.stringify({ countries: ["be", "lu"], islands }));
  const without = await run(["offline"]);
  expect(without.code).not.toBe(0);
  expect(without.out).toContain("other islands than this generation");
  expect(filesOf()).toBe("none");
  expect(log()).not.toMatch(/GET .*(layers|routing)\.tar|^tiles|terrain|build-routing/m);
});

it("starts no second build of a release, or next to one that still runs", async () => {
  publish();
  const named = await run(["start", "wait"], { GENERATION });
  expect(named.code).toBe(1);
  expect(named.out).toContain(`${GENERATION} is a release to take, there is nothing to start`);
  expect(existsSync(data("jobs/region-update/current"))).toBe(false);
  // the way there is: the steps from wait on, each with that release
  const taken = await run(["wait", "search"], { GENERATION });
  expect(taken.code, taken.out).toBe(0);
  expect(read("geocoder/index/data")).toBe("new index");
  expect(log()).not.toContain("dispatch");
  // not in the middle of that one either: the rest of it would be lost
  const half = await run(["start"]);
  expect(half.code).toBe(1);
  expect(half.out).toContain(`${GENERATION} is under way`);
  expect(log()).not.toContain("dispatch");
  // once it is forgotten a new update may begin, but only one
  rmSync(data("jobs/region-update/current"));
  const next = await run(["start"]);
  expect(next.code, next.out).toBe(0);
  const building = read("jobs/region-update/current").trim();
  const again = await run(["start"]);
  expect(again.code).toBe(1);
  expect(again.out).toContain(`GitHub still builds ${building}`);
  expect(log().match(/dispatch/g)).toHaveLength(1);
});

it("needs a token to start a run, and one update at a time", async () => {
  write(".config/openwebmap/region-update.env", "REGION_UPDATE_REPO=owner/map\n");
  const r = await run();
  expect(r.code).toBe(1);
  expect(r.out).toContain("no REGION_UPDATE_TOKEN");
  expect((await run(["swap"])).out).toContain("unknown step: swap");
});

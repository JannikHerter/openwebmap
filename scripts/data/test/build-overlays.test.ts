// scripts/data/build-overlays.sh with a stub docker (osmium and ogr2ogr: it only leaves
// empty files where the script reads their output; tippecanoe and tile-join: it writes their -o) and a stub pmtiles. The Node and
// Python steps are the real ones, on a temporary data folder.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../build-overlays.sh");
const WARNING = "WARNING: no junction cells";

let root = "";
const tiles = (name = "") => join(root, "data/tiles", name);
const stub = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/bash\n${body}`);
  chmodSync(path, 0o755);
};

beforeEach(() => {
  fails = "";
  root = mkdtempSync(join(tmpdir(), "owm-overlays-"));
  for (const d of ["bin", "data/bin", "data/osm", "data/layers", "data/tiles/junctions"])
    mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "data/osm/admin-boundaries.osm.pbf"), "x");
  writeFileSync(join(root, "data/layers/layers.osm.pbf"), "x");
  stub(
    join(root, "bin/docker"),
    `echo "$*" >>"${root}/docker.log"
[[ $* == *"osmium fileinfo"* ]] && echo yes # in OSM order
cd "${root}/data/overlays" && touch {routes,junctions,boundaries}.raw.geojsonl \\
  {indoor,indoor-lines}.geojsonl pois.raw.geojsonseq carparks.geojsonseq
if [[ $* =~ (tippecanoe|tile-join).*" -o "([a-z.]+) ]]; then
  echo tiles >"\${BASH_REMATCH[2]}"
  [[ \${BASH_REMATCH[2]} != \${FAILS:-}.* ]] || exit 110
fi`,
  );
  stub(join(root, "data/bin/pmtiles"), `echo new >"$3"`);
  // the previous build's
  writeFileSync(tiles("junctions/cycling-10-104.json"), "old");
  writeFileSync(tiles("boundaries.pmtiles"), "old\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const joined = () =>
  /tile-join -o overlays\.mbtiles --force (.*)/.exec(
    readFileSync(join(root, "docker.log"), "utf8"),
  )?.[1];

let fails = "";
function build(...parts: string[]) {
  const r = spawnSync("bash", [SCRIPT, ...parts], {
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      HOME: root,
      OWM_DATA: join(root, "data"),
      LAYERS_READY: "1",
      FAILS: fails,
    },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

it("writes the junction cells with the full files", () => {
  const r = build();
  expect(r.code, r.out).toBe(0);
  expect(r.out).not.toContain(WARNING);
  expect(JSON.parse(readFileSync(tiles("junctions/cycling-10-104.json"), "utf8"))).toMatchObject({
    tile: "cycling-10-104",
    junctions: [],
  });
  // a region without any junctions, routes or indoor maps
  expect(joined()).toBe("pois.mbtiles");
});

it("goes on without cells, the previous build's included, when they can't be written", () => {
  // fails on its way, after it replaced some of the cells
  mkdirSync(tiles("junctions/hiking-10-104.json.tmp"));
  const r = build();
  expect(r.code, r.out).toBe(0);
  // where it happens, and as the last line
  expect(r.out.split(WARNING)).toHaveLength(3);
  expect(r.out.trimEnd().split("\n").at(-1)).toContain(WARNING);
  expect(existsSync(tiles("junctions"))).toBe(false);
  expect(readFileSync(tiles("junctions-cycling.json"), "utf8")).toBe("[]");
  for (const f of ["overlays", "pois", "boundaries"])
    expect(readFileSync(tiles(`${f}.pmtiles`), "utf8")).toBe("new\n");
});

it("refuses a Node without import.meta.main before it changes anything", () => {
  stub(join(root, "bin/node"), `[[ $1 == --version ]] && echo v24.1.0 || exit 1`);
  const r = build();
  expect(r.code).toBe(1);
  expect(r.out).toContain("needs Node >= 24.2 (this is v24.1.0)");
  expect(existsSync(join(root, "docker.log"))).toBe(false);
  expect(readdirSync(tiles()).sort()).toEqual(["boundaries.pmtiles", "junctions"]);
});

it("builds single parts, each without the others' files", () => {
  mkdirSync(join(root, "data/overlays"));
  writeFileSync(
    join(root, "data/overlays/carparks.geojsonseq"),
    [
      { lon: 7, lat: 51, access: "yes" },
      { lon: 6, lat: 50, access: undefined },
      { lon: 8, lat: 52, access: "private" },
    ]
      .map(({ lon, lat, access }) =>
        JSON.stringify({
          properties: { amenity: "bicycle_parking", access },
          geometry: { type: "Point", coordinates: [lon, lat] },
        }),
      )
      .join("\n"),
  );
  const r = build("carparks", "boundaries");
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(tiles("boundaries.pmtiles"), "utf8")).toBe("new\n");
  expect(existsSync(tiles("carparks.json"))).toBe(true);
  const bikes = readFileSync(tiles("bike-parking.bin"));
  expect(bikes.readUInt32LE()).toBe(2);
  expect([4, 8, 12, 16].map((i) => bikes.readFloatLE(i))).toEqual([50, 6, 51, 7]);
  expect(existsSync(tiles("overlays.pmtiles"))).toBe(false);
  expect(readFileSync(join(root, "docker.log"), "utf8")).not.toContain("routes");
});

it("joins only when every layer is there, and refuses a part it doesn't know", () => {
  stub(join(root, "bin/docker"), "exit 0");
  mkdirSync(join(root, "data/overlays"));
  for (const f of ["routes", "indoor", "junctions"])
    writeFileSync(join(root, "data/overlays", `${f}.mbtiles`), "");
  const r = build("join");
  expect(r.code).toBe(1);
  expect(r.out).toContain("pois.mbtiles (build-overlays.sh pois)");
  expect(existsSync(tiles("overlays.pmtiles"))).toBe(false);
  expect(build("rivers").out).toContain("unknown part: rivers");
});

const JUNCTION = `${JSON.stringify({
  type: "Feature",
  geometry: { type: "Point", coordinates: [5, 52] },
  properties: { osm_id: "1", rcn_ref: "12" },
})}\n`;

it("leaves the layers out that the region has nothing of", () => {
  mkdirSync(join(root, "data/overlays"));
  writeFileSync(join(root, "data/overlays/junctions.raw.geojsonl"), JUNCTION);
  // each part by itself, as on GitHub's runners
  for (const part of ["junctions", "routes", "indoor", "pois", "join"]) {
    const r = build(part);
    expect(r.code, r.out).toBe(0);
  }
  expect(joined()).toBe("junctions.mbtiles pois.mbtiles");
  // tippecanoe fails without a feature
  expect(readFileSync(join(root, "docker.log"), "utf8")).not.toMatch(
    /tippecanoe.*-l (routes|indoor)/,
  );
  expect(readFileSync(tiles("overlays.pmtiles"), "utf8")).toBe("new\n");
});

it("doesn't take a layer whose build failed for an empty one", () => {
  mkdirSync(join(root, "data/overlays"));
  for (const f of ["routes", "indoor", "junctions", "pois"])
    writeFileSync(join(root, "data/overlays", `${f}.mbtiles`), "");
  writeFileSync(join(root, "data/overlays/junctions.raw.geojsonl"), JUNCTION);
  fails = "junctions";
  expect(build("junctions").code).toBe(110);
  const r = build("join");
  expect(r.code).toBe(1);
  expect(r.out).toContain("junctions.mbtiles (build-overlays.sh junctions)");
  expect(existsSync(tiles("overlays.pmtiles"))).toBe(false);
});

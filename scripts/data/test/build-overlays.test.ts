// scripts/data/build-overlays.sh with a stub docker (osmium, ogr2ogr and tippecanoe: it only
// leaves empty files where the script reads their output) and a stub pmtiles. The Node and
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
  {indoor,indoor-lines}.geojsonl pois.raw.geojsonseq {carparks,areas,places}.geojsonseq \\
  {relations,ways}.opl \\
  {routes,indoor,junctions,pois}.mbtiles`,
  );
  stub(join(root, "data/bin/pmtiles"), `echo new >"$3"`);
  // the previous build's
  writeFileSync(tiles("junctions/cycling-10-104.json"), "old");
  writeFileSync(tiles("boundaries.pmtiles"), "old\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function build(...parts: string[]) {
  const r = spawnSync("bash", [SCRIPT, ...parts], {
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      HOME: root,
      OWM_DATA: join(root, "data"),
      LAYERS_READY: "1",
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
  const r = build("carparks", "boundaries");
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(tiles("boundaries.pmtiles"), "utf8")).toBe("new\n");
  expect(existsSync(tiles("carparks.json"))).toBe(true);
  expect(existsSync(tiles("overlays.pmtiles"))).toBe(false);
  expect(readFileSync(join(root, "docker.log"), "utf8")).not.toContain("routes");
});

it("goes on without the pistes where the region has none", () => {
  writeFileSync(tiles("pistes.pmtiles"), "another region's");
  const flat = build("pistes", "carparks");
  expect(flat.code, flat.out).toBe(0);
  expect(existsSync(tiles("pistes.pmtiles"))).toBe(false);
  expect(existsSync(tiles("carparks.json"))).toBe(true);

  writeFileSync(
    join(root, "data/overlays/ways.opl"),
    "w1 Taerialway=gondola Nn1x10.0y47.0,n2x10.1y47.1\n",
  );
  const alpine = build("pistes");
  expect(alpine.code, alpine.out).toBe(0);
  expect(readFileSync(tiles("pistes.pmtiles"), "utf8")).toBe("new\n");
});

it("goes on without the cycle tracks where the region has none", () => {
  writeFileSync(tiles("cycleways.pmtiles"), "another region's");
  const none = build("cycleways");
  expect(none.code, none.out).toBe(0);
  expect(existsSync(tiles("cycleways.pmtiles"))).toBe(false);

  writeFileSync(
    join(root, "data/overlays/ways.opl"),
    "w1 Thighway=cycleway Nn1x10.0y47.0,n2x10.1y47.1\n",
  );
  const some = build("cycleways");
  expect(some.code, some.out).toBe(0);
  expect(readFileSync(tiles("cycleways.pmtiles"), "utf8")).toBe("new\n");
});

it("goes on without graded paths and huts where the region has none", () => {
  writeFileSync(tiles("trails.pmtiles"), "another region's");
  const none = build("trails");
  expect(none.code, none.out).toBe(0);
  expect(existsSync(tiles("trails.pmtiles"))).toBe(false);

  writeFileSync(
    join(root, "data/overlays/ways.opl"),
    "w1 Thighway=path,sac_scale=hiking Nn1x10.0y47.0,n2x10.1y47.1\n",
  );
  const some = build("trails");
  expect(some.code, some.out).toBe(0);
  expect(readFileSync(tiles("trails.pmtiles"), "utf8")).toBe("new\n");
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

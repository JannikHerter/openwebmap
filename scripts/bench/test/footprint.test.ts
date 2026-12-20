import { execFileSync, spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { extracts, photon, tilesBbox } from "../../data/test/region-config.ts";

const script = resolve(import.meta.dirname, "../footprint.py");

it("reproduces the published budgets without local data and accepts a measured candidate", () => {
  const command = ["-I", script, "--reference", "--disk-gb", "314"];
  const out = execFileSync(
    "python3",
    [...command, "--scenario", "candidate", "18.8153315", "7.52178617", "28", "7.2"],
    { encoding: "utf8" },
  );
  expect(out).toContain("No host measurements");
  expect(out).toMatch(/Seven +Twelve +Twenty +Europe +candidate/);
  expect(out).toMatch(/served +37\.97 +78\.46 +82\.40 +147\.87 +82\.40/);
  expect(out).toMatch(/parallel incl\. margin +84\.33 +166\.72 +175\.03 +309\.40 +175\.03/);
  expect(out).toMatch(/serial, release dumps +74\.34 +149\.58 +156\.31 +275\.89 +156\.31/);
  expect(out).toMatch(/left after release \(serial\) +239\.66 +164\.42 +157\.69 +38\.11 +157\.69/);
  const invalid = spawnSync("python3", [...command, "--stack"], { encoding: "utf8" });
  expect(invalid.status).not.toBe(0);
  expect(invalid.stderr).toContain("--reference only takes");
});

it("reports memory pressure since the last snapshot for containers that stayed up", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-memory-"));
  try {
    writeFileSync(join(dir, "memory.stat"), "anon 1048576\nfile 2097152\n");
    writeFileSync(join(dir, "memory.events"), "max 951\noom 3\noom_kill 1\n");
    writeFileSync(join(dir, "memory.current"), "4194304\n");
    writeFileSync(join(dir, "memory.peak"), "5242880\n");
    writeFileSync(join(dir, "memory.max"), "max\n");
    writeFileSync(
      join(dir, "meminfo"),
      "MemTotal: 16384 kB\nMemAvailable: 8192 kB\nSwapTotal: 2048 kB\nSwapFree: 1024 kB\n",
    );
    const report = execFileSync(
      "python3",
      [
        "-I",
        "-c",
        `
from pathlib import Path
import runpy, sys
m = runpy.run_path(sys.argv[1])
d = Path(sys.argv[2])
old = {"events": {"max": 948, "oom": 2, "oom_kill": 1}, "started": "old"}
current = m["cgroup_memory"](d)
now = {"traffic": {**current, "started": "old"}, "places": {**current, "started": "new"}}
m["report_memory"]({"stack": now, "host_memory": m["host_memory"](d / "meminfo")},
                   {"stack": {"traffic": old, "places": old}})
`,
        script,
        dir,
      ],
      { encoding: "utf8" },
    );
    expect(report).toContain("8 MiB available of 16 MiB, 1 MiB swap used");
    expect(report).toMatch(/traffic +1 +2 +4 +5 +- +\+3 +\+1 +\+0/);
    expect(report).toMatch(/places +1 +2 +4 +5 +- +951 +3 +1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("sizes each extract and shared dump once, without fetching their bodies", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-size-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const ring = [
      [5, 50],
      [5.1, 50],
      [5.1, 50.1],
      [5, 50],
    ];
    const island = [
      [-19.93, 34.05],
      [31.93, 34.05],
      [31.93, 71.96],
      [-19.93, 34.05],
    ];
    const features = [
      ...extracts,
      "europe/one",
      "europe/two",
      "asia/unlisted",
      "asia/subregion",
    ].map((path) => {
      const file = path.endsWith("/one") ? path : `${path}/${path.split("/").at(-1)}`;
      return {
        properties: {
          urls: { pbf: `https://download.geofabrik.de/${file}-latest.osm.pbf` },
          "iso3166-1:alpha2": path.endsWith("subregion") ? undefined : ["AA"],
        },
        geometry: path.endsWith("/two")
          ? { type: "MultiPolygon", coordinates: [[ring], [island]] }
          : { type: "Polygon", coordinates: [ring] },
      };
    });
    writeFileSync(join(dir, "outlines.json"), JSON.stringify({ features }));
    writeFileSync(
      join(bin, "curl"),
      `#!/bin/bash
if [[ "$*" == *index-v1.json ]]; then cat outlines.json; exit; fi
if [[ "$*" == *builds.json ]]; then
  echo '[{"key":"v4.pmtiles","version":"4.0"},{"key":"wrong.pmtiles","version":"5.0"}]'
  exit
fi
[[ "$1" == *I* ]] || exit 1
echo "$*" >> calls
printf 'HTTP/1.1 302 Found\\r\\nContent-Length: 42\\r\\nHTTP/2 200\\r\\n'
[[ -n "$MISSING" ]] || printf 'content-length: 1000000000\\r\\n'
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(bin, "pmtiles"),
      `#!/bin/bash
[[ $1 == extract && "$*" == *--dry-run* ]] || exit 1
[[ "$*" == *--bbox=${tilesBbox}* || "$*" == *--bbox=-20,34,32,72* || "$*" == *--bbox=-20.0,34.0,32.0,72.0* ]] || exit 1
case "$*" in
  *v4.pmtiles*) echo "for an archive size of 21 GB" ;;
  *--maxzoom=12*) echo "for an archive size of 750 MB" ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o755 },
    );
    const measure = (missing = "", ...args: string[]) =>
      spawnSync("bash", [resolve(import.meta.dirname, "../measure-region.sh"), ...args], {
        cwd: dir,
        env: { OWM_DATA: dir, PATH: `${bin}:${process.env.PATH}`, MISSING: missing },
        encoding: "utf8",
      });
    const suggestions = measure("", "--suggest", "--add", "europe/one");
    expect(suggestions.status, suggestions.stderr).toBe(0);
    // The subregion has no country code. The second country has an island outside the box.
    expect(suggestions.stdout.trim()).toBe("AA asia/unlisted");
    const wide = measure("", "--suggest", "--bbox", "-20,34,32,72", "--add", "europe/one");
    expect(wide.status, wide.stderr).toBe(0);
    expect(wide.stdout.trim().split("\n")).toEqual(["AA asia/unlisted", "AA europe/two"]);
    const ok = measure();
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout.trim()).toBe(
      `--scenario candidate ${extracts.length} ${photon.length} 21 0.75`,
    );
    const calls = readFileSync(join(dir, "calls"), "utf8");
    expect(calls.trim().split("\n")).toHaveLength(extracts.length + photon.length);
    expect(calls.match(/photon-dump-switzerland-liechtenstein-/g)).toHaveLength(1);
    expect(calls).toContain("europe/luxembourg-latest.osm.pbf");
    const add = ["--add", "europe/one=europe/both", "--add", "europe/two=europe/both"];
    expect(measure("", ...add).stderr).toContain("needs --bbox");
    expect(measure("", ...add, "--bbox", "4,49,6,51").stderr).toContain("include the current map");
    expect(measure("", "--add", "a=b=c").stderr).toContain("expected --add");
    const missing = measure("", "--add", "europe/unlisted", "--bbox", "auto");
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("No Geofabrik outline for europe/unlisted");
    expect(readFileSync(join(dir, "calls"), "utf8")).toBe(calls);
    const larger = measure("", ...add, "--add", "europe/one=europe/both", "--bbox", "-20,34,32,72");
    expect(larger.status, larger.stderr).toBe(0);
    expect(larger.stdout.trim()).toBe(
      `--scenario candidate ${extracts.length + 2} ${photon.length + 1} 21 0.75`,
    );
    expect(larger.stderr).toContain("--bbox=-20,34,32,72");
    const automatic = measure("", ...add, "--bbox", "auto");
    expect(automatic.status, automatic.stderr).toBe(0);
    expect(automatic.stdout).toBe(larger.stdout);
    expect(automatic.stderr).toContain("--bbox=-20.0,34.0,32.0,72.0");
    const redirected = measure("1");
    expect(redirected.status).not.toBe(0);
    expect(redirected.stderr).toContain("missing Content-Length");
    expect(redirected.stdout).toBe("");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("projects an additional region from its combined input sizes", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-scenario-"));
  try {
    mkdirSync(join(dir, "tiles"));
    // Sparse fixtures keep the test small.
    execFileSync("truncate", ["-s", "2000000000", join(dir, "tiles/basemap.pmtiles")]);
    const report = execFileSync(
      "python3",
      [
        "-I",
        script,
        "--data",
        dir,
        "--base",
        "reference",
        "--scenario",
        "reference",
        "1",
        "1",
        "2",
        "1",
        "--scenario",
        "larger",
        "2",
        "1",
        "5",
        "1",
      ],
      { encoding: "utf8" },
    );
    expect(report).toMatch(/component.*reference +larger\nbasemap.*2\.00 +5\.00/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("counts a live archive only once and keeps old links and build caches out of projections", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-footprint-"));
  try {
    const sources = join(dir, "tiles/offline/.sources");
    mkdirSync(sources, { recursive: true });
    const map = join(dir, "tiles/basemap.pmtiles");
    writeFileSync(map, "12345");
    linkSync(map, join(sources, "map.live.pmtiles"));
    writeFileSync(join(sources, "map.old.pmtiles"), "123");
    const pois = join(dir, "tiles/pois.pmtiles");
    writeFileSync(pois, "123456");
    linkSync(pois, join(sources, "pois.live.pmtiles"));
    writeFileSync(join(sources, "pois.old.pmtiles"), "12");
    mkdirSync(join(dir, "overture/search"), { recursive: true });
    writeFileSync(join(dir, "overture/search/places.jsonl"), "1234567");
    writeFileSync(join(dir, "overture/places.geojsonl"), "12345678");
    const graph = join(dir, "valhalla/valhalla_tiles.tar");
    mkdirSync(join(dir, "valhalla"));
    execFileSync("python3", [
      "-I",
      "-c",
      'import tarfile,sys; tarfile.open(sys.argv[1],"w").close()',
      graph,
    ]);
    linkSync(graph, join(sources, "routing.tar"));
    writeFileSync(join(sources, "routing.tar.packed"), "12");
    writeFileSync(join(sources, "routing.old.tar"), "1234");
    writeFileSync(join(sources, "routing.old.tar.packed"), "12");
    writeFileSync(join(sources, "routing.old.tar.packed.idx"), "1");
    writeFileSync(join(dir, "valhalla/region.osm.pbf"), "1234");
    writeFileSync(join(dir, "valhalla/timezones.sqlite"), "123");
    writeFileSync(join(dir, "valhalla/admins.sqlite"), "12");
    mkdirSync(join(dir, "valhalla-elevation"));
    writeFileSync(join(dir, "valhalla-elevation/tile.hgt"), "1");
    const recipe = (name: string) => JSON.stringify({ sources: [{ path: `.sources/${name}` }] });
    writeFileSync(
      join(dir, "tiles/offline/regions.json"),
      JSON.stringify({
        regions: [
          { id: "lu", built: "a" },
          { id: "ch", built: "b" },
        ],
      }),
    );
    writeFileSync(join(dir, "tiles/offline/lu.a.pmtiles.virtual"), recipe("map.old.pmtiles"));
    writeFileSync(join(dir, "tiles/offline/ch.b.pmtiles.virtual"), recipe("map.live.pmtiles"));
    writeFileSync(join(dir, "tiles/offline/ch.b.pois.pmtiles.virtual"), recipe("pois.old.pmtiles"));
    // A previously built region with no listing does not pin the old map.
    writeFileSync(join(dir, "tiles/offline/extra.c.pmtiles.virtual"), recipe("map.old.pmtiles"));
    writeFileSync(join(dir, "tiles/shields.pmtiles"), "1234");
    writeFileSync(join(dir, "tiles/transit.pmtiles"), "12");
    mkdirSync(join(dir, "addresses"));
    writeFileSync(join(dir, "addresses/raw"), "123");
    for (const [cache, staging, file] of [
      ["osm", ".merge", "one-latest.osm.pbf"],
      ["photon", ".import", "one.jsonl.zst"],
    ] as const) {
      mkdirSync(join(dir, cache, staging), { recursive: true });
      writeFileSync(join(dir, cache, file), "12345");
      linkSync(join(dir, cache, file), join(dir, cache, staging, file));
      writeFileSync(join(dir, cache, staging, "two.part"), "12");
    }
    const result = JSON.parse(
      execFileSync(
        "python3",
        [
          "-I",
          "-c",
          'import runpy, json, sys; print(json.dumps(runpy.run_path(sys.argv[1])["measure"](sys.argv[2])))',
          script,
          dir,
        ],
        { encoding: "utf8" },
      ),
    );
    expect(result.components).toMatchObject({
      basemap: 5,
      "extra POI tiles": 6,
      "Overture search input": 7,
      "offline: old archives": 12,
      "offline: extra POIs": recipe("pois.old.pmtiles").length,
      "offline: packed store": 2,
      "offline: maps": 2 * recipe("map.old.pmtiles").length + recipe("map.live.pmtiles").length,
      "routing admins": 2,
      "routing support files": 3,
      "road shields": 4,
      "transit lines": 2,
    });
    expect(result.detail["offline recipes"]).toBe(4);
    expect(result.detail["regions using old archives"]).toEqual(["ch", "lu"]);
    expect(result.inputs["address registers"]).toBe(3);
    expect(result.inputs["Overture map input"]).toBe(8);
    expect(result.inputs["merged OSM"]).toBe(4);
    expect(result.inputs["OSM extracts"]).toBe(5);
    expect(result.inputs["OSM merge downloads"]).toBe(2);
    expect(result.inputs["Photon dumps"]).toBe(5);
    expect(result.inputs["Photon import downloads"]).toBe(2);
    const out = execFileSync("python3", ["-I", script, "--data", dir], { encoding: "utf8" });
    expect(out).toContain("Listed downloads using old archives: ch, lu");
    expect(out).toContain("served subtotal");
    expect(out.split("projection, GB")[1]).toContain("transit lines");
    expect(out).toContain("No monthly estimate");
    expect(out).toContain("current offline data");
    expect(out).not.toContain("without OSM extracts");
    expect(out).not.toContain("left for other data");
    expect(out.split("projection, GB")[1]).not.toMatch(/old archives|address registers/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("reserves the largest overlapping stage, including the old archives pinned during publication", () => {
  // 50 GiB live, 43 GiB staged, 10 GiB of cached dumps. The search import
  // reserves 25 GiB (including the new 5 GiB search index).
  const result = JSON.parse(
    execFileSync(
      "python3",
      [
        "-I",
        "-c",
        `
import json, runpy, sys
budget = runpy.run_path(sys.argv[1])["update_budget"]
g = 1024**3
parts = {"basemap":20, "terrain":5, "world overview":1, "road shields":1,
         "routing tiles":11, "search index":5, "offline: search":7}
def run(recipes):
    estimate = budget({k:v*g for k,v in parts.items()}, 10*g, recipes, 104*g)
    return {k:v/g for k,v in estimate.items()}
print(json.dumps([run(True),run(False)]))
`,
        script,
      ],
      { encoding: "utf8" },
    ),
  );
  expect(result[0]).toMatchObject({
    served: 50,
    "search preflight": 16,
    "staged before swap": 43,
    "staged during import": 63,
    "pinned during offline build": 38,
    "parallel incl. margin": 128,
    "serial incl. margin": 108,
    "serial, release dumps": 98,
    "left for other data (serial)": -4,
    "left after release (serial)": 6,
  });
  expect(result[1]["pinned during offline build"]).toBe(7);
});

// scripts/data/download.sh layers and layers-merge (.github/workflows/region-data.yml): the
// day's dated extracts, checked and resumed, and only what the map layers need of them. Only
// Geofabrik (curl) and osmium (docker) are stubs.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const DAY = "261222";
let root: string;
const path = (file: string) => join(root, "data", file);
const read = (file: string) => readFileSync(file, "utf8");
const calls = () => read(join(root, "curl.log")).trim().split("\n");

/** What Geofabrik has. */
function publish(name: string, content: string, md5 = content) {
  writeFileSync(join(root, "web", `${name}-${DAY}.osm.pbf`), content);
  const sum = createHash("md5").update(md5).digest("hex");
  writeFileSync(join(root, "web", `${name}-${DAY}.osm.pbf.md5`), `${sum}  ${name}\n`);
}

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("bash", [join(root, "scripts/data/download.sh"), ...args], {
    env: { PATH: `${root}/bin:${process.env.PATH}`, OSM_DATE: DAY, ...env },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-layers-"));
  for (const d of ["scripts/data", "bin", "web", "data/osm/boundaries"])
    mkdirSync(join(root, d), { recursive: true });
  for (const f of ["download.sh", "filter-layer.sh"])
    copyFileSync(join(import.meta.dirname, "..", f), join(root, "scripts/data", f));
  writeFileSync(
    join(root, "scripts/data/regions.sh"),
    "GEOFABRIK_EXTRACTS=(europe/a europe/b)\nCOUNTRY_RELATIONS=()\n",
  );
  const stub = (name: string, body: string) =>
    writeFileSync(join(root, "bin", name), `#!/bin/bash\n${body}`, { mode: 0o755 });
  stub("sleep", "exit 0");
  // curl [-C -] [-o file] url: the web folder's files, resumed like the real one
  stub(
    "curl",
    `[[ -z $REFUSE ]] || { echo refused >>"${join(root, "curl.log")}"; exit 7; }
out=""; url=\${!#}; from=0
while (($#)); do [[ $1 == -o ]] && out=$2; shift; done
f="${join(root, "web")}/\${url##*/}"
[[ -f $f ]] || exit 22
[[ -n $out ]] || { cat "$f"; exit; }
[[ -f $out ]] && from=$(stat -c %s "$out")
echo "\${url##*/} from $from" >>"${join(root, "curl.log")}"
# (nothing left to send is no error to curl, a file longer than the server's is)
((from <= $(stat -c %s "$f"))) || exit 33
tail -c +$((from + 1)) "$f" >>"$out"`,
  );
  // osmium in a container: the header's time is the file's first word, a filter marks its input
  stub(
    "docker",
    `if [[ $1 == build ]]; then cat >/dev/null; echo image; exit; fi
args=("$@")
for a in "\${args[@]}"; do case $a in *:/parts*) parts=\${a%%:/parts*} ;; *:/raw:ro) raw=\${a%:/raw:ro} ;; *:/out) out=\${a%:/out} ;; esac; done
if [[ $* == *"osmium merge"* ]]; then
  for a in "\${args[@]}"; do case $a in /parts/*) cat "$parts/\${a#/parts/}" ;; esac; done >"$out/.layers.osm.pbf"
elif [[ $* == *replication_timestamp* ]]; then
  for a in "\${args[@]}"; do case $a in /parts/*) n=$parts/\${a#/parts/} ;; /raw/*) raw=$raw/\${a#/raw/} ;; esac; done
  cut -d' ' -f1 "$raw" >"$n.timestamp"; echo "filtered $(cat "$raw")" >"$n.osm.pbf"
else
  cp "${path("layers/layers.osm.pbf")}" "${path("osm/admin-boundaries.osm.pbf.part")}"
fi`,
  );
  publish("a", "2026-12-22T21:00:00Z aaaa");
  publish("b", "2026-12-22T21:00:00Z bbbb");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("filters each country and merges them, without keeping the extracts", () => {
  const r = run(["layers", "europe/a", "europe/b"]);
  expect(r.code, r.out).toBe(0);
  expect(existsSync(path("layers/parts/a.raw"))).toBe(false);
  // a job run again does nothing twice
  expect(run(["layers", "europe/a"]).out).toContain("a: filtered already");
  expect(calls()).toHaveLength(2);
  const merged = run(["layers-merge"], { OSM_DATE: "" });
  expect(merged.code, merged.out).toBe(0);
  expect(read(path("layers/layers.osm.pbf"))).toBe(
    "filtered 2026-12-22T21:00:00Z aaaa\nfiltered 2026-12-22T21:00:00Z bbbb\n",
  );
  expect(existsSync(path("osm/admin-boundaries.osm.pbf"))).toBe(true);
});

it("keeps the extracts for the merge, and a job run again only downloads what is missing", () => {
  const keep = { LAYERS_KEEP_EXTRACTS: "1" };
  // b fails: what a second try finds is a, and a part of b
  rmSync(join(root, "web", `b-${DAY}.osm.pbf`));
  expect(run(["layers", "europe/a", "europe/b"], keep).code).toBe(1);
  expect(read(path("osm/a-latest.osm.pbf"))).toBe("2026-12-22T21:00:00Z aaaa");
  rmSync(path("layers"), { recursive: true });
  writeFileSync(path("osm/b-latest.osm.pbf.part"), "2026-12-22T");
  publish("b", "2026-12-22T21:00:00Z bbbb");
  const r = run(["layers", "europe/a", "europe/b"], keep);
  expect(r.code, r.out).toBe(0);
  expect(r.out).toContain("complete already");
  expect(calls()).toEqual([`a-${DAY}.osm.pbf from 0`, `b-${DAY}.osm.pbf from 11`]);
  expect(read(path("osm/b-latest.osm.pbf"))).toBe("2026-12-22T21:00:00Z bbbb");
  expect(read(path("layers/parts/a.osm.pbf"))).toBe("filtered 2026-12-22T21:00:00Z aaaa\n");
  expect(read(path("layers/parts/b.osm.pbf"))).toBe("filtered 2026-12-22T21:00:00Z bbbb\n");
});

it.each([
  ["a damaged one", "2026-12-22T21:00:00Z aaXX"],
  ["one that a failed restore cut", "2026-12-22T21"],
  ["a shorter one of another day", "2026-12-21T21:00:00Z a"],
  ["a longer one of another day", "2026-12-21T21:00:00Z aaaaaaaa"],
])("doesn't take a kept extract for the day's: %s", (_, content) => {
  writeFileSync(path("osm/a-latest.osm.pbf"), content);
  const r = run(["layers", "europe/a"], { LAYERS_KEEP_EXTRACTS: "1" });
  expect(r.code, r.out).toBe(0);
  expect(r.out).not.toContain("complete already");
  expect(read(path("osm/a-latest.osm.pbf"))).toBe("2026-12-22T21:00:00Z aaaa");
  expect(read(path("layers/parts/a.osm.pbf"))).toBe("filtered 2026-12-22T21:00:00Z aaaa\n");
});

it("resumes a cut download, and takes a complete one that wasn't checked yet", () => {
  mkdirSync(path("layers/parts"), { recursive: true });
  writeFileSync(path("layers/parts/a.raw.part"), "2026-12-22T");
  writeFileSync(path("layers/parts/b.raw.part"), "2026-12-22T21:00:00Z bbbb");
  const r = run(["layers", "europe/a", "europe/b"]);
  expect(r.code, r.out).toBe(0);
  expect(calls()).toEqual([`a-${DAY}.osm.pbf from 11`]);
  expect(read(path("layers/parts/a.osm.pbf"))).toBe("filtered 2026-12-22T21:00:00Z aaaa\n");
});

it("never takes a file with another MD5", () => {
  publish("a", "2026-12-22T21:00:00Z aaaa", "something else");
  const r = run(["layers", "europe/a"]);
  expect(r.code).toBe(1);
  expect(r.out).toContain("wrong MD5");
  expect(calls()).toHaveLength(5);
  expect(existsSync(path("layers/parts/a.osm.pbf"))).toBe(false);
});

it("gives up at once where Geofabrik refuses the connection", () => {
  const r = run(["layers", "europe/a"], { REFUSE: "1" });
  expect(r.code).toBe(1);
  expect(r.out).toContain("run this on another machine");
  expect(calls()).toHaveLength(2);
});

it("doesn't merge a part of the region, or extracts of different days", () => {
  publish("b", "2026-12-21T21:00:00Z bbbb");
  expect(run(["layers", "europe/a"]).code).toBe(0);
  expect(run(["layers-merge"]).out).toContain("b.osm.pbf (download.sh layers europe/b)");
  expect(run(["layers", "europe/b"]).code).toBe(0);
  const r = run(["layers-merge"]);
  expect(r.code).toBe(1);
  expect(r.out).toContain("the extracts are of different times");
  expect(existsSync(path("layers/layers.osm.pbf"))).toBe(false);
});

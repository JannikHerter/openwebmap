// Exercise the real staging, age checks and renames. Only Geofabrik and osmium are stubs.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let root: string;
const path = (file: string) => join(root, "data", file);
const contents = (file: string) => readFileSync(path(file), "utf8");
const first = "a-latest.osm.pbf";
const second = "b-latest.osm.pbf";
const region = "valhalla/region.osm.pbf";
const compact = { OSM_KEEP_EXTRACTS: "0" };

function run(env: Record<string, string> = {}, countries = "a b", target = "osm") {
  writeFileSync(
    join(root, "scripts/data/regions.sh"),
    `GEOFABRIK_EXTRACTS=(${countries})\nCOUNTRY_RELATIONS=()
CLOSED_LINES=(\${LINES_OF:-}) CLOSED_STAMP="\${PAIRS:-}\${LINES_OF:-}"
country_extract() { [[ $1 == zz ]] || echo "europe/\${1:1}"; }
SEARCH_EXTRACTS=("europe/c/island -" "far/away \${BOXES:-1,2,3,4;5,6,7,8}")
CLOSED_FERRY_PAIRS=(\${PAIRS:-}) CLOSED_FERRY_EXTRACTS=(\${PAIRS:+\${PAIR_IN:-europe/a europe/b}})\n`,
  );
  return spawnSync("bash", [join(root, "scripts/data/download.sh"), target], {
    env: { PATH: `${root}/bin:${process.env.PATH}`, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-osm-"));
  mkdirSync(join(root, "scripts/data"), { recursive: true });
  copyFileSync(join(import.meta.dirname, "../download.sh"), join(root, "scripts/data/download.sh"));
  mkdirSync(join(root, "bin"));
  mkdirSync(path("osm"), { recursive: true });
  writeFileSync(
    join(root, "bin/curl"),
    `#!/bin/bash
set -eu
while [[ $1 != -o ]]; do shift; done
name=$(basename "$2" .part)
echo "$name" >>"${path("downloads")}"
echo "\${VERSION:-}$name" >"$2"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, "bin/docker"),
    `#!/bin/bash
set -eu
if [[ $1 == build ]]; then cat >/dev/null; echo test-image; exit; fi
if [[ $* == *"osmium fileinfo"* ]]; then
  for arg in "$@"; do
    case $arg in
      *:/osm:ro) dir=\${arg%:/osm:ro} ;;
      /osm/*)
        input=$(cat "$dir/\${arg#/osm/}")
        case $input in
          old-*) echo 2026-12-14T20:00:00Z ;;
          undated-*) echo unknown ;;
          *) echo 2026-12-15T21:21:14Z ;;
        esac ;;
    esac
  done
  exit
fi
if [[ $* == *"osmium export"* ]]; then
  for arg in "$@"; do case $arg in *:/out) out=\${arg%:/out} ;; esac; done
  echo "ferry of \${@: -1}" >"$out/ferries.geojsonl"
  exit
fi
if [[ $* == *"osmium cat"* ]]; then
  for arg in "$@"; do case $arg in *:/out) out=\${arg%:/out} ;; esac; done
  echo "lines of \${@: -1}" >"$out/lines.opl"; touch "$out/lines.osm.pbf"
  exit
fi
if [[ $* == *"osmium removeid"* ]]; then
  for arg in "$@"; do
    case $arg in
      *:/osm:ro) dir=\${arg%:/osm:ro} ;;
      *:/out) out=\${arg%:/out} ;;
      /osm/*) name=\${arg#/osm/} ;;
    esac
  done
  ids=" $(sort -u "$out/ids" | xargs)"
  echo "$(<"$dir/$name") without$ids" >"$out/$name"
  exit
fi
if [[ $* == *"osmium extract"* ]]; then
  [[ $* != *" -b \${NO_BOX:-none} "* ]] || exit 1
  while [[ $1 != -b ]]; do [[ $1 != *:/osm ]] || dir=\${1%:/osm}; shift; done
  echo "$2 of $(<"$dir/\${3#/osm/}")" >"$dir/$(basename "$9")"
  exit
fi
if [[ $* != *"osmium merge"* ]]; then
  cp "${path(region)}" "${path("osm/admin-boundaries.osm.pbf.part")}"
  exit
fi
for arg in "$@"; do
  case $arg in
    --output-header=*) echo "$arg" >>"${path("headers")}" ;;
    *:/osm:ro) dir=\${arg%:/osm:ro} ;;
    /osm/*) cat "$dir/\${arg#/osm/}" >>"${path(`${region}.part`)}" ;;
    /out/.closed-ferries/*) cat "${path("valhalla")}/\${arg#/out/}" >>"${path(`${region}.part`)}" ;;
  esac
done
if [[ \${FAIL_MERGE:-0} == 1 ]]; then exit 1; fi
`,
    { mode: 0o755 },
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("download.sh osm", () => {
  it("leaves closed ferries out of the merge, and merges again when the pairs change", () => {
    const node = `#!/bin/bash\n[[ $2 == a-b ]] && cat >"${path("ferries")}" && printf 'w1\\nw2\\n'\n`;
    writeFileSync(join(root, "bin/node"), node, { mode: 0o755 });
    const open = `${first}\n${second}\n`;
    const closed = `${first} without w1 w2\n${second} without w1 w2\n`;
    expect(run().status).toBe(0);
    expect(contents(region)).toBe(open);
    const r = run({ PAIRS: "a-b" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("without 2 ferries (a-b): w1 w2");
    // (a line may have one piece in each extract)
    expect(contents("ferries")).toBe(`ferry of ${first}\nferry of ${second}\n`);
    expect(contents(region)).toBe(closed);
    expect(contents(`osm/${first}`)).toBe(`${first}\n`);
    expect(existsSync(path("valhalla/.closed-ferries"))).toBe(false);
    expect(run({ PAIRS: "a-b" }, "a b", "merge").stdout).toContain("up to date");
    expect(run().status).toBe(0);
    expect(contents(region)).toBe(open);
    expect(existsSync(path("valhalla/region.closed-ferries"))).toBe(false);
    // both countries in one extract, which then is the whole region
    const one = run({ PAIRS: "a-b", PAIR_IN: "europe/a europe/a" }, "a");
    expect(one.status, one.stderr).toBe(0);
    expect(contents(region)).toBe(`${first} without w1 w2\n`);
  });

  it("leaves closed lines out of every extract that has them, and stops if they can't be found", () => {
    // (in the extract of "xa", and its neighbours are "xb" and one that isn't served)
    const node = `#!/bin/bash
[[ $2 == xa:2 && $(cat) == "lines of ${first}" ]] && printf 'way 7\\nway 8\\ncountry xa\\ncountry xb\\ncountry zz\\n'
`;
    writeFileSync(join(root, "bin/node"), node, { mode: 0o755 });
    const r = run({ LINES_OF: "xa:2" }, "a b c");
    expect(r.status, r.stderr).toBe(0);
    expect(contents(region)).toBe(
      `${first} without w7 w8\n${second} without w7 w8\nc-latest.osm.pbf\n`,
    );
    expect(contents("valhalla/region.closed-ferries")).toBe("xa:2\n");
    expect(run({ LINES_OF: "xa:2" }, "a b c", "merge").stdout).toContain("up to date");
    const wrong = run({ LINES_OF: "xa:3" }, "a b c");
    expect(wrong.status).not.toBe(0);
    expect(contents(region)).toContain("without w7 w8");
  });

  it("leaves out ferries and closed lines together", () => {
    const node = `#!/bin/bash
cat >/dev/null
case $2 in
  a-b) printf 'w1\\n' ;;
  xa:2) printf 'way 7\\ncountry xa\\n' ;;
esac
`;
    writeFileSync(join(root, "bin/node"), node, { mode: 0o755 });
    const r = run({ PAIRS: "a-b", LINES_OF: "xa:2" }, "a b c");
    expect(r.status, r.stderr).toBe(0);
    expect(contents(region)).toBe(
      `${first} without w1 w7\n${second} without w1 w7\nc-latest.osm.pbf\n`,
    );
  });

  it("fails when it finds no ferry of a closed pair", () => {
    writeFileSync(join(root, "bin/node"), "#!/bin/bash\ncat >/dev/null\n", { mode: 0o755 });
    const r = run({ PAIRS: "a-b" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("no ferries of a-b");
    expect(existsSync(path(region))).toBe(false);
  });

  it("keeps country extracts by default and reuses the merge", () => {
    expect(run().status).toBe(0);
    expect(contents(`osm/${first}`)).toBe(`${first}\n`);
    expect(contents(`osm/${second}`)).toBe(`${second}\n`);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
    expect(run({}, "a b", "merge").stdout).toContain("up to date");
  });

  it("refreshes only an older cached neighbour before merging an expansion", () => {
    writeFileSync(path(`osm/${first}`), `old-${first}\n`);
    const result = run(compact);
    expect(result.status, result.stderr).toBe(0);
    expect(contents("downloads")).toBe(`${second}\n${first}\n`);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
    expect(contents("headers")).toBe(
      "--output-header=osmosis_replication_timestamp=2026-12-15T21:21:14Z\n",
    );
    expect(contents(`osm/${first}`)).toBe(`old-${first}\n`);
    expect(readdirSync(path("osm/.merge"))).toEqual([]);
  });

  it("keeps the previous merge if fresh extracts still have different replication times", () => {
    expect(run({}, "a").status).toBe(0);
    const failed = run({ VERSION: "old-" });
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain("mixed OSM snapshots");
    const offline = run({}, "a b", "merge");
    expect(offline.status).not.toBe(0);
    expect(offline.stderr).toContain("mixed OSM snapshots");
    expect(contents("downloads")).toBe(`${first}\n${second}\n`);
    expect(contents(region)).toBe(`${first}\n`);
    expect(contents("valhalla/region.inputs")).toBe(`${first}\n`);
    expect(run({}).status).toBe(0);
    expect(contents("downloads")).toBe(`${first}\n${second}\n${second}\n`);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
  });

  it.each(["0", "1"])(
    "detects mixed snapshots in a merge from before the check (OSM_KEEP_EXTRACTS=%s)",
    (OSM_KEEP_EXTRACTS) => {
      writeFileSync(path(`osm/${first}`), `old-${first}\n`);
      writeFileSync(path(`osm/${second}`), `${second}\n`);
      mkdirSync(path("valhalla"));
      writeFileSync(path(region), "mixed\n");
      // That version wrote its list of inputs after the merge.
      const merged = Date.now() / 1000 - 1;
      for (const f of [`osm/${first}`, `osm/${second}`]) utimesSync(path(f), merged, merged);
      utimesSync(path(region), merged, merged);
      writeFileSync(path("valhalla/region.inputs"), `${first} ${second}\n`);
      expect(run({}, "a b", "merge").stderr).toContain("mixed OSM snapshots");
      expect(existsSync(path("downloads"))).toBe(false);
      expect(run({ OSM_KEEP_EXTRACTS, VERSION: "old-" }).stderr).toContain("mixed OSM snapshots");
      expect(contents(region)).toBe("mixed\n");
      expect(contents("valhalla/region.inputs")).toBe(`${first} ${second}\n`);
      expect(run({ OSM_KEEP_EXTRACTS }).status).toBe(0);
      expect(contents(region)).toBe(`${first}\n${second}\n`);
    },
  );

  it("never cleans a linked staging directory", () => {
    writeFileSync(path(`osm/${first}`), "cached\n");
    symlinkSync(path("osm"), path("osm/.merge"));
    expect(run(compact).status).toBe(1);
    expect(contents(`osm/${first}`)).toBe("cached\n");
    expect(existsSync(path("downloads"))).toBe(false);
  });

  it("releases only staged downloads, keeps the same ordered merge and reuses fresh data", () => {
    writeFileSync(path(`osm/${first}`), "cached\n");
    const old = Math.trunc(Date.now() / 1000) - 2 * 86400;
    utimesSync(path(`osm/${first}`), old, old);
    expect(run(compact).status).toBe(0);
    expect(contents(region)).toBe(`cached\n${second}\n`);
    expect(contents("osm/admin-boundaries.osm.pbf")).toBe(contents(region));
    expect(contents("valhalla/region.inputs")).toBe(`${first} ${second}\n`);
    expect(statSync(path("valhalla/region.inputs")).mtimeMs).toBe(old * 1000);
    expect(contents(`osm/${first}`)).toBe("cached\n");
    expect(existsSync(path(`osm/${second}`))).toBe(false);
    expect(run({}, "a b", "merge").stderr).toContain(`osm/${second} — run:`);
    expect(readdirSync(path("osm/.merge"))).toEqual([]);
    expect(run(compact).status).toBe(0);
    expect(contents("downloads")).toBe(`${second}\n`);
    expect(run({ ...compact, MAX_AGE_DAYS: "1" }).status).toBe(0);
    expect(contents("downloads")).toBe(`${second}\n${first}\n${second}\n`);
    expect(contents(`osm/${first}`)).toBe("cached\n");
  });

  it("resumes a failed merge without replacing the old region or downloading twice", () => {
    expect(run(compact, "a").status).toBe(0);
    expect(contents(region)).toBe(`${first}\n`);
    expect(run({ ...compact, FAIL_MERGE: "1" }).status).not.toBe(0);
    expect(contents(region)).toBe(`${first}\n`);
    expect(contents("valhalla/region.inputs")).toBe(`${first}\n`);
    expect(readdirSync(path("osm/.merge")).sort()).toEqual([first, second]);
    expect(run(compact).status).toBe(0);
    expect(contents("downloads")).toBe(`${first}\n${first}\n${second}\n`);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
    expect(readdirSync(path("osm/.merge"))).toEqual([]);
  });

  it("uses newer staged files even when the previous region is still fresh", () => {
    expect(run(compact).status).toBe(0);
    const old = Date.now() / 1000 - 60;
    utimesSync(path(region), old, old);
    expect(run({ ...compact, FORCE: "1", VERSION: "new-", FAIL_MERGE: "1" }).status).not.toBe(0);
    expect(contents(region)).toBe(`${first}\n${second}\n`);
    expect(run(compact).status).toBe(0);
    expect(contents(region)).toBe(`new-${first}\nnew-${second}\n`);
    expect(contents("downloads")).toBe(`${first}\n${second}\n${first}\n${second}\n`);
  });
});

describe("download.sh overseas", () => {
  it("gets the islands once, and only the boxes of a large file", () => {
    const get = (env = {}) => {
      const r = run(env, "a b", "overseas");
      expect(r.status, r.stderr).toBe(0);
      return readdirSync(path("osm/overseas")).sort();
    };
    const files = ["away-1.osm.pbf", "away-2.osm.pbf", "away.boxes", "island.osm.pbf"];
    expect(get()).toEqual(files);
    expect(contents("downloads")).toBe("island.osm.pbf\naway.all\n");
    expect(contents("osm/overseas/away-2.osm.pbf")).toBe("5,6,7,8 of away.all\n");
    // (fresh: neither again)
    expect(get()).toEqual(files);
    expect(contents("downloads")).toBe("island.osm.pbf\naway.all\n");
    // another box in regions.sh: the large file again
    get({ BOXES: "1,2,3,4;5,6,7,9" });
    expect(contents("downloads")).toBe("island.osm.pbf\naway.all\naway.all\n");
    expect(contents("osm/overseas/away-2.osm.pbf")).toBe("5,6,7,9 of away.all\n");
  });

  it("cuts all boxes again after a run that stopped between them", () => {
    expect(run({}, "a b", "overseas").status).toBe(0);
    const other = { BOXES: "1,2,3,5;5,6,7,9" };
    expect(run({ ...other, NO_BOX: "5,6,7,9" }, "a b", "overseas").status).not.toBe(0);
    // (the first box is the new one by now, the second still the old one: back to the old boxes, neither is taken for
    // what it was)
    expect(run({}, "a b", "overseas").status).toBe(0);
    expect(contents("osm/overseas/away-1.osm.pbf")).toBe("1,2,3,4 of away.all\n");
    expect(contents("osm/overseas/away-2.osm.pbf")).toBe("5,6,7,8 of away.all\n");
  });
});

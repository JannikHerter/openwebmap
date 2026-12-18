// Real local/remote member selection, checks and publication. Only the OSM tools
// and the historical HTTPS response are fixtures. No network or local map data.
import { spawnSync } from "node:child_process";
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

const when = "2026-12-15T21:21:14Z";
const endpoint = "https://example.invalid/interpreter";
const direct = `<relation id="90">
  <member type="way" ref="11" role="outer"/><member type="way" ref="12" role="outer"/>
  <member type="node" ref="2" role="label"/><member type="relation" ref="999" role="subarea"/>
  <tag k="admin_level" v="2"/><tag k="ISO3166-1" v="DE"/>
</relation>`;
const local = `<node id="1" lat="2" lon="1"/><node id="2" lat="3" lon="1"/>
  <node id="3" lat="3" lon="2"/><way id="11"><nd ref="1"/><nd ref="4"/><nd ref="3"/></way>`;
const extra = `<node id="4" lat="1" lon="1.5"/>
  <way id="12"><nd ref="3"/><nd ref="2"/><nd ref="4"/><nd ref="1"/></way>`;
let site: string;
const path = (file: string) => join(site, file);
const read = (file: string) => readFileSync(path(file), "utf8");
const archive = "data/osm/admin-boundaries.osm.pbf";
function run(url = endpoint, force = false) {
  return spawnSync("bash", ["scripts/data/download.sh", "boundaries"], {
    cwd: site,
    env: {
      PATH: `${path("bin")}:${process.env.PATH}`,
      OSM_BOUNDARY_OVERPASS: url,
      FORCE: force ? "1" : "0",
      FIXTURE: site,
    },
    encoding: "utf8",
    timeout: 10_000,
  });
}

beforeEach(() => {
  site = mkdtempSync(join(tmpdir(), "owm-borders-"));
  for (const dir of ["scripts/data", "data/valhalla", "data/osm", "bin"]) {
    mkdirSync(path(dir), { recursive: true });
  }
  for (const script of ["download.sh", "complete-boundaries.py"]) {
    copyFileSync(join(import.meta.dirname, "..", script), path(`scripts/data/${script}`));
  }
  writeFileSync(path("scripts/data/regions.sh"), "COUNTRY_CODES=(de)\nCOUNTRY_RELATIONS=(90)\n");
  writeFileSync(path("data/valhalla/region.osm.pbf"), "roads");
  writeFileSync(path("date"), when);
  writeFileSync(path("roots.osm"), `<osm>${direct}</osm>`);
  writeFileSync(path("geometry.osm"), `<osm>${local}</osm>`);
  writeFileSync(path("reply.osm"), `<osm>${extra}</osm>`);
  writeFileSync(
    path("bin/docker"),
    `#!/bin/bash
set -eu
if [[ $1 == build ]]; then cat >/dev/null; echo test-image; exit; fi
for arg; do if [[ "$arg" == *:/osm ]]; then cd "\${arg%:/osm}"; fi; done
case "$*" in
 *tags-filter*) cp "$FIXTURE"/{date,roots.osm} .; echo local >local.osm.pbf ;;
 *getid*) cp members.ids "$FIXTURE/"; cp "$FIXTURE/geometry.osm" . ;;
 *apply-changes*) cat local.osm.pbf patch.osm >complete.osm.pbf ;;
 *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  writeFileSync(
    path("bin/curl"),
    `#!/bin/bash
set -eu
[[ $* == *'data@members.ql'* && $* == *'${endpoint}' ]]
cat members.ql >> "$FIXTURE/requests"
cp "$FIXTURE/reply.osm" members.osm
`,
    { mode: 0o755 },
  );
});
afterEach(() => rmSync(site, { recursive: true, force: true }));

it("requests only missing members once, at the same time as the roads", () => {
  writeFileSync(path("reply.osm"), `<osm><node id="2" lon="9" lat="9"/>${extra}</osm>`);
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(read("members.ids")).toBe("n2\nw11\nw12\n");
  const query = `[out:xml][timeout:120][date:"${when}"];(way(id:12);node(w);node(id:4););out body;`;
  expect(read("requests")).toBe(query);
  expect(read(archive)).toContain('way id="12"');
  expect(read(archive)).not.toContain('node id="2"');
  expect(run().stdout).toContain("up to date");
  expect(read("requests")).toBe(query);
  writeFileSync(path("data/valhalla/region.osm.pbf"), "different roads");
  expect(run().status).toBe(0);
  expect(read("requests")).toBe(query + query);
});

it("works entirely offline for complete borders, and detects an open ring", () => {
  writeFileSync(path("geometry.osm"), `<osm>${local}${extra}</osm>`);
  expect(run("offline").status).toBe(0);
  expect(read(archive)).toBe("local\n");
  writeFileSync(path("geometry.osm"), `<osm>${local}${extra.replace('ref="1"', 'ref="2"')}</osm>`);
  expect(run("offline", true).stderr).toContain("open country outline");
  expect(read(archive)).toBe("local\n");
  expect(existsSync(path("requests"))).toBe(false);
});

it("leaves the previous archive alone on a missing date, wrong ISO or incomplete response", () => {
  writeFileSync(path(archive), "previous");
  expect(run("offline").status).not.toBe(0);
  writeFileSync(path("date"), "");
  expect(run().stderr).toContain("common replication timestamp");
  writeFileSync(path("date"), when);
  writeFileSync(path("roots.osm"), `<osm>${direct.replace("DE", "AT")}</osm>`);
  expect(run().stderr).toContain("unexpected country relation");
  expect(existsSync(path("requests"))).toBe(false);
  writeFileSync(path("roots.osm"), `<osm>${direct}</osm>`);
  writeFileSync(path("reply.osm"), "<osm><remark>query timed out</remark></osm>");
  expect(run().stderr).toContain("query timed out");
  writeFileSync(path("reply.osm"), `<osm>${extra.replace(/<node[^>]*\/>/, "")}</osm>`);
  expect(run().stderr).toContain("incomplete or unexpected");
  expect(read(archive)).toBe("previous");
});

it("checks each ring role separately and refuses conflicting memberships", () => {
  writeFileSync(path("geometry.osm"), `<osm>${local}${extra}</osm>`);
  const hole = direct.replace('ref="12" role="outer"', 'ref="12" role="inner"');
  writeFileSync(path("roots.osm"), `<osm>${hole}</osm>`);
  expect(run("offline").stderr).toContain("open country outline");
  writeFileSync(path("roots.osm"), `<osm>${hole.replace('ref="12"', 'ref="11"')}</osm>`);
  expect(run("offline").stderr).toContain("duplicate way");
  expect(existsSync(path(archive))).toBe(false);
});

it("refuses lagging, malformed and deleted historical objects before applying them", () => {
  const invalid = [
    [`<meta osm_base="2026-12-15T21:21:13Z"/>${extra}`, "older than the road extracts"],
    [extra.replace('lat="1"', ""), "invalid lat"],
    [extra.replace('lat="1"', 'lat="150"'), "invalid lat"],
    [extra.replace('lon="1.5"', 'lon="NaN"'), "invalid lon"],
    [extra.replace('id="4"', 'id="4" visible="false"'), "deleted node"],
    [extra.replace('id="12"', 'id="12" action="delete"'), "deleted way"],
    [`${extra}<node id="4" lat="1" lon="2"/>`, "duplicate node"],
  ] as const;
  for (const [body, problem] of invalid) {
    writeFileSync(path("reply.osm"), `<osm>${body}</osm>`);
    expect(run().stderr).toContain(problem);
    expect(existsSync(path(archive))).toBe(false);
  }
});

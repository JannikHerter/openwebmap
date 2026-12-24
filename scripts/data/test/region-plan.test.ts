// scripts/data/region-plan.sh: one day that every country has, and groups of about the same
// size; and regions.sh's REGION_COUNTRIES. Only curl (Geofabrik, Protomaps' list) is a stub.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPTS = resolve(import.meta.dirname, "..");
let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-plan-"));
  mkdirSync(join(root, "bin"));
  // Luxembourg's file of 261223 isn't there yet
  writeFileSync(
    join(root, "bin/curl"),
    `#!/bin/bash
case \${!#} in
  *builds.json) echo '[{"key":"20261221.pmtiles","version":"4.1"},{"key":"20261222.pmtiles","version":"5.0"}]'; exit ;;
  *luxembourg-261223*) exit 22 ;;
  *germany*) size=4900000000 ;; *netherlands*) size=1400000000 ;; *belgium*) size=700000000 ;;
  *) size=50000000 ;;
esac
printf 'HTTP/1.1 301 Moved\\r\\nContent-Length: 300\\r\\n\\r\\nHTTP/1.1 200 OK\\r\\nContent-Length: %s\\r\\n\\r\\n' $size`,
    { mode: 0o755 },
  );
  // "$i days ago" from 2026-12-23
  writeFileSync(
    join(root, "bin/date"),
    `#!/bin/bash
[[ $3 =~ ^([0-9])\\ days ]] && echo $((261223 - BASH_REMATCH[1]))`,
    { mode: 0o755 },
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function plan(env: Record<string, string> = {}, groups = "3") {
  const r = spawnSync("bash", [join(SCRIPTS, "region-plan.sh"), groups], {
    env: { PATH: `${root}/bin:${process.env.PATH}`, OWM_DATA: join(root, "data"), ...env },
    encoding: "utf8",
  });
  const out = Object.fromEntries(
    r.stdout
      .trim()
      .split("\n")
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  return { code: r.status, err: r.stderr, out };
}

it("takes the newest day all countries have, and the map style's tile schema", () => {
  const r = plan({ REGION_COUNTRIES: "de nl be lu at ch li" });
  expect(r.code, r.err).toBe(0);
  expect(r.out).toMatchObject({ osm_date: "261222", basemap_build: "20261221.pmtiles" });
  const groups: { id: number; extracts: string }[] = JSON.parse(r.out.groups ?? "");
  expect(groups.map((g) => g.id)).toEqual([0, 1, 2]);
  // Germany is most of it, so it gets a job of its own
  expect(groups[0]?.extracts).toBe("europe/germany");
  expect(groups[1]?.extracts).toBe("europe/netherlands");
  expect(groups.flatMap((g) => g.extracts.split(" "))).toHaveLength(7);
});

it("plans part of the region, and doesn't guess at a country it doesn't know", () => {
  const r = plan({ REGION_COUNTRIES: "be nl" });
  expect(r.out.osm_date).toBe("261223");
  expect(JSON.parse(r.out.groups ?? "")).toEqual([
    { id: 0, extracts: "europe/netherlands" },
    { id: 1, extracts: "europe/belgium" },
  ]);
  const unknown = plan({ REGION_COUNTRIES: "be zz" });
  expect(unknown.code).not.toBe(0);
  expect(unknown.err).toContain("not in EUROPE_TABLE: zz");
});

it("fails when the day asked for is gone", () => {
  const r = plan({ OSM_DATE: "261223" });
  expect(r.code).toBe(1);
  expect(r.err).toContain("no day with all of");
});

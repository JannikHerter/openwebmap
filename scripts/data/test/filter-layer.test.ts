// scripts/data/filter-layer.sh: the layer scripts read an extract that has only what
// LAYER_FILTERS names. A tag one of them asks for that isn't in there would silently be missing
// from its layer, so every filter they write has to be covered by that list.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const SCRIPTS = resolve(import.meta.dirname, "..");

const FILTER = /^[nwr]+\/[a-z_:]+(=[\w,*]+)?$/;

/** The OSM filters (`nwr/shop=mall,…`) on the osmium command lines of a script. */
function filters(script: string) {
  const text = readFileSync(join(SCRIPTS, script), "utf8")
    .replace(/^\s*#.*$/gm, "")
    .replace(/\\\n\s*/g, " ");
  return text
    .split("\n")
    .filter((line) => /tags-filter|filter_layer/.test(line))
    .flatMap((line) => line.split(/\s+/))
    .filter((word) => FILTER.test(word));
}

/** One entry per object type, key and value ("" for any value). */
const entries = (filter: string) => {
  const [types = "", tag = ""] = filter.split("/");
  const [key = "", values = ""] = tag.split("=");
  return [...types].flatMap((t) => values.split(",").map((v) => [t, key, v] as const));
};

const union = execFileSync(
  "bash",
  ["-c", `source "$1" && printf "%s\\n" "\${LAYER_FILTERS[@]}"`, "-", `${SCRIPTS}/filter-layer.sh`],
  { encoding: "utf8" },
)
  .trim()
  .split("\n");
const known = new Set(union.flatMap(entries).map((e) => e.join(" ")));
const missing = (filter: string) =>
  entries(filter).filter(([t, k, v]) => !known.has(`${t} ${k} ${v}`) && !known.has(`${t} ${k} `));

it("has only filters osmium understands", () => {
  expect(union.filter((f) => !FILTER.test(f))).toEqual([]);
});

// how many filters each has, at least: a changed way of writing them must not go unseen
it.each([
  ["build-overlays.sh", 12],
  ["build-venues.sh", 8],
  ["build-facilities.sh", 2],
  ["build-transit-lines.sh", 3],
  ["build-overture.sh", 12],
  ["build-worship-names.sh", 1],
])("covers every filter of %s", (script, atLeast) => {
  const own = filters(script)
    // a second pass over what the first one kept: names, and indoor=* of the indoor layer
    .filter((f) => !/\/((alt|official|short|old)_name|name|disused:name|brand|indoor)$/.test(f));
  expect(own.length).toBeGreaterThanOrEqual(atLeast);
  expect(own.flatMap(missing)).toEqual([]);
});

it("covers the low-emission zones and the boundaries of download.sh", () => {
  const own = filters("download.sh");
  expect(own).toContain("r/boundary=low_emission_zone");
  expect(own).toContain("r/boundary=administrative,political");
  // (closed_ferries and closed_lines read the countries' whole extracts, for the routing graph)
  const wholeExtracts = (
    "w/route=ferry w/ferry w/highway w/route w/man_made=pier w/public_transport " +
    "w/railway=platform r/ISO3166-1 r/status=partially_recognized_state"
  ).split(" ");
  expect(own.filter((f) => !wholeExtracts.includes(f)).flatMap(missing)).toEqual([]);
});

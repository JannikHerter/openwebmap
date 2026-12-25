/**
 * Writes the outlines of the areas that no route may enter (CLOSED_AREAS in regions.sh, and the
 * enclaves of CLOSED_BORDERS) for the apps, which say so instead of asking the router (packages/shared/src/closed-areas.ts and its
 * Android port):
 *
 *   node scripts/data/closed-areas.ts [overpass.json]
 *
 * Without a file it asks Overpass once (~0.5 MB; `OVERPASS` names another server). They are the
 * same boundary relations that closed-lines.ts cuts out of the routing graph. Rerun it when the
 * setting or an outline changes.
 *
 * The enclaves need it although the graph has no way in: their few roads are islands so small that
 * the router puts a stop there on the next larger road, outside, and the route ends kilometres off.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { countryAt } from "../../packages/shared/src/countries.ts";
import type { Position } from "../../packages/shared/src/index.ts";
import { encodePolyline, simplifyLine } from "../../packages/shared/src/polyline.ts";
import type { Relation, Way } from "./country-borders.ts";

/** How far a line may be off (m): houses stand right beside it. */
const TOLERANCE_M = 40;
const PRECISION = 4;

export interface ClosedArea {
  country: string;
  outline: Position[];
}

/** `entries`: as in CLOSED_AREAS, "ge:2", or CLOSED_BORDERS, "am-az:3" or "am-az:3:trunk:1" (its enclaves). */
export function closedAreas(elements: (Way | Relation)[], entries: string[]): ClosedArea[] {
  const ways = new Map(elements.flatMap((e) => (e.type === "way" ? [[e.id, e] as const] : [])));
  const relations = elements.filter((e) => e.type === "relation");
  /** The closed lines that these members of a relation make. */
  const rings = (relation: Relation, members: Relation["members"]): Position[][] => {
    const left = members.map((m) => ways.get(m.ref)).filter((w) => w !== undefined);
    const outlines: Position[][] = [];
    while (left.length) {
      const first = left.shift() as Way;
      const line = first.geometry.map(({ lon, lat }): Position => [lon, lat]);
      const start = first.nodes[0];
      let end = first.nodes.at(-1);
      while (end !== start) {
        const at = left.findIndex((w) => w.nodes[0] === end || w.nodes.at(-1) === end);
        const next = left.splice(at, 1)[0];
        if (at < 0 || !next) throw new Error(`the outline of relation ${relation.id} has a gap`);
        const more = next.geometry.map(({ lon, lat }): Position => [lon, lat]);
        if (next.nodes[0] === end) end = next.nodes.at(-1);
        else {
          more.reverse();
          end = next.nodes[0];
        }
        line.push(...more.slice(1));
      }
      outlines.push(line);
    }
    return outlines;
  };
  const areas = relations.flatMap((relation) => {
    if (relation.tags?.status !== "partially_recognized_state") return [];
    const outlines = rings(
      relation,
      relation.members.filter((m) => m.type === "way" && (m.role === "outer" || m.role === "")),
    );
    // whose it is: most of its outline runs through that country's land
    const count = new Map<string, number>();
    for (const p of outlines.flat()) {
      const code = countryAt(p);
      if (code) count.set(code, (count.get(code) ?? 0) + 1);
    }
    const country = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
    return country ? outlines.map((outline) => ({ country, outline, id: relation.id })) : [];
  });
  /** The neighbour's land inside the country: a hole in the one, and part of the other. */
  const enclaves = (country: string, neighbour: string) => {
    const [around, inside] = [country, neighbour].map((code) =>
      relations.find((r) => r.tags?.["ISO3166-1"]?.toLowerCase() === code),
    );
    if (!around || !inside) throw new Error(`no country relation of ${country} or ${neighbour}`);
    const theirs = new Set(inside.members.map((m) => m.ref));
    const holes = around.members.filter(
      (m) => m.type === "way" && m.role === "inner" && theirs.has(m.ref),
    );
    return rings(around, holes).map((outline, id) => ({ country, outline, id }));
  };
  return entries.flatMap((entry) => {
    const [, country = "", neighbour, wanted] =
      /^([a-z]{2})(?:-([a-z]{2}))?:(\d+)(?::[a-z]+:\d+)?$/.exec(entry) ?? [];
    const own = neighbour
      ? enclaves(country, neighbour)
      : areas.filter((a) => a.country === country);
    const found = new Set(own.map((a) => a.id)).size;
    if (found !== Number(wanted)) throw new Error(`${entry}: OSM has ${found} such areas`);
    return own.map(({ outline }) => {
      // (a closed line has no direction to simplify along: from its middle, then)
      const half = Math.floor(outline.length / 2);
      return {
        country,
        outline: [
          ...simplifyLine(outline.slice(0, half + 1), TOLERANCE_M),
          ...simplifyLine(outline.slice(half), TOLERANCE_M).slice(1),
        ],
      };
    });
  });
}

const CREDIT = `// Generated by scripts/data/closed-areas.ts. Do not edit.
// © OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright`;

export function closedAreaFiles(areas: ClosedArea[]) {
  const rows = areas.map(({ country, outline }) => {
    const [xs, ys] = [outline.map(([x]) => x), outline.map(([, y]) => y)];
    // (rounded outwards)
    const box = [
      Math.floor(Math.min(...xs) * 100) / 100,
      Math.floor(Math.min(...ys) * 100) / 100,
      Math.ceil(Math.max(...xs) * 100) / 100,
      Math.ceil(Math.max(...ys) * 100) / 100,
    ];
    return { country, box, line: JSON.stringify(encodePolyline(outline, PRECISION)) };
  });
  const boxes = `${CREDIT}
/** The country, and the box around each of its closed areas: west, south, east, north. */
export const CLOSED_BOXES: readonly (readonly [string, number, number, number, number])[] = [
${rows.map((r) => `  ["${r.country}", ${r.box.join(", ")}],\n`).join("")}];
`;
  const outlines = `${CREDIT}
/** The outlines in \`CLOSED_BOXES\`' order, in \`encodePolyline\`'s format with precision ${PRECISION}. */
export const CLOSED_OUTLINES = [
${rows.map((r) => `  ${r.line},\n`).join("")}];
`;
  const kt = `${CREDIT}
package org.openwebmap.app.core.geo

/** The country and the outline of each area no route may enter (precision ${PRECISION}). */
internal val CLOSED_OUTLINES = arrayOf(
${rows.map((r) => `    "${r.country}" to ${r.line.replaceAll("$", "\\$")},\n`).join("")})
`;
  return { boxes, outlines, kt };
}

/** `countries`: those whose enclaves we need. */
async function overpass(countries: string[]): Promise<string> {
  const query = `[out:json][timeout:90];
rel[boundary=administrative][status=partially_recognized_state]->.r;.r out body;way(r.r);out geom;
${countries.map((c) => `rel[boundary=administrative][admin_level=2]["ISO3166-1"="${c.toUpperCase()}"]->.c;.c out body;way(r.c:"inner");out geom;`).join("\n")}`;
  const res = await fetch(process.env.OVERPASS ?? "https://overpass-api.de/api/interpreter", {
    method: "POST",
    headers: { "User-Agent": "OpenWebMap data pipeline" },
    body: new URLSearchParams({ data: query }),
  });
  if (!res.ok) throw new Error(`Overpass: HTTP ${res.status}, try again later`);
  return res.text();
}

/**
 * CLOSED_AREAS and the CLOSED_BORDERS with enclaves, also of countries we don't serve yet: the apps
 * ask whether we do. Also where a larger road stays open through an enclave ("am-az:3:trunk:1"):
 * routes lead through on it, but no stop is in there.
 */
export const closedAreaEntries = (): string[] =>
  execFileSync(
    "bash",
    [
      "-ec",
      'source "$1"; echo "$CLOSED_AREAS $CLOSED_BORDERS"',
      "bash",
      join(import.meta.dirname, "regions.sh"),
    ],
    { encoding: "utf8" },
  )
    .split(/\s+/)
    .filter((entry) => /^[a-z-]+:[1-9]/.test(entry));

if (import.meta.main) {
  const file = process.argv[2];
  const entries = closedAreaEntries();
  const borders = entries.flatMap((e) => /^(..)-(..):/.exec(e)?.slice(1) ?? []);
  const answer = JSON.parse(file ? readFileSync(file, "utf8") : await overpass(borders)) as {
    remark?: string;
    elements: (Way | Relation)[];
  };
  if (answer.remark) throw new Error(`Overpass: ${answer.remark}`);
  const areas = closedAreas(answer.elements, entries);
  const { boxes, outlines, kt } = closedAreaFiles(areas);
  const root = join(import.meta.dirname, "../..");
  writeFileSync(join(root, "packages/shared/src/closed-boxes.ts"), boxes);
  writeFileSync(join(root, "packages/shared/src/closed-outlines.ts"), outlines);
  writeFileSync(
    join(root, "apps/android/app/src/main/java/org/openwebmap/app/core/geo/ClosedOutlines.kt"),
    kt,
  );
  console.log(`${areas.length} outlines, ${outlines.length} bytes`);
}

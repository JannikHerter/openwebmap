/**
 * Regenerate the table of the kinds of place a word in the search can ask for ("Spielplatz",
 * "apteka", "dentist"): id, OSM tags and names in the apps' languages. The web app reads the JSON
 * file, the Android app the Kotlin one, and the search's ranking a list of the words with their tags. The kinds and our own words are in place-kinds-list.ts;
 * most names come from iD's tagging schema (ISC licence, © iD Contributors). Run it by hand after
 * a change of the list or for a new release of the schema:
 *
 *   npm pack @openstreetmap/id-tagging-schema && mkdir -p id && tar xf openstreetmap-id-*.tgz -C id
 *   node scripts/data/place-kinds.ts id/package
 *   pnpm fix
 *
 * With GeoNames' towns (https://download.geonames.org/export/dump/cities5000.zip, unpacked) it
 * also lists the words that are a town's name too, for ALSO_NAMES and NEVER_KINDS:
 *
 *   node scripts/data/place-kinds.ts id/package --towns cities5000.txt
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalize } from "../../apps/web/src/search/intent.ts";
import type { KindRow, KindTable } from "../../packages/shared/src/place-kinds.ts";
import {
  ALSO_NAMES,
  ALSO_TAGGED,
  CATEGORY_KINDS,
  KINDS,
  NEVER_KINDS,
  ONE_PER_TOWN,
  RANKED,
  RANKING_WORDS,
  WORDS,
} from "./place-kinds-list.ts";

const LANGS = ["en", "de", "nl", "fr", "tr", "ar", "es", "it", "pl", "pt", "cs", "da", "sv"];
/** Longer names are the schema's descriptions ("Schuhmacher und Schuhreparaturwerkstatt für …"). */
const MAX_WORDS = 4;

export const JSON_DATA = "packages/shared/src/place-kinds.json";
export const KOTLIN_DATA =
  "apps/android/app/src/main/java/org/openwebmap/app/core/model/KindData.kt";
export const SEARCH_WORDS = "engine/crates/owm-search/src/kinds.txt";

type Preset = { name?: string; aliases?: string[] };

/** "Cinema / Movie Theater (indoor)" → "Cinema", "Movie Theater". */
const split = (name: string) =>
  name
    // (translations have invisible direction marks and quotes in them)
    .replace(/\p{Cf}|"/gu, "")
    .replace(/\([^)]*\)/g, " ")
    .split(/\s*[/،]\s*|, /)
    .map((n) => n.replace(/\s+/g, " ").trim())
    .filter((n) => n && n.split(/[\s-]/).length <= MAX_WORDS);

/** The name to show: "Swimming Pool" → "Swimming pool", as the apps write their own labels. */
function shownName(name: string, lang: string): string {
  const words = name.split(" ").map((word, i) => {
    const titleCase = lang === "en" || lang === "tr";
    const lower = titleCase && i > 0 && word !== word.toLocaleUpperCase(lang);
    return lower ? word.toLocaleLowerCase(lang) : word;
  });
  const text = words.join(" ");
  return text.slice(0, 1).toLocaleUpperCase(lang) + text.slice(1);
}

/** Our words of a kind by language, the name to show apart: "en !Pharmacy|drugstore; tr …". */
export function ownWords(id: string): Map<string, { show?: string; words: string[] }> {
  const out = new Map<string, { show?: string; words: string[] }>();
  for (const part of (WORDS[id] ?? "").split(";")) {
    const text = part.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const lang = text.slice(0, 2);
    if (!LANGS.includes(lang) || text[2] !== " " || out.has(lang))
      throw new Error(`${id}: "${text}" doesn't begin with a language of its own`);
    const words = text.slice(3).split("|");
    const show = words.find((w) => w.startsWith("!"))?.slice(1);
    out.set(lang, { ...(show ? { show } : {}), words: words.map((w) => w.replace(/^!/, "")) });
  }
  return out;
}

/** The table, from the unpacked schema's `dist` folder. */
export function buildTable(read: (path: string) => unknown): KindRow[] {
  const presets = read("presets.json") as Record<string, { tags: Record<string, string> }>;
  const presetOf = new Map<string, string>();
  for (const [preset, { tags }] of Object.entries(presets)) {
    const [tag, ...more] = Object.entries(tags).map(([k, v]) => `${k}=${v}`);
    if (tag && !more.length && !presetOf.has(tag)) presetOf.set(tag, preset);
  }
  const names = new Map(
    LANGS.map((lang) => {
      const file = read(`translations/${lang}.json`) as Record<
        string,
        { presets: { presets: Record<string, Preset> } }
      >;
      return [lang, file[lang]?.presets.presets ?? {}];
    }),
  );
  const rows: KindRow[] = [
    ...Object.entries(CATEGORY_KINDS).map(([id, category]) => ({ id, category, names: {} })),
    ...KINDS.map(({ id, tags }) => ({
      id,
      ...(tags.length > 1 ? { tags } : {}),
      ...(RANKED.has(id) ? { ranked: true as const } : {}),
      ...(ONE_PER_TOWN.has(id) ? { onePerTown: true as const } : {}),
      names: {},
    })),
  ];
  // of two kinds with the same word in a language, the first gets it, but one we list for a kind before one
  // that has it from the schema: "stazione" is the train station, not only an alias of the bus station
  const taken = new Map<string, string>();
  const ours = new Map<string, string>();
  for (const { id } of rows)
    for (const [lang, { words }] of ownWords(id))
      for (const word of words) {
        const key = `${lang} ${normalize(word)}`;
        if (!ours.has(key)) ours.set(key, id);
      }
  for (const row of rows) {
    const own = ownWords(row.id);
    const presetIds = [row.id, ...(row.tags ?? []).map((t) => t.replace(":", "="))].flatMap(
      (tag) => presetOf.get(tag) ?? [],
    );
    for (const lang of LANGS) {
      const theirs = [...new Set(presetIds)].flatMap((preset) => {
        const p = names.get(lang)?.[preset];
        return p ? [p.name ?? "", ...(p.aliases ?? [])].flatMap(split) : [];
      });
      const mine = own.get(lang);
      const words = new Map<string, string>();
      for (const word of [...(mine?.show ? [mine.show] : []), ...theirs, ...(mine?.words ?? [])]) {
        const key = normalize(word);
        // the name to show stays, whatever else it means
        const shown = words.size === 0;
        if (key.length < 2 || words.has(key)) continue;
        const owner = taken.get(`${lang} ${key}`) ?? ours.get(`${lang} ${key}`) ?? row.id;
        if (!shown && (NEVER_KINDS.has(key) || owner !== row.id)) continue;
        words.set(key, shown ? shownName(word, lang) : word);
        if (!taken.has(`${lang} ${key}`)) taken.set(`${lang} ${key}`, row.id);
      }
      if (words.size) (row.names as Record<string, string>)[lang] = [...words.values()].join("|");
    }
    if (!row.names.en) throw new Error(`${row.id} has no English name`);
  }
  return rows;
}

/** A line a kind: id, category, tags, its two marks, then each language's words; tabs in between. */
export function kotlinData({ alsoNames, kinds }: KindTable): string {
  const line = ({ id, category = "", tags = [], ranked, onePerTown, names }: KindRow) =>
    [
      id,
      category,
      tags.join(","),
      [ranked ? "ranked" : [], onePerTown ? "onePerTown" : []].flat().join(","),
      ...LANGS.map((lang) => names[lang] ?? ""),
    ]
      .join("\\t")
      .replace(/["$]/g, "\\$&");
  return `// Generated by scripts/data/place-kinds.ts, most names from iD's tagging schema. Do not edit.
// Copyright (c) iD Contributors, ISC License: packages/shared/src/place-kinds.LICENSE.md
package org.openwebmap.app.core.model

internal val KIND_LANGUAGES = listOf(${LANGS.map((l) => `"${l}"`).join(", ")})

internal val KIND_ALSO_NAMES = listOf(
${alsoNames.map((name) => `    "${name}",`).join("\n")}
)

internal val KIND_ROWS = listOf(
${kinds.map((row) => `    "${line(row)}",`).join("\n")}
)

/** Further tags of a kind that only the search's ranking knows. */
internal val KIND_ALSO_TAGGED = mapOf(
${Object.entries(ALSO_TAGGED)
  .map(([id, tags]) => `    "${id}" to "${tags}",`)
  .join("\n")}
)

/** Tags and words that only the search's ranking knows. */
internal val KIND_RANKING_WORDS = listOf(
${RANKING_WORDS.map(({ tags, words }) => `    "${tags.join(",")}\\t${wordList(words).join("|")}",`).join("\n")}
)
`;
}

const wordList = (words: string) => words.split("|").map((word) => word.trim());

/** Shorter ones are as likely the start of a name, and "Bar" and "Spa" are towns. */
const MIN_LETTERS = 4;

/**
 * The words for the ranking (kinds.rs; Kinds.kt picks the same ones from its table), a line a kind with
 * its tags first: whatever the language, so without the towns' names (but `RANKING_WORDS`).
 */
export function searchWords({ alsoNames, kinds }: KindTable): string {
  const names = new Set(alsoNames.map(normalize));
  const rows = kinds.map(({ id, tags = [], names: words }) => ({
    tags: [id, ...tags.map((tag) => tag.replace(":", "=")), ...(ALSO_TAGGED[id]?.split(" ") ?? [])],
    words: Object.values(words)
      .flatMap(wordList)
      .filter((word) => {
        const key = normalize(word);
        return [...key].length >= MIN_LETTERS && !names.has(key);
      }),
  }));
  return [...rows, ...RANKING_WORDS.map((row) => ({ ...row, words: wordList(row.words) }))]
    .map(({ tags, words: kept }) => {
      // (with their accents: the search folds them its own way, and not the Arabic ones)
      const lower = new Set(kept.map((word) => word.toLowerCase().normalize("NFC")));
      return lower.size ? `${[...new Set(tags)].join(",")}\t${[...lower].join("|")}\n` : "";
    })
    .join("");
}

/** Words that are also a town's name, and towns a word begins with (a completion's traps). */
function townReport(rows: KindRow[], file: string) {
  const served = new Set(
    "AL AD AT BE BA BG HR CY CZ DK EE FO FI FR DE GI GR GG HU IS IE IM IT JE XK LV LI LT LU MT MD MC ME NL MK NO PL PT RO SM RS SK SI ES SJ SE CH GB VA".split(
      " ",
    ),
  );
  const towns = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const cells = line.split("\t");
    const [, name = "", , , , , , , country = ""] = cells;
    const people = Number(cells[14] ?? 0);
    if (served.has(country) && !towns.has(normalize(name)))
      towns.set(normalize(name), `${name} (${country}, ${people})`);
  }
  const lists = [
    ...rows.flatMap(({ id, names }) =>
      Object.entries(names).map(([lang, list]) => ({ id: `${lang} ${id}`, list })),
    ),
    ...RANKING_WORDS.map(({ tags, words }) => ({ id: `ranking ${tags[0]}`, list: words })),
  ];
  const words = lists.flatMap(({ id, list }) =>
    wordList(list).map((w) => ({ key: normalize(w), word: `${id}: ${w}` })),
  );
  const known = new Set(ALSO_NAMES);
  console.log("Also a town's name:");
  for (const { key, word } of words)
    if (key.length > 3 && towns.has(key) && !known.has(key))
      console.log(`  ${word}: ${towns.get(key)}`);
  console.log("Completes a town's name (from 5 letters, up to 3 more):");
  const seen = new Set<string>();
  for (const { key, word } of words)
    for (let n = Math.max(5, key.length - 3); n < key.length; n++) {
      const town = towns.get(key.slice(0, n));
      if (town && !seen.has(town) && !known.has(key.slice(0, n))) {
        seen.add(town);
        console.log(`  ${town}: ${word}`);
      }
    }
}

if (import.meta.main) {
  const [dir, flag, towns] = process.argv.slice(2);
  if (!dir) throw new Error("usage: place-kinds.ts <unpacked id-tagging-schema> [--towns <file>]");
  const rows = buildTable((path) => JSON.parse(readFileSync(join(dir, "dist", path), "utf8")));
  const table: KindTable = { alsoNames: ALSO_NAMES, kinds: rows };
  const root = join(import.meta.dirname, "../..");
  writeFileSync(join(root, JSON_DATA), `${JSON.stringify(table, null, 2)}\n`);
  writeFileSync(join(root, KOTLIN_DATA), kotlinData(table));
  writeFileSync(join(root, SEARCH_WORDS), searchWords(table));
  console.log(`${rows.length} kinds`);
  if (flag === "--towns" && towns) townReport(rows, towns);
}

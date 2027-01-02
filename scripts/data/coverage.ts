/**
 * Writes the table of docs/data-sources/coverage.md: which served country has which data beyond
 * the map itself. From the lists the code runs with, and from the notes below, which say what a
 * list doesn't: whether a source is for a whole country. After a new source or country:
 *
 *   node scripts/data/coverage.ts
 *
 * Two pull requests with a new source each must merge without a conflict in the table: git needs
 * an unchanged line between two changed ones. So there is a line between the rows (which only an
 * HTML table allows), and the sum, which every source changes, is printed instead of written.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SourceId } from "@openwebmap/shared";
import { EEA_COUNTRIES } from "../../apps/places/src/air/eea-stations.ts";
import { NETWORKS } from "../../apps/places/src/air/national.ts";
import { FUEL_FEEDS } from "../../apps/places/src/fuel/feeds.ts";
import { type Coverage, IMAGERY_SOURCES, resolveSources } from "../../apps/places/src/imagery.ts";
import { METEOALARM_MEMBERS, OWN_FEEDS } from "../../apps/places/src/weather/meteoalarm.ts";
import { createSources } from "../../apps/traffic/src/sources/all.ts";
import { GAPS } from "../../apps/web/src/transit/coverage.ts";

const ROOT = join(import.meta.dirname, "../..");
export const DOC = join(ROOT, "docs/data-sources/coverage.md");

/** `part`: some regions, cities, roads or operators only, or not everything the column says. */
type Cell = "whole" | "part" | undefined;

// The lists below: one entry per line, sorted, so that two pull requests rarely add at the same place.

/** The traffic sources that aren't for (nearly) all main roads of their country, and where they are. */
const TRAFFIC_PARTS: Partial<Record<SourceId, string>> = {
  a22: "Brenner motorway",
  "attiki-odos": "Attiki Odos motorways around Athens",
  autobahn: "motorways",
  "barcelona-flow": "Barcelona",
  berlin: "Berlin",
  "bison-fute": "toll-free national roads",
  "bison-fute-flow": "toll-free national roads",
  bologna: "Bologna",
  "bordeaux-flow": "Bordeaux",
  brandenburg: "Brandenburg",
  "bw-incidents": "Baden-Württemberg",
  "bw-roadworks": "Baden-Württemberg",
  "charente-maritime": "Charente-Maritime",
  cita: "motorways",
  "cita-flow": "motorways",
  copenhagen: "Copenhagen",
  dortmund: "Dortmund",
  gipod: "Flanders",
  hamburg: "Hamburg",
  "hamburg-flow": "Hamburg",
  "madrid-flow": "Madrid M-30",
  "madrid-works": "Madrid",
  miv: "Flanders",
  paris: "Paris",
  pch: "national and CR roads",
  "rennes-flow": "Rennes",
  salzburg: "Salzburg",
  saxony: "Saxony",
  "schleswig-holstein": "Schleswig-Holstein",
  sct: "Catalonia",
  "south-tyrol": "South Tyrol",
  "strasbourg-flow": "Strasbourg",
  vegvesen: "Norway, continuous notices",
  "vegvesen-flow": "selected main roads",
  verkeerscentrum: "Flanders",
  wales: "Welsh trunk roads",
  zagreb: "Zagreb",
  zurich: "Zürich cantonal roads",
};

/**
 * What only the services' own code knows. A country that isn't named has nothing.
 * charging: `part` = only some of the chargers say whether they are free, or none does.
 * fuel: `part` = national caps or partial station coverage.
 * parking: `part` = some cities, or only some of the car parks of a national source.
 */
const NOTED: Record<"charging" | "fuel" | "parking" | "air", Record<string, Cell>> = {
  charging: {
    be: "part",
    ch: "whole",
    de: "part",
    dk: "part",
    fi: "whole",
    fr: "part",
    gb: "part",
    gr: "whole",
    ie: "whole",
    it: "part",
    li: "whole",
    lt: "whole",
    lu: "whole",
    nl: "whole",
  },
  fuel: {
    be: "part",
    cy: "part",
    is: "part",
    lu: "part",
    ro: "part",
  },
  parking: {
    at: "part",
    be: "part",
    ch: "part",
    de: "part",
    es: "part",
    fi: "part",
    fr: "part",
    hr: "part",
    ie: "part",
    it: "part",
    lu: "part",
    nl: "part",
    no: "part",
    pl: "part",
  },
  air: {
    am: "part", // AirGradient, indicative outdoor sensor points only
    ...Object.fromEntries(NETWORKS.map((n) => [n.country.toLowerCase(), "part" as const])),
    ...Object.fromEntries(EEA_COUNTRIES.map((c) => [c, "part" as const])),
    be: "whole",
    de: "whole",
  },
};

/**
 * MeteoAlarm's countries whose warnings we can place, all or some of them: they carry an outline, or
 * name an administrative area OSM has (weather.md#outlines-from-openstreetmap). The others' areas
 * are codes whose outlines we may not use yet. "part" also for a country with a rule (be, ie, ro)
 * until a real warning for its land was seen.
 */
const WARNING_OUTLINES: Record<string, Cell> = {
  ad: "whole",
  be: "part",
  bg: "whole",
  ch: "whole",
  cy: "part",
  cz: "whole",
  ee: "whole",
  fr: "whole",
  gb: "whole",
  gr: "part",
  hr: "whole",
  hu: "whole",
  ie: "part",
  is: "part",
  it: "whole",
  li: "whole",
  lt: "whole",
  lv: "part",
  md: "part",
  no: "whole",
  pl: "part",
  pt: "part",
  ro: "part",
  rs: "part",
  se: "whole",
  si: "whole",
  sk: "whole",
};

/**
 * Served countries whose land the radars see only partly or not (OPERA, measured 2026-12-25).
 * Less than a tenth missing doesn't count (Serbia, Moldova). A country that isn't listed counts as
 * whole: measure a new one first.
 */
const RADAR_GAPS: Record<string, Cell> = {
  al: "part",
  am: undefined, // outside the composite, as Georgia (2026-12-26)
  bg: "part",
  cy: undefined, // outside the composite
  tr: undefined, // 70 % of it outside, no radar sees the rest
  fo: undefined,
  ge: undefined,
  gr: undefined,
  it: "part", // Radar-DPC adds wet cells only in OPERA gaps, including Vatican City
  mk: undefined,
  va: "part",
  xk: "part",
};

/**
 * Served countries whose aerial photos `imagery-coverage.json` alone would get wrong: it only has
 * outlines of areas with photos, and a source's area can take in a neighbour.
 */
const PHOTO_NOTES: Record<string, Cell> = {
  fi: "part", // Helsinki
  gi: "part", // northern Gibraltar
  hr: "part", // east and south
  is: "part", // east and Öræfi
  md: "part", // south
  no: "part", // one drone survey
  se: "part", // Gothenburg
  va: "whole", // in Lazio's
};

function regionLists(): { served: string[]; timetables: string[] } {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: bash's
  const print = 'source "$1"; echo "${COUNTRY_CODES[@]}"; echo "$TRANSIT_COUNTRIES"';
  const [served = "", timetables = ""] = execFileSync(
    "bash",
    ["-ec", print, "bash", join(import.meta.dirname, "regions.sh")],
    { encoding: "utf8", env: { PATH: process.env.PATH } },
  ).split("\n");
  return { served: served.split(" "), timetables: timetables.split(" ") };
}

/** Notices only or partial predictions even when the timetable covers the country. */
const PARTIAL_REALTIME = new Set(["cz", "de", "fi", "hu", "lu", "no", "pt"]);

interface Feed {
  country: string;
  off?: string;
  waits_for?: string;
  rt?: string[];
  /** Without one the importer leaves `rt` out (transit-feeds.py). */
  rt_licence?: string;
}

/** The open questions that have a yes: feeds waiting for another one aren't imported. */
function answered(): Set<string | undefined> {
  const script = readFileSync(join(import.meta.dirname, "transit-feeds.py"), "utf8");
  return new Set([...script.matchAll(/^ {4}"([\w-]+)": True\b/gm)].map((m) => m[1]));
}

const COLUMNS = [
  "Timetables",
  "Delays",
  "Shared bikes",
  "Closures",
  "Speeds",
  "Aerial photos",
  "Charging",
  "Fuel prices",
  "Parking",
  "Air",
  "Warnings",
  "Rain radar",
] as const;

export function coverage(): { country: string; cells: Cell[] }[] {
  const { served, timetables } = regionLists();
  const yes = answered();
  const feeds = readFileSync(join(import.meta.dirname, "transit-feeds.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Feed)
    .filter((f) => !f.off && (!f.waits_for || yes.has(f.waits_for)));
  // Urban Sharing has a fixed client name. The others with headers need local settings.
  const sharing = new Set(
    readFileSync(join(import.meta.dirname, "sharing-feeds.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { country: string; off?: string; header?: string })
      .filter((s) => !s.off && (!s.header || s.header === "Client-Identifier"))
      .map((s) => s.country),
  );
  const live = (f: Feed) => Boolean(f.rt?.length && f.rt_licence);
  const timetable = (c: string): Cell => {
    // the Swiss file has Liechtenstein's buses
    const from = c === "li" ? "ch" : c;
    if (!timetables.includes(from) || !feeds.some((f) => f.country === from)) return undefined;
    return GAPS.has(c) ? "part" : "whole";
  };
  const delays = (c: string): Cell => {
    const own = feeds.filter((f) => f.country === c);
    if (!timetables.includes(c) || !own.some(live)) return undefined;
    // where timetables are missing, the delays are too
    return own.every(live) && !GAPS.has(c) && !PARTIAL_REALTIME.has(c) ? "whole" : "part";
  };
  const sources = createSources().filter((s) => !s.optIn);
  const traffic = (c: string, ...kinds: string[]): Cell => {
    const own = sources.filter(
      (s) => s.info.country.toLowerCase() === c && s.info.provides.some((p) => kinds.includes(p)),
    );
    if (!own.length) return undefined;
    return own.some((s) => !TRAFFIC_PARTS[s.info.id]) ? "whole" : "part";
  };
  const outlines = JSON.parse(
    readFileSync(join(ROOT, "apps/places/src/imagery-coverage.json"), "utf8"),
  ) as Coverage;
  const withPhotos = new Set(
    resolveSources(IMAGERY_SOURCES, outlines).flatMap((s) => s.source.regions),
  );
  const photos = (c: string): Cell => {
    if (c in PHOTO_NOTES) return PHOTO_NOTES[c];
    const areas = Object.keys(outlines).filter((a) => a.slice(0, 2).toLowerCase() === c);
    const have = areas.filter((a) => withPhotos.has(a));
    return have.length ? (have.length === areas.length ? "whole" : "part") : undefined;
  };
  return served.map((c) => ({
    country: c,
    cells: [
      timetable(c),
      delays(c),
      sharing.has(c) ? "part" : undefined,
      traffic(c, "events", "closures"),
      traffic(c, "flow"),
      photos(c),
      NOTED.charging[c],
      NOTED.fuel[c] ?? (FUEL_FEEDS.some((f) => f.country === c) ? "whole" : undefined),
      NOTED.parking[c],
      NOTED.air[c],
      OWN_FEEDS.includes(c) ? "whole" : METEOALARM_MEMBERS[c] && WARNING_OUTLINES[c],
      c in RADAR_GAPS ? RADAR_GAPS[c] : "whole",
    ],
  }));
}

const SIGN = { whole: "✅", part: "◐" } as const;
const START = "<!-- table: node scripts/data/coverage.ts -->";
const END = "<!-- /table -->";

export function table(rows = coverage()): string {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  // The <tr> and </tr> lines never change: git merges changes in two rows only with such lines between them.
  const row = (cells: string[]) => ["<tr>", cells.join(""), "</tr>"];
  return [
    "<table>",
    ...row(["Country", ...COLUMNS].map((c) => `<th>${c}</th>`)),
    ...rows
      .map((r) => ({ name: names.of(r.country.toUpperCase()) ?? r.country, cells: r.cells }))
      .sort((a, b) => a.name.localeCompare(b.name, "en"))
      .flatMap((r) =>
        row([
          `<td>${r.name.replace("&", "&amp;")}</td>`,
          ...r.cells.map((c) => `<td align="center">${c ? SIGN[c] : "–"}</td>`),
        ]),
      ),
    "</table>",
  ].join("\n");
}

/** How many countries have what. */
function sum(rows: ReturnType<typeof coverage>): string {
  const count = (i: number, kind: Cell) => rows.filter((r) => r.cells[i] === kind).length;
  return [
    `Of ${rows.length} countries:`,
    ...COLUMNS.map((c, i) => `  ${c}: ${count(i, "whole")} ✅ ${count(i, "part")} ◐`),
  ].join("\n");
}

export function withTable(doc: string, rows?: ReturnType<typeof coverage>): string {
  const [before, rest] = doc.split(START);
  const after = rest?.split(END)[1];
  if (before === undefined || after === undefined)
    throw new Error(`${DOC}: no place for the table`);
  return `${before}${START}\n\n${table(rows)}\n\n${END}${after}`;
}

if (import.meta.main) {
  const rows = coverage();
  writeFileSync(DOC, withTable(readFileSync(DOC, "utf8"), rows));
  console.log(sum(rows));
}

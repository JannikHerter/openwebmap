/**
 * Which served country has which data beyond the map itself. From the lists the code runs with, and
 * from the notes below, which say what a list doesn't: whether a source is for a whole country.
 * The web app's build makes its page /coverage from it (apps/web/coverage-page.ts), and this
 * writes the tables of docs/data-sources/coverage.md and of the README. After a new source or
 * country:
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
import { FUEL_FEEDS } from "../../apps/places/src/fuel/feeds.ts";
import { type Coverage, IMAGERY_SOURCES, resolveSources } from "../../apps/places/src/imagery.ts";
import { METEOALARM_MEMBERS, OWN_FEEDS } from "../../apps/places/src/weather/meteoalarm.ts";
import { createSources } from "../../apps/traffic/src/sources/all.ts";
import type { Cell, CountryCoverage, Note, Topic } from "../../apps/web/coverage-page.ts";
import { GAPS } from "../../apps/web/src/transit/coverage.ts";

const ROOT = join(import.meta.dirname, "../..");
export const DOC = join(ROOT, "docs/data-sources/coverage.md");
export const README = join(ROOT, "README.md");

// The lists below: one entry per line, sorted, so that two pull requests rarely add at the same place.

/**
 * The traffic sources that aren't for (nearly) all main roads of their country, and where they are.
 * People read these names on /coverage: apps/web/coverage-texts.ts can translate one (`places`),
 * without that it shows as it is here.
 */
const TRAFFIC_PARTS: Partial<Record<SourceId, string>> = {
  a22: "Brenner motorway",
  autobahn: "motorways",
  "barcelona-flow": "Barcelona",
  "bison-fute": "toll-free national roads",
  "bison-fute-flow": "toll-free national roads",
  "bordeaux-flow": "Bordeaux",
  brandenburg: "Brandenburg",
  "bw-incidents": "Baden-Württemberg",
  "bw-roadworks": "Baden-Württemberg",
  cita: "motorways",
  "cita-flow": "motorways",
  gipod: "Flanders",
  hamburg: "Hamburg",
  "hamburg-flow": "Hamburg",
  miv: "Flanders",
  "rennes-flow": "Rennes",
  saxony: "Saxony",
  "schleswig-holstein": "Schleswig-Holstein",
  sct: "Catalonia",
  "strasbourg-flow": "Strasbourg",
  verkeerscentrum: "Flanders",
};

/**
 * What only the services' own code knows. A country that isn't named has nothing.
 * charging: `part` = only some of the chargers say whether they are free, or none does.
 * fuel: `part` = the state's maximum prices.
 * parking: `part` = some cities, or only some of the car parks of a national source.
 */
const NOTED: Record<"sharing" | "charging" | "fuel" | "parking" | "air", Record<string, Cell>> = {
  sharing: {
    be: "part",
    de: "part",
    lu: "part",
  },
  charging: {
    be: "part",
    ch: "whole",
    de: "part",
    fi: "whole",
    fr: "part",
    gr: "whole",
    ie: "whole",
    li: "whole",
    lt: "whole",
    lu: "whole",
    nl: "whole",
  },
  fuel: {
    be: "part",
    lu: "part",
  },
  parking: {
    be: "part",
    de: "part",
    nl: "part",
  },
  air: {
    be: "whole",
    de: "whole",
  },
};

/**
 * MeteoAlarm's countries whose warnings carry an outline, all or some of them. The others' name
 * their area by a code, and we may not use its outlines yet (weather.md#meteoalarm).
 */
const WARNING_OUTLINES: Record<string, Cell> = {
  ad: "whole",
  ch: "whole",
  ee: "whole",
  fr: "part",
  gb: "whole",
  li: "whole",
  lv: "part",
  no: "whole",
  se: "whole",
  si: "whole",
};

/**
 * Served countries whose land the radars see only partly or not (OPERA, measured 2026-12-25).
 * Less than a tenth missing doesn't count (Serbia, Moldova).
 */
const RADAR_GAPS: Record<string, Cell> = {
  al: "part",
  bg: "part",
  cy: undefined, // outside the composite
  fo: undefined,
  gr: undefined,
  it: "part",
  mk: undefined,
  va: undefined,
  xk: "part",
};

/**
 * Served countries whose aerial photos `imagery-coverage.json` alone would get wrong: it only has
 * outlines of areas with photos, and a source's area can take in a neighbour.
 */
const PHOTO_NOTES: Record<string, Cell> = {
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

/** Realtime feeds with the operators' notices only, no delays. */
const ALERTS_ONLY = new Set(["de"]);

/** Charging stations with plugs and prices only: none says whether it is free. */
const NO_CHARGING_STATES = new Set(["be"]);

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

/** What the traffic sources call it (`provides`). */
const CLOSURES = ["events", "closures"];
const FLOW = ["flow"];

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
] as const satisfies readonly Topic[];
/** The README's: what people ask first. */
const README_COLUMNS: readonly Topic[] = [
  "Timetables",
  "Delays",
  "Closures",
  "Speeds",
  "Charging",
  "Fuel prices",
  "Warnings",
];

export function coverage(): { country: string; cells: Cell[]; notes: (Note | undefined)[] }[] {
  const { served, timetables } = regionLists();
  const yes = answered();
  const feeds = readFileSync(join(import.meta.dirname, "transit-feeds.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Feed)
    .filter((f) => !f.off && (!f.waits_for || yes.has(f.waits_for)));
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
    // where timetables are missing, the delays are too: all of Bulgaria's feeds have them, only Sofia's is there
    return own.every(live) && !GAPS.has(c) && !ALERTS_ONLY.has(c) ? "whole" : "part";
  };
  const sources = createSources().filter((s) => !s.optIn);
  /** The places of a country's sources, `undefined` for one that is for all of it. */
  const trafficPlaces = (c: string, kinds: string[]) =>
    sources
      .filter(
        (s) => s.info.country.toLowerCase() === c && s.info.provides.some((p) => kinds.includes(p)),
      )
      .map((s) => TRAFFIC_PARTS[s.info.id]);
  const traffic = (c: string, kinds: string[]): Cell => {
    const places = trafficPlaces(c, kinds);
    if (!places.length) return undefined;
    return places.includes(undefined) ? "whole" : "part";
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
  /** Why a cell is `part`, where that isn't the same for every country. */
  const note = (c: string, topic: Topic): Note | undefined => {
    if (topic === "Timetables") return GAPS.get(c);
    if (topic === "Delays" && ALERTS_ONLY.has(c)) return "noticesOnly";
    if (topic === "Charging" && NO_CHARGING_STATES.has(c)) return "noStates";
    const kinds = topic === "Closures" ? CLOSURES : topic === "Speeds" ? FLOW : [];
    const places = trafficPlaces(c, kinds).filter((p) => p !== undefined);
    return places.length ? { places: [...new Set(places)].sort() } : undefined;
  };
  const cells = (c: string): Cell[] => [
    timetable(c),
    delays(c),
    NOTED.sharing[c],
    traffic(c, CLOSURES),
    traffic(c, FLOW),
    photos(c),
    NOTED.charging[c],
    FUEL_FEEDS.some((f) => f.country === c) ? "whole" : NOTED.fuel[c],
    NOTED.parking[c],
    NOTED.air[c],
    OWN_FEEDS.includes(c) ? "whole" : METEOALARM_MEMBERS[c] && WARNING_OUTLINES[c],
    c in RADAR_GAPS ? RADAR_GAPS[c] : "whole",
  ];
  return served.map((country) => {
    const row = cells(country);
    return {
      country,
      cells: row,
      notes: COLUMNS.map((topic, i) => (row[i] === "part" ? note(country, topic) : undefined)),
    };
  });
}

/** The same for the page /coverage. */
export const pageCoverage = (): CountryCoverage[] =>
  coverage().map(({ country, cells, notes }) => ({
    country,
    // whose feeds have its data
    feedsOf: country === "li" ? "ch" : country,
    topics: COLUMNS.map((topic, i) => ({ topic, cell: cells[i], note: notes[i] })),
  }));

const SIGN = { whole: "✅", part: "◐" } as const;
const START = "<!-- table: node scripts/data/coverage.ts -->";
const END = "<!-- /table -->";

export function table(rows = coverage(), columns: readonly Topic[] = COLUMNS): string {
  const shown = COLUMNS.flatMap((c, i) => (columns.includes(c) ? [i] : []));
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  // The <tr> and </tr> lines never change: git merges changes in two rows only with such lines between them.
  const row = (cells: string[]) => ["<tr>", cells.join(""), "</tr>"];
  return [
    "<table>",
    ...row(["Country", ...shown.map((i) => COLUMNS[i])].map((c) => `<th>${c}</th>`)),
    ...rows
      .map((r) => ({ name: names.of(r.country.toUpperCase()) ?? r.country, cells: r.cells }))
      .sort((a, b) => a.name.localeCompare(b.name, "en"))
      .flatMap((r) =>
        row([
          `<td>${r.name.replace("&", "&amp;")}</td>`,
          ...shown.map((i) => {
            const cell = r.cells[i];
            return `<td align="center">${cell ? SIGN[cell] : "–"}</td>`;
          }),
        ]),
      ),
    "</table>",
  ].join("\n");
}

/** How many countries have what. */
function sum(): string {
  const rows = coverage();
  const count = (i: number, kind: Cell) => rows.filter((r) => r.cells[i] === kind).length;
  return [
    `Of ${rows.length} countries:`,
    ...COLUMNS.map((c, i) => `  ${c}: ${count(i, "whole")} ✅ ${count(i, "part")} ◐`),
  ].join("\n");
}

/** The text of `file` (DOC or README) with its table as the code has it now. */
export function withTable(file: string): string {
  const [before, rest] = readFileSync(file, "utf8").split(START);
  const after = rest?.split(END)[1];
  if (before === undefined || after === undefined)
    throw new Error(`${file}: no place for the table`);
  const rows = file === README ? table(coverage(), README_COLUMNS) : table();
  return `${before}${START}\n\n${rows}\n\n${END}${after}`;
}

if (import.meta.main) {
  for (const file of [DOC, README]) writeFileSync(file, withTable(file));
  console.log(sum());
}

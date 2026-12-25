/**
 * The public page /coverage: what works in which country, and how fresh it is. A plain page
 * without the app, like the legal pages, readable without JavaScript, in the six full languages.
 *
 * The build writes it from scripts/data/coverage.ts, that is from the lists the services run with:
 * a new source is on it without a change here, and there is no file in the repository that two
 * pull requests could both change. How fresh the data is only the running services know:
 * src/coverage-page/live.ts asks them.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "vite";
import { type CoverageTexts, TEXTS } from "./coverage-texts.ts";
import type { LiveTexts } from "./src/coverage-page/live.ts";

/** The columns of scripts/data/coverage.ts. */
export type Topic =
  | "Timetables"
  | "Delays"
  | "Shared bikes"
  | "Closures"
  | "Speeds"
  | "Aerial photos"
  | "Charging"
  | "Fuel prices"
  | "Parking"
  | "Air"
  | "Warnings"
  | "Rain radar";

/** `part`: some regions, cities, roads or operators only, or not everything the topic promises. */
export type Cell = "whole" | "part" | undefined;

/** Why it is only a part, where that differs between countries. */
export type Note = keyof CoverageTexts["notes"] | { places: string[] };

export interface CountryCoverage {
  /** ISO code in lower case. */
  country: string;
  /** The country whose feeds have its data: itself, but Switzerland for Liechtenstein. */
  feedsOf: string;
  topics: { topic: Topic; cell: Cell; note: Note | undefined }[];
}

export type Language = keyof typeof TEXTS;
export const LANGUAGES = Object.keys(TEXTS) as Language[];

/** What the services' `/v1/sources` call it (`provides`). Aerial photos have no feed. */
const FEEDS: Partial<Record<Topic, string>> = {
  Timetables: "timetables",
  Delays: "realtime",
  "Shared bikes": "sharing",
  Closures: "closures",
  Speeds: "flow",
  Charging: "charging",
  "Fuel prices": "fuel",
  Parking: "parking",
  Air: "air-quality",
  Warnings: "warnings",
  "Rain radar": "radar",
};

const REPOSITORY = "https://github.com/JannikHerter/openwebmap";
const NAMES: Record<Language, string> = {
  en: "English",
  de: "Deutsch",
  nl: "Nederlands",
  fr: "Français",
  tr: "Türkçe",
  ar: "العربية",
};
const path = (lang: Language) => (lang === "en" ? "/coverage" : `/${lang}/coverage`);

const html = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? "&quot;");

/** The page. `script` is where live.ts is: as it is in development, as JavaScript in the build. */
export function page(rows: CountryCoverage[], lang: Language, script = "/coverage.js"): string {
  const t: CoverageTexts = TEXTS[lang];
  const names = new Intl.DisplayNames([lang], { type: "region" });
  const list = new Intl.ListFormat(lang, { type: "unit", style: "short" });
  const { compare } = new Intl.Collator(lang);
  const countries = rows
    .map((row) => ({ ...row, name: names.of(row.country.toUpperCase()) ?? row.country }))
    .sort((a, b) => compare(a.name, b.name));
  const places = (names: string[]) => list.format(names.map((p) => t.places[p] ?? p));
  /** Why it is a part, as plain text. */
  const why = (topic: Topic, note: Note | undefined) =>
    typeof note === "string"
      ? t.notes[note]
      : note
        ? t.only.replace("{places}", () => places(note.places))
        : (t.topics[topic].part ?? "");

  const row = (state: "whole" | "part" | "none", name: string, note = "", feed = "") =>
    `<li class="${state}"${feed && ` data-feed="${feed}"`}><b>${html(name)}</b> <span class="state">${html(t[state])}</span>` +
    `${note && ` <span class="why">${html(note)}</span>`}</li>`;
  const country = ({ country, feedsOf, name, topics }: (typeof countries)[number]) =>
    `<details id="${country}" data-from="${feedsOf}"><summary>${html(name)}</summary>\n<ul class="topics">\n` +
    `${row("whole", t.basics)}\n${topics
      .map(({ topic, cell, note }) =>
        row(
          cell ?? "none",
          t.topics[topic].name,
          cell === "part" ? why(topic, note) : "",
          cell && FEEDS[topic],
        ),
      )
      .join("\n")}\n</ul></details>`;

  const topic = (topic: Topic) => {
    const having = (cell: Cell) =>
      countries.flatMap(({ name, topics }) => {
        const found = topics.find((x) => x.topic === topic && x.cell === cell);
        return found ? [{ name, note: found.note }] : [];
      });
    const line = (label: string, items: string[]) =>
      items.length ? `<p><b>${html(label)}</b> ${items.join(", ")}</p>` : "";
    const { name, about } = t.topics[topic];
    const part = having("part").map(
      ({ name, note }) =>
        `<bdi>${html(name)}</bdi>${note ? ` (${html(typeof note === "string" ? t.notes[note] : places(note.places))})` : ""}`,
    );
    return (
      `<details><summary>${html(name)}</summary>\n<p>${html(about)}</p>\n` +
      `${line(
        t.wholeList,
        having("whole").map((c) => `<bdi>${html(c.name)}</bdi>`),
      )}\n${line(t.partList, part)}\n<p>${html(t.noneElse)}</p></details>`
    );
  };

  const live: LiveTexts = {
    updated: t.updated,
    timetableFiles: t.timetableFiles,
    quiet: t.quiet,
    quietFrom: t.quietFrom,
    quietSome: t.quietSome,
  };
  const [before = "", after = ""] = html(t.lead).split("{n}");
  const [dateBefore = "", dateAfter = ""] = html(t.mapDate).split("{date}");
  return `<!doctype html>
<html lang="${lang}"${lang === "ar" ? ' dir="rtl"' : ""}>
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<meta name="description" content="${html(t.description)}" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<link rel="stylesheet" href="/legal.css" />
<link rel="stylesheet" href="/coverage.css" />
${LANGUAGES.filter((l) => l !== lang)
  .map((l) => `<link rel="alternate" hreflang="${l}" href="${path(l)}" />`)
  .join("\n")}
<title>${html(t.title)} · OpenWebMap</title>
<script type="module" src="${script}"></script>
</head>
<body>
<header>
<a class="home" href="/"><img src="/icon.svg" alt="" width="28" height="28" />OpenWebMap</a>
<nav aria-label="${html(t.languages)}">
${LANGUAGES.filter((l) => l !== lang)
  .map((l) => `<a href="${path(l)}" hreflang="${l}" lang="${l}">${NAMES[l]}</a>`)
  .join("\n")}
</nav>
</header>
<main>
<h1>${html(t.title)}</h1>
<p>${before}<span id="count">${countries.length}</span>${after}</p>
<p><span id="map-date" hidden>${dateBefore}<time></time>${dateAfter} </span>${html(t.mapLater)}</p>
<h2>${html(t.byCountry)}</h2>
<p id="pick" hidden><label>${html(t.country)} <select><option value="">${html(t.allCountries)}</option>
${countries.map((c) => `<option value="${c.country}">${html(c.name)}</option>`).join("\n")}
</select></label></p>
<div id="countries">
${countries.map(country).join("\n")}
</div>
<p class="lead">${html(t.islands)}</p>
<section id="topics">
<h2>${html(t.byTopic)}</h2>
${(countries[0]?.topics ?? []).map((x) => topic(x.topic)).join("\n")}
</section>
<h2>${html(t.more)}</h2>
<ul>
<li><a href="/api/transit/v1/credits?lang=${lang}">${html(t.timetableList)}</a></li>
<li><a href="${REPOSITORY}/blob/main/docs/data-sources/coverage.md">${html(t.details)}</a></li>
<li><a href="${REPOSITORY}/issues">${html(t.missing)}</a></li>
</ul>
</main>
<footer>
<a href="${lang === "de" ? "/impressum" : lang === "en" ? "/legal-notice" : `/${lang}/legal-notice`}">${html(t.legal)}</a>
<a href="${lang === "de" ? "/datenschutz" : lang === "en" ? "/privacy" : `/${lang}/privacy`}">${html(t.privacy)}</a>
</footer>
<script type="application/json" id="live-texts">${JSON.stringify(live).replace(/</g, "\\u003c")}</script>
</body>
</html>
`;
}

const LIVE = "src/coverage-page/live.ts";

/**
 * What the lists in the code say now. By its address, not as an import: Vite would put the
 * traffic and places services' code into every start of its config.
 */
async function rows(): Promise<CountryCoverage[]> {
  const file = join(import.meta.dirname, "../../scripts/data/coverage.ts");
  const { pageCoverage } = await import(/* @vite-ignore */ pathToFileURL(file).href);
  return pageCoverage();
}

export function coveragePage(): Plugin {
  return {
    name: "owm-coverage-page",
    async generateBundle() {
      const all = await rows();
      for (const lang of LANGUAGES)
        this.emitFile({
          type: "asset",
          fileName: `${path(lang).slice(1)}.html`,
          source: page(all, lang),
        });
      const { transformWithOxc } = await import("vite");
      const file = join(import.meta.dirname, LIVE);
      const { code } = await transformWithOxc(await readFile(file, "utf8"), file);
      this.emitFile({ type: "asset", fileName: "coverage.js", source: code });
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split("?")[0];
        const lang = LANGUAGES.find((l) => path(l) === url);
        if (!lang) return next();
        try {
          const text = page(await rows(), lang, `/${LIVE}`);
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(text);
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

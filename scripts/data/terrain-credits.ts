/**
 * Writes whom the terrain's heights come from into the legal pages and docs/data-sources/terrain.md:
 * every publisher in Mapterhorn's list, with its dataset and licence. After a Mapterhorn release
 * (download-terrain.sh says when one of its sources isn't in our list):
 *
 *   node scripts/data/terrain-credits.ts
 *
 * All sources, not only those in our region: the archive's lowest zooms show the whole world. So
 * the list doesn't change when the region grows. The list as downloaded stays in
 * terrain-sources.json, the tests compare the pages with it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { licenseUrl } from "../../packages/shared/src/licenses.ts";

const LIST = "https://download.mapterhorn.com/attribution.json";
const root = join(import.meta.dirname, "../..");
export const SOURCES = join(import.meta.dirname, "terrain-sources.json");
const PUBLIC = join(root, "apps/web/public");
export const PAGES = [
  "impressum.html",
  "legal-notice.html",
  "nl/legal-notice.html",
  "fr/legal-notice.html",
  "tr/legal-notice.html",
  "ar/legal-notice.html",
].map((page) => join(PUBLIC, page));
export const DOC = join(root, "docs/data-sources/terrain.md");

export interface Source {
  source: string;
  name: string;
  producer: string;
  license: string;
  website: string;
  /** Metres. */
  resolution: number;
}

/** Copernicus asks for a text of its own, which the pages have above the list. */
const OWN_TEXT = new Set(["glo30"]);

/** The licence by the name our other credits use, and its text (else Mapterhorn's copy of it). */
export function licence({ source, license }: Pick<Source, "source" | "license">) {
  if (/\b(NC|ND|SA)\b|non.?commercial|no.?deriv|share.?alike|odbl|open database/i.test(license))
    throw new Error(`${source}: "${license}" asks for more than a credit, look at it first`);
  const by =
    /^(?:CC[ -]BY|(?:Creative Commons )?(?:Attribution|Namensnennung))\b.*?\b(\d\.\d)\b/.exec(
      license,
    );
  let name = license;
  if (by) name = `CC BY ${by[1]}`;
  else if (/^(CC0|Creative Commons CCZero)\b/.test(license)) name = "CC0 1.0";
  else if (license === "DL-DE->BY-2.0") name = "dl-de/by-2-0";
  else if (license === "Model license for free reuse") name = "Modellicentie Gratis Hergebruik";
  const copy = `https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/${source}/LICENSE.pdf`;
  return { name, url: licenseUrl(name) ?? copy };
}

const html = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? "&quot;");
const link = (text: string, url: string) => {
  if (!/^https?:\/\//.test(url)) throw new Error(`not a web address: ${url}`);
  return `<a href="${html(url)}">${html(text)}</a>`;
};

/** One line per publisher and licence, with all its datasets. */
export function listItems(sources: Source[], rtl = false): string {
  const groups = new Map<string, { producer: string; licence: string; datasets: Set<string> }>();
  for (const s of sources) {
    if (OWN_TEXT.has(s.source)) continue;
    const { name, url } = licence(s);
    const key = `${s.producer}|${name}`;
    const group = groups.get(key) ?? {
      producer: s.producer,
      licence: link(name, url),
      datasets: new Set(),
    };
    group.datasets.add(link(s.name.trim(), s.website));
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ producer, licence, datasets }) => {
      const line = `${html(producer)}: ${[...datasets].join("; ")} (${licence})`;
      return `        <li>${rtl ? `<bdi dir="ltr">${line}</bdi>` : line}</li>`;
    })
    .join("\n");
}

function table(sources: Source[]): string {
  const cell = (text: string) => text.replaceAll("|", "\\|").trim();
  const rows = sources.map((s) => {
    const { name, url } = licence(s);
    return `| \`${s.source}\` | [${cell(s.name)}](${s.website}) | ${cell(s.producer)} | [${cell(name)}](${url}) | ${s.resolution} |`;
  });
  return [
    "| Mapterhorn id | Dataset | Producer | Licence | Resolution (m) |",
    "|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}

const START = "<!-- terrain-credits.ts writes this list -->";
const END = "<!-- /terrain-credits.ts -->";
/** The file's text with the list between its two comments. */
function withList(text: string, list: string): string {
  const [before, rest, more] = text.split(START);
  const after = rest?.split(END)[1];
  if (before === undefined || after === undefined || more !== undefined)
    throw new Error("the comments around the list are missing");
  // (the closing comment keeps its indent)
  const indent = /\n( *)$/.exec(before)?.[1] ?? "";
  return `${before}${START}\n${list}\n${indent}${END}${after}`;
}

/** Every file that has the list, with what belongs into it. */
export function files(sources: Source[]): Array<{ path: string; text: string }> {
  return [
    ...PAGES.map((path) => ({ path, list: listItems(sources, path.includes("/ar/")) })),
    { path: DOC, list: table(sources) },
  ].map(({ path, list }) => ({ path, text: withList(readFileSync(path, "utf8"), list) }));
}

if (import.meta.main) {
  const answer = await fetch(LIST);
  if (!answer.ok) throw new Error(`${LIST}: ${answer.status}`);
  const sources = ((await answer.json()) as Source[]).map(
    ({ source, name, producer, license, website, resolution }): Source => ({
      source,
      name,
      producer,
      license,
      website,
      resolution,
    }),
  );
  const written = files(sources);
  writeFileSync(SOURCES, `${JSON.stringify(sources, null, 2)}\n`);
  for (const { path, text } of written) writeFileSync(path, text);
  console.log(`Credited ${sources.length} terrain sources.`);
}

import { matches } from "./robots.ts";

/**
 * A site's "no" to text and data mining outside robots.txt: TDMRep (W3C community group), robots
 * metas, and a sentence in the imprint or terms. § 44b (3) UrhG wants a machine-readable one;
 * whether a sentence is that is before the CJEU, so we take it as a no
 * (docs/research/2026-12-website-facts-law.md). Pure.
 */

/** `/.well-known/tdmrep.json`: the addresses it reserves. */
export function parseTdmrep(text: string): (path: string) => boolean {
  let rules: unknown;
  try {
    rules = JSON.parse(text);
  } catch {
    return () => false;
  }
  if (!Array.isArray(rules)) return () => false;
  // the first rule that matches counts
  return (path) => {
    for (const r of rules.slice(0, 1000)) {
      if (typeof r !== "object" || r === null) continue;
      const { location, "tdm-reservation": reserved } = r as Record<string, unknown>;
      if (typeof location === "string" && matches(location, path)) return Number(reserved) === 1;
    }
    return false;
  };
}

export interface PageRules {
  /** The word that says no. */
  reserved?: string;
  /** Facts yes, but none of its words. */
  noSnippet: boolean;
}

/** Headers and `<meta>`s of one page. */
export function pageRules(
  headers: Headers,
  metas: Array<{ name: string; content: string }>,
): PageRules {
  const tdm =
    headers.get("tdm-reservation")?.trim() === "1" ||
    metas.some((m) => m.name === "tdm-reservation" && m.content.trim() === "1");
  const robots = [
    headers.get("x-robots-tag") ?? "",
    ...metas.filter((m) => m.name === "robots").map((m) => m.content),
  ]
    .join(",")
    .toLowerCase();
  const reserved = tdm ? "tdm-reservation" : /\b(noai|noindex|none)\b/.exec(robots)?.[1];
  return {
    ...(reserved ? { reserved } : {}),
    noSnippet: /\bnosnippet\b|max-snippet:\s*0\b/.test(robots),
  };
}

const BANS = [
  /text[- ]?(und|and|&|et|en)[- ]?data[- ]?mining|\bTDM\b.{0,40}(vorbeh|reserv)/i,
  /§\s?44\s?b/i,
  /(automatisiert|automated|geautomatiseerd|automatis[ée])\S*\s(\S+\s){0,4}(auslesen|abruf|auswert|erfass|zugriff|access|extract|collect|verzamel)/i,
  /\b(web[- ]?)?(scraping|scrapen|crawling|crawlen|crawler)\b|\bscrapers?\b/i,
  /(training|trainieren|train)\s(\S+\s){0,5}(k[üu]nstlich|\bKI\b|\bAI\b|artificial|machine learning)/i,
];
const NO =
  /untersag|verbot|nicht (gestattet|erlaubt|zul[äa]ssig)|vorbehalt|behalten uns|widersp|prohibit|forbidden|not (allowed|permitted)|reserve|verboden|niet toegestaan|interdit/i;

/** The sentence of an imprint or of terms that forbids reading the site by machine. */
export function bansMining(text: string): string | undefined {
  // (a sentence can run over lines; one that long is no sentence)
  for (const s of text.replace(/\n/g, " ").split(/(?<=[a-zäöüß]{2}[.!?])\s+/i)) {
    if (s.length > 1200) continue;
    if (BANS.some((re) => re.test(s)) && NO.test(s)) return s.slice(0, 200);
  }
  return undefined;
}

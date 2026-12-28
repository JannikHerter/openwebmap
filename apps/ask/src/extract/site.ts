import vm from "node:vm";
import type { AskCurrency } from "@openwebmap/shared/ask";
import { currencyAt, moneysOn } from "../area.ts";
import type { Doc } from "../crawl/site.ts";
import { type Dish, type Fact, namesPerson, type Place } from "../facts.ts";
import { extractHours, UNCLEAR } from "./hours.ts";
import { extractJsonLd } from "./jsonld.ts";
import { isBranch, type Near, namesOther, signs, speaksOf, trust } from "./match.ts";
import { extractMenu } from "./menu.ts";
import { extractTraits } from "./traits.ts";

/** What is cheap, and what an extra costs, menu.ts knows in these. */
const READ = new Set<AskCurrency>(["EUR", "CHF", "GBP"]);

/** What a website says about one place, out of all its pages. */
export interface Read {
  facts: Fact[];
  dishes: Dish[];
  /** Dishes whose price isn't sure: they only say what is a dish. */
  names: Dish[];
  /** The pages it is from. */
  pages: Doc[];
}

/** Who reads a page: our rules, or a language model's reading that was checked (model.ts). */
export type ReadPage = (doc: Doc) => { facts: Fact[]; dishes: Dish[] };
export const byRules: ReadPage = (doc) => ({
  facts: [...extractTraits(doc), ...extractHours(doc), ...extractJsonLd(doc)],
  dishes: extractMenu(doc),
});

export const shown = (doc: Doc, quote: string) =>
  doc.noSnippet || namesPerson(quote) ? "" : quote;

/**
 * `others`: places that link the same website. A page that names their address, or several
 * towns, says nothing about the hours of this one.
 */
export function readSite(
  place: Place,
  docs: Doc[],
  others: Place[] = [],
  near: Near = {},
  readPage: ReadPage = byRules,
): Read {
  const level = trust(place, docs, near);
  const branch = isBranch(place, near);
  const pages = docs.filter((d) => {
    if (!speaksOf(place, d, level, near)) return false;
    const text = `${d.title}\n${d.text}`;
    return signs(place, text).street || !others.some((o) => signs(o, text).street);
  });
  const facts = new Map<string, Fact>();
  const dishes = new Map<string, Dish>();
  const names: Dish[] = [];
  const hours: Record<"hours" | "kitchen", Fact[]> = { hours: [], kitchen: [] };
  const paidIn = currencyAt(place.lon, place.lat);
  for (const doc of pages) {
    const text = `${doc.title}\n${doc.text}`;
    const alone = level === "own" && !others.some((o) => signs(o, text).street);
    const said = readPage(doc);
    for (const f of said.facts) {
      if (f.type === "trait") {
        // ("100 m vom Bahnhof Biberach, mit Tiefgarage")
        if ((branch || level === "chain") && namesOther(place, f.quote, near)) continue;
        const old = facts.get(f.trait);
        if (!old || (old.type === "trait" && old.value && !f.value))
          facts.set(f.trait, { ...f, quote: shown(doc, f.quote) });
      } else if (alone && (f.type === "hours" || f.type === "kitchen"))
        hours[f.type].push({ ...f, quote: shown(doc, f.quote) });
    }
    // (a menu for guests from over the border: which of its prices are in our money, nobody knows)
    if (!paidIn || !READ.has(paidIn) || moneysOn(text).some((m) => m !== paidIn)) continue;
    // a branch's prices are its own ("speisekarte-kirchheim.pdf")
    if (branch && !speaksOf(place, doc, "chain", near)) continue;
    for (const d of said.dishes) {
      if (d.apart) {
        names.push(d);
        continue;
      }
      const key = `${d.name.toLowerCase()} ${d.price}`;
      if (!dishes.has(key)) dishes.set(key, { ...d, quote: shown(doc, d.quote) });
    }
  }
  for (const type of ["hours", "kitchen"] as const) {
    const [first] = hours[type];
    // two pages with different hours: one is old, and we can't tell which
    // ("Su off" and not a word about Sundays aren't different)
    const open = (f: Fact) =>
      String("value" in f && f.value)
        .split("; ")
        .filter((rule) => !rule.endsWith(" off"))
        .join();
    const unclear = hours[type].some((f) => "value" in f && f.value === UNCLEAR);
    if (first && !unclear && hours[type].every((f) => open(f) === open(first)))
      facts.set(type, first);
  }
  return { facts: [...facts.values()], dishes: [...dishes.values()].slice(0, 400), names, pages };
}

/**
 * Runs `work`, but not for longer than this: a page can be written so that a pattern takes
 * forever on it. (V8 can only be stopped from outside of a script, hence `vm`; it is no sandbox
 * here and doesn't have to be, `work` is ours.)
 */
export function withinMs<T>(ms: number, work: () => T): T | undefined {
  const context = vm.createContext({ work });
  try {
    return vm.runInContext("work()", context, { timeout: ms }) as T;
  } catch (e) {
    if ((e as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return undefined;
    throw e;
  }
}

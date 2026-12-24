import type { Doc } from "../crawl/site.ts";
import { type Dish, quote, type Source } from "../facts.ts";
import { fold } from "./match.ts";
import { outdated } from "./menu.ts";
import { shown } from "./site.ts";
import { NEGATED, sentences } from "./traits.ts";

/**
 * Dishes a page names without a price ("Hausgemachte Maultaschen, Zwiebelrostbraten"). Which
 * words are dishes we learn from the menus we did read, so nobody keeps a list. Pure.
 */

const wordsOf = (text: string) => fold(text).split(/[^a-z]+/);
/** Words on menus that aren't food. */
const NOT_A_DISH =
  /^(unser|frisch|hausg|haus|gross|klein|portion|stuck|person|vegan|vegeta|gluten|scharf|warm|kalt|preis|menu|karte|speise|tages|mittag|abend|woche|montag|diens|mittw|donner|freitag|samst|sonnt|januar|februar|inkl|dazu|oder|ohne|auch|ihrer|liter|flasch|glas$|aller|zusatz|spezial|classic|original|special|extra|gemischt|hausge|serviert|verschied|saison|region|gericht|restaurant|kitchen|house|bistro|stadt|munster|donau|schwab|deutsch|italie|with|from|fresh|homemade|served)/;

/** Words that stand on the menus of at least two places. */
export function dishWords(menus: Dish[][]): Set<string> {
  const seen = new Map<string, number>();
  for (const menu of menus) {
    const own = new Set(
      menu
        .filter((d) => d.course !== "drink" && d.course !== "party")
        .flatMap((d) => wordsOf(d.name))
        .filter((w) => w.length >= 5 && !NOT_A_DISH.test(w)),
    );
    for (const w of own) seen.set(w, (seen.get(w) ?? 0) + 1);
  }
  return new Set([...seen].filter(([, n]) => n > 1).map(([w]) => w));
}

/** How often a word stands on the websites of places to eat, and of all others. */
export interface Spread {
  eating: number;
  others: number;
}

/**
 * Words like "nicht", "direkt" or "buchen" are on menus too. What tells them from food: museums,
 * hairdressers and shops use them half as often as restaurants do, or more.
 */
export function everyday(words: Map<string, Spread>, places: Spread): Set<string> {
  const share = (n: number, of: number) => n / Math.max(1, of);
  return new Set(
    [...words]
      .filter(
        ([, n]) =>
          n.others >= 5 && share(n.others, places.others) >= share(n.eating, places.eating) / 2,
      )
      .map(([w]) => w),
  );
}

/** The dish words on a place's pages, each with the first sentence that has it and no "no". */
export function mentions(docs: Doc[], known: ReadonlySet<string>): Map<string, Source> {
  const out = new Map<string, Source>();
  for (const doc of docs.filter((d) => !outdated(d)))
    for (const s of sentences(doc.text)) {
      let no: boolean | undefined;
      for (const m of s.matchAll(/\p{L}+/gu)) {
        const w = fold(m[0]);
        if (!known.has(w) || out.has(w)) continue;
        no ??= NEGATED.test(s);
        if (no) break;
        out.set(w, {
          url: doc.url,
          quote: shown(doc, quote(s, m.index, m.index + m[0].length)),
          seen: doc.fetchedAt.slice(0, 10),
        });
      }
    }
  return out;
}

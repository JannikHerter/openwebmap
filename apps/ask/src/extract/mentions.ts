import type { Doc } from "../crawl/site.ts";
import type { Dish } from "../facts.ts";
import { fold } from "./match.ts";
import { outdated } from "./menu.ts";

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

/** The dish words on a place's pages, each with the first page that has it. */
export function mentions(docs: Doc[], known: ReadonlySet<string>): Map<string, Doc> {
  const out = new Map<string, Doc>();
  for (const doc of docs.filter((d) => !outdated(d)))
    for (const w of wordsOf(doc.text)) if (known.has(w) && !out.has(w)) out.set(w, doc);
  return out;
}

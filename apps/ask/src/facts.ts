import type { TraitId } from "@openwebmap/shared/ask";

/** A place as our stores know it (OSM or Overture), before any website is read. */
export interface Place {
  /** "n123", "w123", "r123", or "o<uuid>" (Overture). */
  id: string;
  lat: number;
  lon: number;
  tags: Record<string, string>;
  /** Points along the outline of something big, for what is beside it. */
  edge?: Array<[number, number]>;
  /** ... and all over it, for what is in it. */
  inner?: Array<[number, number]>;
}

/** Where a fact stands: the page, its words, and when we read them. */
export interface Source {
  url: string;
  quote: string;
  seen: string;
}

export type Fact = Source &
  (
    | { type: "trait"; trait: TraitId; value: boolean }
    /** A dish the site names without a price, as a folded word. */
    | { type: "mention"; value: string }
    /** OSM's `opening_hours` syntax. */
    | { type: "hours" | "kitchen"; value: string }
  );

export type Course =
  | "main"
  | "starter"
  | "dessert"
  | "drink"
  | "coffee"
  | "side"
  | "kids"
  | "breakfast"
  | "party"
  /** Costs that much on one day of the week, or in one week. */
  | "special"
  /** Costs that much at lunchtime only. */
  | "lunch"
  /** Stands on the evening's menu, where there is another one for lunch. */
  | "dinner"
  | "other";

export interface Dish extends Source {
  name: string;
  /** Everything the menu says about it, for finding a dish by a word. */
  text: string;
  price: number;
  course: Course;
  vegan: boolean;
  vegetarian: boolean;
  /** Whose price it is isn't sure (menu.ts): good for its name only, and never stored. */
  apart?: true;
}

export const QUOTE_MAX = 120;

/** People aren't facts about a place: a line that may name one isn't shown. */
const PERSON =
  /\b(herrn?|frau|inhaber(in)?|gesch[äa]ftsf[üu]hr\S*|chefin|k[üu]chenchef\S*|familie|owner|manager|mrs?|eigenaar)\b[.:,]?\s+\p{Lu}|@|\b0\d{2,5}[ /-]?\d{3,}/iu;
/** "Inhaber: Max Muster", "unser Koch Max Muster", "Sterneköchin Maria Muster" */
const TITLED =
  /(?<!\p{L})(\p{L}*[Kk](och|öchin)|[Ww]irt(in)?|\p{L}*[Gg]astgeber(in)?|\p{L}*[Cc]hef(in|fe)?( de cuisine)?|[Pp]atron(ne)?|[Kk]ok|[Bb]arista|[Kk]onditor(in)?|[Bb]äcker(in)?|(\p{L}+[ct]h?en|\p{L}*[Kk]och|\p{L}*[Kk]onditor|\p{L}*[Bb]äcker|\p{L}*[Mm]etzger|\p{L}*[Bb]rau)?[Mm]eister(in)?|[Ll]eitung|[Bb]etreiber(in)?|[Pp]ächter(in)?|[Ee]igentümer(in)?|[Ss]ommeli(er|ère|erin))[.:,]?\s+(\p{Ll}+\s+)?\p{Lu}[\p{L}'’.-]*\s+(von |van |de )?\p{Lu}/u;
/** "Max Muster, Inhaber" */
const ENTITLED =
  /\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+,? \(?([Ii]nhaber|[Gg]eschäftsführer|[Kk]üchenchef|[Ee]igentümer|[Oo]wner|[Mm]anager|[Cc]hef|[Kk]och|[Kk]öchin)/u;
export const namesPerson = (text: string) =>
  PERSON.test(text) || TITLED.test(text) || ENTITLED.test(text);

/** A sentence cut to what we show: around the words that count, on word borders. */
export function quote(text: string, from = 0, to = from): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= QUOTE_MAX) return t;
  const middle = (from + to) / 2;
  let a = Math.max(0, Math.min(from, Math.round(middle - QUOTE_MAX / 2)));
  let b = Math.min(t.length, a + QUOTE_MAX);
  if (a > 0) a = t.indexOf(" ", a) + 1 || a;
  if (b < t.length) b = Math.max(t.lastIndexOf(" ", b), Math.min(to, t.length));
  return `${a > 0 ? "… " : ""}${t.slice(a, b).trim()}${b < t.length ? " …" : ""}`;
}

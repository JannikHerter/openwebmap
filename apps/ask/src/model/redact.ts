/**
 * Takes out of a question what the language model doesn't need and what may say who somebody is:
 * addresses with a house number, phone numbers, e-mail addresses, links. A word in brackets
 * stands for each, and `restore` puts them back into the query. Names of people can't be told
 * from names of places by rules: the consent text says so.
 */

const STREET =
  "(?:stra(?:ß|ss)e|str\\.?|weg|platz|gasse|allee|ring|damm|ufer|steig|straat|laan|plein|kade|gracht|dreef|singel)";
const NUMBER = "\\d{1,4}\\s?[a-z]?(?:\\s?[-/]\\s?\\d{1,4}\\s?[a-z]?)?";
const PATTERNS: Array<[what: string, re: RegExp]> = [
  ["link", /\bhttps?:\/\/\S+|\bwww\.\S+/giu],
  ["mail", /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/giu],
  // "Hauptstr. 12a", "Lange Straße 3", "Keizersgracht 100"
  [
    "address",
    new RegExp(
      `(?:\\p{Lu}[\\p{L}.-]*\\s){0,2}(?:[\\p{L}-]+${STREET}|(?<=\\s)${STREET})\\s?${NUMBER}(?![\\p{L}\\d])`,
      "giu",
    ),
  ],
  // "12 rue de la Paix", "12 High Street"
  [
    "address",
    new RegExp(
      `(?<!\\d)${NUMBER},?\\s(?:(?:rue|avenue|boulevard|place|chemin|quai|impasse|allée)(?:\\s[\\p{L}'’-]+){1,4}|(?:\\p{Lu}[\\p{L}'’-]*\\s){1,3}(?:street|road|lane|avenue|drive|square)\\b)`,
      "giu",
    ),
  ],
  ["number", /(?<![\d.,:€])\+?\d(?:[\s/().-]?\d){6,}(?![\d.,:€])/gu],
];

const LEAD =
  /^(?:(?:zur|zum|zu|in|im|an|am|auf|bei|beim|nach|von|vom|der|die|den|dem|das|near|at|to|the|bij|de|het|naar)\s)+/iu;

export interface Redacted {
  text: string;
  /** Placeholder → what stood there. */
  taken: Map<string, string>;
}

export function redact(question: string): Redacted {
  const taken = new Map<string, string>();
  let text = question;
  for (const [what, re] of PATTERNS)
    text = text.replace(re, (found) => {
      const mark = `[${what} ${taken.size + 1}]`;
      // "zur Langen Straße 3": the address begins after the "zur"
      const lead = what === "address" ? (LEAD.exec(found)?.[0] ?? "") : "";
      taken.set(mark, found.slice(lead.length));
      return lead + mark;
    });
  return { text, taken };
}

/** Puts back what was taken out, wherever a text of `value` has its placeholder. */
export function restore<T>(value: T, taken: Map<string, string>): T {
  if (!taken.size) return value;
  if (typeof value === "string") {
    let out: string = value;
    for (const [mark, was] of taken) out = out.replaceAll(mark, was);
    return out as T;
  }
  if (Array.isArray(value)) return value.map((v) => restore(v, taken)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, restore(v, taken)])) as T;
  return value;
}

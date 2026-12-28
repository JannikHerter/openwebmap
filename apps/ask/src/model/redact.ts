import type { AskQuery, AskWhere } from "@openwebmap/shared/ask";

/**
 * Takes out of a question what the language model doesn't need and what may say who somebody is:
 * addresses with a house number, phone numbers, e-mail addresses, links. A word in brackets
 * stands for each, and `restore` puts them back into the query. Names of people can't be told
 * from names of places by rules: the consent text says so.
 */

/** In any case, because the patterns tell names by their capital: they can't ignore it. */
const cased = (words: string) =>
  words
    .split("|")
    .flatMap((w) => [w, (w[0] as string).toUpperCase() + w.slice(1), w.toUpperCase()])
    .join("|");
const STREET = `(?:(?:${cased("straße|strasse|weg|platz|gasse|allee|ring|damm|ufer|steig|straat|laan|plein|kade|gracht|dreef|singel")})|(?:${cased("str")})\\.?)`;
const NUMBER = "\\d{1,4}\\s?[a-zA-Z]?(?:\\s?[-/]\\s?\\d{1,4}\\s?[a-zA-Z]?)?";
const AT_THE =
  "(?<!\\p{L})(?:[Aa]m|[Aa]n (?:der|den)|[Aa]uf (?:der|dem)|[Ii]m|[Ii]n (?:der|den)|[Zz]u[mr]|[Uu]nter den|[Hh]inter (?:der|dem)|[Bb]eim) (?!\\p{L}*(?:[Tt]ag|[Aa]bend|[Mm]ittag|[Mm]orgen|woch|Januar|Februar|März|April|Mai|Juni|Juli|August|ember|Oktober|Sommer|Winter|Herbst|Frühling|Jahr|Umkreis|Radius|Nähe|Umgebung|Alter|Schnitt)(?!\\p{L}))";
const CALLED_AFTER =
  "(?:markt|platz|bahnhof|hafen|rathaus|dom|münster|kirche|wall|graben|ufer|berg|tor|brücke|mühle|hof|garten|feld|wald|bach|hang|anger|see|park)";
const HOUSE =
  "(?!20\\d\\d)\\d{1,4}[a-z]?(?![\\p{L}\\d]|[.:,]\\d|\\s?(?:[Uu]hr|€|[Ee]uro|%|°|k?m(?!\\p{L})|Meter|Kilometer|Min|Std|Stunden|Personen|Leute|Kinder|Jahre|Sterne))";
const PATTERNS: Array<[what: string, re: RegExp]> = [
  // "48.3984, 9.9916", "N 48° 23.904' E 9° 59.496'": a point on the map is where somebody is
  [
    "point",
    /(?<![\d.,])[-+]?\d{1,3}[.,]\d{3,}\s*°?\s*[NSEWO]?\s*[,;/ ]\s*[-+]?\d{1,3}[.,]\d{3,}(?:\s*°)?(?:\s*[NSEWO](?!\p{L}))?|(?:(?<!\p{L})[NSEWO]\s*)?\d{1,3}\s*°\s*(?:\d[\d.,'’′"”″]*(?:\s+\d[\d.,'’′"”″]*)*(?:\s*[NSEWO](?!\p{L}))?|[NSEWO](?!\p{L}))/giu,
  ],
  ["link", /\bhttps?:\/\/\S+|\bwww\.\S+/giu],
  ["mail", /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/giu],
  // "Hauptstr. 12a", "Lange Straße 3", "Keizersgracht 100"
  [
    "address",
    new RegExp(
      `(?:[\\p{L}-]+${STREET}|(?:\\p{Lu}[\\p{L}.-]*\\s){1,2}${STREET}|(?<=\\s)${STREET})\\s?${NUMBER}(?![\\p{L}\\d])`,
      "gu",
    ),
  ],
  // "12 rue de la Paix", "12 High Street"
  [
    "address",
    new RegExp(
      `(?<!\\d)${NUMBER},?\\s(?:(?:${cased("rue|avenue|boulevard|place|chemin|quai|impasse|allée")})(?:\\s[\\p{L}'’-]+){1,4}|(?:\\p{Lu}[\\p{L}'’-]*\\s){0,2}[\\p{L}'’-]+\\s(?:${cased("street|road|lane|avenue|drive|square")})(?!\\p{L}|\\sfood))`,
      "gu",
    ),
  ],
  // "12 High St", "123 Main Rd."
  [
    "address",
    /(?<!\d)\d{1,4}[a-zA-Z]?,?\s(?:(?!(?:in|near|at|by|to|from|on|or|and|the|am|pm)\s)\p{L}[\p{L}'’-]*\s){1,3}(?:st|rd|ave|blvd|ln|sq)(?!\p{L}|\.?\s\p{Lu})\.?/giu,
  ],
  // "Am Markt 7", "An der Donau 12a", but not "am Samstag 7 Uhr"
  ["address", new RegExp(`${AT_THE}(?:\\p{Lu}[\\p{L}-]+\\s){1,2}${HOUSE}`, "gu")],
  // ("am markt 7": without a capital only what streets are called after)
  ["address", new RegExp(`${AT_THE}\\p{L}*${CALLED_AFTER}\\s${HOUSE}`, "gu")],
  ["number", /(?<![\d.,:€])\+?\d(?:[\s/().-]?\d){6,}(?![\d.,:€])/gu],
];

const LEAD =
  /^(?:(?:zur|zum|zu|in|im|an|am|auf|bei|beim|nach|von|vom|der|die|den|dem|das|near|at|to|the|bij|de|het|naar)\s)+/iu;

export interface Redacted {
  text: string;
  /** Placeholder → what stood there. */
  taken: Map<string, string>;
}

/** `taken`: what was taken out of another text for the same request. */
export function redact(question: string, taken = new Map<string, string>()): Redacted {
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

/**
 * What the model may know of the question before, which its user may not have agreed to send: what
 * was understood of it. A name, of a place or of a street, is "[name 1]", and what wasn't
 * understood stays here: "12", "High" and "Street" were an address before the rules took it apart.
 */
export function outline(query: AskQuery, taken: Map<string, string>): AskQuery {
  const name = (was: string) => {
    const known = [...taken].find(([, w]) => w === was)?.[0];
    const mark = known ?? `[name ${taken.size + 1}]`;
    taken.set(mark, was);
    return mark;
  };
  const place = (where: AskWhere): AskWhere => ({
    ...where,
    ...("text" in where ? { text: name(where.text) } : {}),
    ...("to" in where ? { to: name(where.to) } : {}),
    ...("from" in where && where.from !== undefined ? { from: name(where.from) } : {}),
  });
  return {
    ...query,
    where: place(query.where),
    stops: query.stops.map((stop) => ({
      ...stop,
      ...(stop.name !== undefined ? { name: name(stop.name) } : {}),
      ...(stop.not?.names ? { not: { ...stop.not, names: stop.not.names.map(name) } } : {}),
      ...(stop.where ? { where: place(stop.where) } : {}),
    })),
    notUnderstood: [],
  };
}

/** Puts back what was taken out, wherever a text of `value` has its placeholder. */
export const restore = <T>(value: T, taken: Map<string, string>): T =>
  everyText(value, (s) => {
    let out = s;
    for (const [mark, was] of taken) out = out.replaceAll(mark, () => was);
    return out;
  });

function everyText<T>(value: T, change: (s: string) => string): T {
  if (typeof value === "string") return change(value) as T;
  if (Array.isArray(value)) return value.map((v) => everyText(v, change)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, everyText(v, change)]),
    ) as T;
  return value;
}

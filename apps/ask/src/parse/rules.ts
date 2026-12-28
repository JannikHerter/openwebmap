import type {
  AskCurrency,
  AskNearby,
  AskNot,
  AskPrice,
  AskQuery,
  AskStop,
  AskTime,
  AskTrait,
  AskWhere,
  TraitId,
} from "@openwebmap/shared/ask";
import { fold } from "../extract/match.ts";
import { fitting, readQuery, shorten } from "../query.ts";
import { ideally, TAKEN, type TakenClock, takeClock, withoutIts, wrongEnd } from "./clock.ts";
import { asCan, asWith, FILLER, kindWith, withThere } from "./have.ts";
import PRESETS from "./presets.json" with { type: "json" };
import { takeBack, takeReach } from "./reach.ts";
import { type Spoken, spokenOut } from "./spoken.ts";
import * as W from "./words.ts";

/**
 * Reads a question by word lists: every word has to be one we know, or it isn't understood.
 * Free, instant and it sends nothing anywhere, so it comes before the language model. Pure.
 */

type Meaning =
  /** `loose`: a name out of OSM's own word lists, for the kinds ours don't have. */
  | { is: "kind"; find: string[]; loose?: true }
  | { is: "cuisine"; values: string[] }
  /** `also`: OSM's own words for it. */
  | { is: "dish"; also: string[] }
  | { is: "trait"; id: TraitId }
  | { is: "day"; day: AskTime["day"] }
  | { is: "part"; at: string; today: boolean }
  | {
      is:
        | "warm"
        | "open"
        | "now"
        | "nearMe"
        | "nearest"
        | "cheapest"
        | "closer"
        | "cheaper"
        | "trip"
        | "loc"
        | "beside"
        | "route"
        | "between"
        | "then"
        | "stop"
        | "not"
        | "ideally";
    };

const foldWords = (text: string) =>
  fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Words as `fold` leaves them: "goed" is "god" there, and "noel" "nol". */
const folded = (words: RegExp) =>
  new RegExp(
    words.source.replace(/ae|oe|ue/g, (two) => two.slice(0, 1)),
    words.flags,
  );

/** As it is spelled, "Kuechen" like "Küchen". */
const spelled = (word: string) =>
  word
    .toLowerCase()
    .normalize("NFC")
    // (but not "quelle" and "neue")
    .replace(/ß/g, "ss")
    .replace(/(?<![aeoqu])([aou])e/g, (_, vowel: string) => `${vowel}\u0308`.normalize("NFC"));
/** Our phrases as they are spelled, by what `LEXICON` has them under. */
const SPELLED = new Map<string, string[][]>();

const LEXICON = new Map<string, Meaning[]>();
let longest = 1;
function learn(phrases: string, meaning: Meaning) {
  for (const phrase of phrases.split("|")) {
    const words = foldWords(phrase);
    longest = Math.max(longest, words.length);
    const key = words.join(" ");
    // (OSM's lists come folded: nobody knows how they were spelled)
    if (meaning.is !== "kind" || !meaning.loose)
      SPELLED.set(key, [
        ...(SPELLED.get(key) ?? []),
        phrase.split(/[^\p{L}\p{N}\p{M}]+/u).map(spelled),
      ]);
    const known = LEXICON.get(key);
    if (known) known.push(meaning);
    else LEXICON.set(key, [meaning]);
  }
}
for (const [id, p] of W.TRAITS) learn(p, { is: "trait", id });
for (const [find, p] of W.KINDS) learn(p, { is: "kind", find: find.split(",") });
for (const [values, p] of W.CUISINES) learn(p, { is: "cuisine", values: values.split(",") });
for (const [day, p] of W.DAYS) learn(p, { is: "day", day });
for (const [at, p] of W.DAY_PARTS)
  for (const phrase of p.split("|"))
    learn(phrase, { is: "part", at, today: W.TODAY_PARTS.has(phrase) });
learn(W.WARM, { is: "warm" });
learn(W.NOW, { is: "now" });
learn(W.OPEN, { is: "open" });
learn(W.NEAR_ME, { is: "nearMe" });
learn(W.NEAREST, { is: "nearest" });
learn(W.CHEAP_FIRST, { is: "cheapest" });
learn(W.CLOSER, { is: "closer" });
learn(W.CHEAPER, { is: "cheaper" });
learn(W.TRIP[1], { is: "trip" });
learn(W.TRIP[1], { is: "kind", find: W.TRIP[0].split(",") });
learn(W.ROUTE_TO, { is: "route" });
learn(W.BETWEEN, { is: "between" });
learn(W.THEN, { is: "then" });
learn(W.IDEALLY, { is: "ideally" });
learn(W.LOC, { is: "loc" });
learn(W.BESIDE, { is: "beside" });
learn(W.STOP, { is: "stop" });
learn(W.NOT, { is: "not" });
for (const [also, p] of W.DISHES) learn(p, { is: "dish", also: also.split("|") });
for (const [find, p] of Object.entries(PRESETS))
  for (const phrase of p.split("|"))
    if (!LEXICON.has(phrase)) learn(phrase, { is: "kind", find: [find], loose: true });
/** Where the next stop begins, in the question as typed. */
const THEN = new RegExp(`(?<!\\p{L})(?:${W.THEN.replaceAll(" ", "\\s+")})(?!\\p{L})`, "giu");
function thenAt(text: string): number {
  // (not "Dann Kino …", "après 20h" or "après-midi")
  const then = [...text.matchAll(THEN)].find(
    (m) =>
      /\p{L}/u.test(text.slice(0, m.index)) &&
      !(/après/i.test(m[0]) && /^\P{L}*\d|^[ -]midi/iu.test(text.slice(m.index + m[0].length))),
  );
  return then?.index ?? Number.POSITIVE_INFINITY;
}
/** "… um 18 Uhr dann essen", not "… um 18 Uhr und dann essen" or "…, dann essen" */
const LONE_THEN = /^\s*(dann|then|daarna|puis|ensuite)(?!\p{L})/iu;
const GO_ON = new Set(W.GO_ON.split("|").map((p) => foldWords(p).join(" ")));

/** German, Dutch and French endings: "vegane", "ruhiges", "barrierefreien". */
const TASTE = folded(
  /^(kind|leut|gut|schon|nett|lecker|toll|richtig|frisch|super|dringend|welch|mein|dein|unser|ihr|ein|best|leuk|goed|lekker|vers|bon|beau|meilleur|frais(?!e)|quel)/,
);
const SMALL = new Set(["stop", "loc", "beside", "between", "route", "then"]);
const ENDINGS = ["en", "er", "es", "em", "e", "s", "n"];
function meaningsOf(words: string[], raws?: string[]): Meaning[] | undefined {
  const known = lookUp(words, raws);
  if (known) return known;
  const last = words.at(-1) as string;
  for (const end of ENDINGS)
    if (last.length > end.length + 3 && last.endsWith(end)) {
      const stem = lookUp(
        [...words.slice(0, -1), last.slice(0, -end.length)],
        raws && [...raws.slice(0, -1), (raws.at(-1) as string).slice(0, -end.length)],
      );
      // (a "Burger" is no castle, "Burg")
      if (!stem || (/^e[rsm]$/.test(end) && stem.every((m) => m.is === "kind"))) continue;
      // (small words have no endings, the Dutch "haven" is no "have" and "danser" no "dans"; those
      // of taste do)
      const small = stem.every((m) => SMALL.has(m.is));
      if (small && !(stem.every((m) => m.is === "stop") && TASTE.test(last))) continue;
      // ("später" and "früher" are no times of day)
      if (end === "er" && stem.every((m) => m.is === "part")) continue;
      return stem;
    }
  return undefined;
}
const marked = (word: string) => /\p{M}/u.test(word.normalize("NFD"));
/**
 * `raws`: the words as typed. What only looks like ours without its dots and accents is another
 * word: "Küchen" aren't "Kuchen", a "Bürger" is no "Burger", and "thé" is no "the".
 */
function lookUp(words: string[], raws?: string[]): Meaning[] | undefined {
  const key = words.join(" ");
  const known = LEXICON.get(key);
  const ways = SPELLED.get(key);
  if (!known || !raws || !ways) return known;
  const typed = raws.map(spelled);
  // ("Crèpes" is still a crêpe)
  const same = typed.every(
    (word, i) => !marked(word) || ways.some((way) => way[i] === word || marked(way[i] ?? "")),
  );
  return same ? known : undefined;
}

export interface RulesResult {
  /** What the rules made of it; only sure if `left` is empty. */
  query?: AskQuery;
  /** Words that mean nothing to us. */
  left: string[];
}

export interface Lexicon {
  /** Dishes on the menus we know, folded: "maultaschen". */
  isDish: (word: string) => boolean;
  /** A brand with several shops, folded words: "rewe", "burger king". What it is, and its name. */
  brand?: (words: string) => Brand | undefined;
  /** A town or a part of one, folded words: "wien leopoldstadt" is two. */
  isTown?: (words: string) => boolean;
}
export interface Brand {
  name: string;
  find: string[];
}

interface Token {
  text: string;
  /** As typed, for a place's name. */
  raw: string;
  capital: boolean;
  /** What stood in front of it: a space, "-" or an apostrophe. */
  joint: string;
  /** Something ended in front of it: "vegan, …". */
  comma: boolean;
  /** ... and it was a price or hours, which are taken out before the words are read. */
  took: boolean;
  /** "Fleisch & Fisch", "Hunde/Kinder": a sign that joins like a word does. */
  sign?: "or" | "and";
}

/** Words for money, and what each can mean. ("300 ft" may be feet: no word for forints.) */
const CURRENCIES: Array<[AskCurrency[], string]> = [
  [["EUR"], "€|euros?|eur"],
  [["CHF"], "chf|sfr\\.?|(?:schweizer )?franken|francs?|frank"],
  [["CZK"], "czk|kč|korun"],
  [["GBP"], "£|gbp|pounds?|quid|pfund|ponden|livres? sterling"],
  [["PLN"], "pln|zł|zl|[zż][lł]ot(?:ys?|ych|y|e)"],
  [["SEK"], "sek|kronor"],
  [["NOK"], "nok"],
  [["DKK"], "dkk"],
  [["ISK"], "isk|kr[oó]nur"],
  [["DKK", "NOK"], "kroner"],
  [["DKK", "SEK", "NOK", "ISK"], "kr\\.?"],
  [["CZK", "DKK", "SEK", "NOK", "ISK"], "kronen|crowns?|couronnes?"],
  [["HUF"], "huf|forints?"],
  [["RON"], "ron"],
  [["MDL"], "mdl"],
  [["RON", "MDL"], "lei"],
  [["RSD"], "rsd|dinars?|dinara"],
  [["MKD"], "mkd|denars?|denari"],
  [["ALL"], "lek[eë]?"],
  [["BAM"], "bam"],
  [["TRY"], "₺|tl|lira"],
  [["GEL"], "₾|lari"],
  [["AMD"], "֏"],
];
type Money = Pick<AskPrice, "currency" | "among">;
const meaning = ([only, ...more]: AskCurrency[]): Money =>
  only ? (more.length ? { among: [only, ...more] } : { currency: only }) : {};
const CURRENCY = `(${CURRENCIES.map(([, words]) => words).join("|")})(?!\\p{L})`;
// ("3 000 forints", "3.000": thousands)
const AMOUNT = "(?<![\\d.,]|\\d )(\\d{1,3}(?:[ .,’']\\d{3})+|\\d{1,5}(?:[.,]\\d{1,2})?)(?!\\d)";
const UP_TO =
  "(?:nicht (?:über|mehr als|teurer als)|(?:no|not) (?:more than|over|above)|niet (?:meer dan|boven|duurder dan)|pas plus de|unter|bis zu|bis|max(?:imal|\\.)?|höchstens|weniger als|under|below|less than|up to|at most|for less than|onder(?: de)?|minder dan|hooguit|tot|moins de|jusqu'à|maximum)";
const PRICE = new RegExp(
  `${UP_TO}\\s*(?:[€£]\\s*)?${AMOUNT}\\s*${CURRENCY}|${UP_TO}\\s*${CURRENCY}\\s*${AMOUNT}|(?:für|for|voor|pour)?\\s*${AMOUNT}\\s*${CURRENCY}`,
  "iu",
);
/** The one money a question speaks of. */
export function moneyIn(text: string): Money | undefined {
  const said = CURRENCIES.filter(([, words]) =>
    new RegExp(`(?<!\\p{L})(?:${words})(?!\\p{L})`, "iu").test(text),
  );
  return said.length === 1 && said[0] ? meaning(said[0][0]) : undefined;
}
/** "ab 20 Euro", "more than €20": not what it may cost at most. */
const AT_LEAST =
  /(?<!\p{L})(?:ab|nicht|not|niet|pas|über|mehr als|mindestens|from|over|above|more than|at least|vanaf|boven|meer dan|minstens|minimaal|à partir de|plus de|au moins)\s*$/iu;

function takePrice(text: string): {
  rest: string;
  max?: number;
  money?: Money;
  optional?: boolean;
  unsure?: string;
  /** Where in the question it stands. */
  index?: number;
} {
  const m = PRICE.exec(text);
  const amount = m?.[1] ?? m?.[4] ?? m?.[5];
  const said = m?.[2] ?? m?.[3] ?? m?.[6];
  if (!m || !amount) return { rest: text };
  // ("à moins de 15 euros près de la gare": the "à" is the price's)
  const rest = `${text.slice(0, m.index).replace(/(?<!\S)à\s*$/iu, "")} ${TAKEN} ${text.slice(m.index + m[0].length)}`;
  const least = AT_LEAST.exec(text.slice(0, m.index))?.[0];
  if (least) return { rest: rest.replace(least, " "), unsure: `${least}${m[0]}`.trim() };
  const money = CURRENCIES.find(([, w]) => new RegExp(`^(?:${w})$`, "iu").test(said ?? ""))?.[0];
  return {
    rest: withoutIts(rest),
    max: Number(
      /[ .,’']\d{3}$/.test(amount) ? amount.replace(/\D/g, "") : amount.replace(",", "."),
    ),
    index: m.index,
    ...(money ? { money: meaning(money) } : {}),
    ...ideally(text.slice(0, m.index), text.slice(m.index + m[0].length)),
  };
}

const endOf = (m: RegExpExecArray | undefined) => (m ? m.index + m[0].length : 0);
const gapOf = (gap: string) => {
  const comma = [...gap.matchAll(/[,;!?–—]|\.\s/g)].at(-1)?.index;
  const took = gap.indexOf(TAKEN);
  const sign: Token["sign"] = /[/|]/.test(gap) ? "or" : /[&+]/.test(gap) ? "and" : undefined;
  return {
    comma: comma !== undefined,
    took: took >= 0 && comma !== undefined && took < comma,
    ...(sign ? { sign } : {}),
  };
};
const tokensOf = (text: string): Token[] =>
  // "d'Ulm", "children's" and "Neu-Ulm" are two words, written together again in a name
  [...text.matchAll(/([-'’](?=[\p{L}\p{N}]))?([\p{L}\p{N}]+)/gu)]
    .map(({ 0: all, 1: joint, 2: raw = "", index }, i, words) => ({
      raw,
      ...gapOf(text.slice(i ? endOf(words[i - 1]) : 0, index + all.length - raw.length)),
      text: fold(raw),
      capital: /^\p{Lu}/u.test(raw),
      // ("Utrecht 's avonds" is no "Utrecht's")
      joint: !i
        ? ""
        : !joint
          ? " "
          : /[\p{L}\p{N}.-]/u.test(text[index - 1] ?? "")
            ? joint
            : ` ${joint}`,
    }))
    .flatMap(unglue);

const GLUED = new RegExp(
  `^(${W.DAYS.flatMap(([, p]) => foldWords(p))
    .filter((w) => /((tag|day|dag|abend)|^weekend|^wochenende)$/.test(w))
    .join(
      "|",
    )}|wochenend)(morgen|fruh|vormittag|mittag|nachmittag|abend|nacht|ochtend|middag|avond|s?brunch|s?fruhstuck|s?ontbijt)$`,
);
/** "Sonntagmorgen", "Sonntagsbrunch" is two words, and its morning isn't "tomorrow". */
function unglue(t: Token): Token[] {
  const m = GLUED.exec(t.text);
  if (!m) return [t];
  // ("Sonntagsbrunch")
  const part = m[2] === "morgen" ? "morgens" : m[2]?.replace(/^s(?=[bfo])/, "");
  return [m[1] === "wochenend" ? "wochenende" : m[1], part].map((w, i) => ({
    raw: w as string,
    text: w as string,
    capital: false,
    joint: " ",
    comma: !i && t.comma,
    took: !i && t.took,
    ...(!i && t.sign ? { sign: t.sign } : {}),
  }));
}

interface Piece {
  words: Token[];
  meanings: Meaning[];
}

const AT = /^(am|an|der|im|vom|zum)$/;
/** German words in front of a lake: with a small letter "see" is an English word, too. */
const AT_LAKE = /^(am|an|der|den|dem|ein|einem|einen|im|vom|zum|beim|mit|ans)$/;
/** "Hotel am See", not "places to See" or "See the castle". */
function isLake(tokens: Token[], i: number): boolean {
  const [see, front] = [tokens[i], tokens[i - 1]];
  if (see?.text !== "see" || see.comma) return false;
  // "See mit Liegewiese", but "See the castle"
  if (!front)
    return (
      see.capital &&
      (tokens[1] ? /^(mit|ohne|zum|bei|nahe|in|und|oder|wo)$/.test(tokens[1].text) : true)
    );
  return see.capital ? front.text !== "to" : AT_LAKE.test(front.text);
}
/** Towns that are everyday words too, typed without a capital: "restaurant in essen", "hotel in nice". */
function withTowns(tokens: Token[]): Token[] {
  return tokens.map((t, i) => {
    const front = tokens[i - 1];
    if (front?.text !== "in" || t.comma || t.capital || !t.joint.startsWith(" ")) return t;
    const next = tokens[i + 1];
    // ("in nice places", "in nice and quiet places")
    const ends =
      !next ||
      next.comma ||
      !!meaningsOf([next.text])?.some((m) =>
        ["day", "part", "open", "now", "loc", "beside", "route", "not", "then"].includes(m.is),
      );
    if (
      !/^(essen|regen)$/.test(t.text) &&
      !(ends && /^(nice|best|good|great|bon|beau)$/.test(t.text))
    )
      return t;
    return { ...t, capital: true, raw: t.raw.charAt(0).toUpperCase() + t.raw.slice(1) };
  });
}

const PARKING: Meaning[] = [{ is: "kind", find: ["amenity=parking"] }];
/** "where can we park", "somewhere to park", "wo parke ich": but "close to park", "go to park". */
function isToPark(p: Piece, front: Piece | undefined, before: Piece | undefined): boolean {
  const [word, more] = p.words;
  if (!word || more || word.capital) return false;
  if (/^(parke|parkt|geparkt)$/.test(word.text)) return true;
  if (word.text !== "park") return false;
  const [one, two] = [front?.words.at(-1)?.text ?? "", before?.words.at(-1)?.text ?? ""];
  if (one === "to" && front?.words.length === 1)
    return !/^(next|close|closer|near|nearer|go|going|come|get|walk|way|trip|visit|adjacent)$/.test(
      two,
    );
  return /^(i|we|you|one|they|can|could|may|ich)$/.test(one);
}

/** Out of doors, where a "Bank" is there to sit on. */
const GREEN = /^(leisure=(park|playground|garden|nature_reserve)|natural=|water|tourism=viewpoint)/;

const isWhat = (p: Piece | undefined) =>
  ["kind", "cuisine", "dish", "trait"].some((is) => has(p, is as "kind"));

/** The longest known phrase first, from left to right. */
function pieces(asked: Token[]): Piece[] {
  const tokens = withTowns(asked);
  const out: Piece[] = [];
  for (let i = 0; i < tokens.length; ) {
    let n = Math.min(longest, tokens.length - i);
    let found: Meaning[] | undefined;
    for (; n > 0; n--) {
      const some = tokens.slice(i, i + n);
      // ("mit WLAN, kostenlosem Parkplatz": no free wifi)
      const [thing] = tokens.slice(i + n);
      if (thing && !thing.comma && some.some((t, k) => k > 0 && t.comma))
        if (meaningsOf([thing.text])?.some((m) => m.is === "kind" || m.is === "trait")) continue;
      found = meaningsOf(
        some.map((t) => t.text),
        some.map((t) => t.raw),
      );
      if (found) break;
    }
    // "am See", "an der Oder": not the English "see" and not "or"
    const first = tokens[i] as Token;
    // ("am Starnberger See", "am Großen Plöner See")
    const names = (t: Token | undefined) => !!t?.capital && /e[rn]$/i.test(t.raw);
    const [front, before] = [tokens[i - 1], tokens[i - 2]];
    if (
      first.capital &&
      first.text === "oder" &&
      AT.test((names(front) ? before : front)?.text ?? "")
    )
      [found, n] = [undefined, 1];
    if (isLake(tokens, i)) {
      // ("Haltern am See" is a town)
      const town =
        front?.text === "am" &&
        (before?.capital || tokens[i - 3]?.text === "in") &&
        !meaningsOf([before?.text ?? ""]);
      [found, n] = [names(front) || town ? undefined : LEXICON.get("lake"), 1];
    }
    // ("gerne mit | Parkplatz": the "mit" is the car park's)
    if (n > 1 && found?.some((m) => m.is === "ideally") && WITH.test(tokens[i + n - 1]?.text ?? ""))
      n--;
    const size = Math.max(1, n);
    // ("Küchen": then it isn't on a menu, either)
    const other = !n && marked(spelled(first.raw)) && !!meaningsOf([first.text]);
    const words = other ? [{ ...first, text: spelled(first.raw) }] : tokens.slice(i, i + size);
    out.push({ words, meanings: found ?? [] });
    i += size;
  }
  for (const [i, p] of out.entries()) if (isToPark(p, out[i - 1], out[i - 2])) p.meanings = PARKING;
  // "Park mit Bank" is a bench, "Bank am See" may be one: nobody knows
  const outside = out.some((p) => has(p, "kind")?.find.some((f) => GREEN.test(f)));
  for (const [i, p] of out.entries()) {
    if (p.words.length === 1 && /^bänken?$/.test(spelled(p.words[0]?.raw ?? "")))
      p.meanings = [{ is: "kind", find: ["amenity=bench"] }];
    // ("Bank mit Aussicht")
    else if (
      p.words.length === 1 &&
      p.words[0]?.text === "bank" &&
      out.slice(i + 1, i + 5).some((q) => ["view", "shade"].includes(has(q, "trait")?.id ?? ""))
    )
      p.meanings = [];
    else if (outside && p.words.length === 1 && /^bank(en)?$/.test(p.words[0]?.text ?? "")) {
      const [front, before] = [out[i - 1]?.words[0]?.text ?? "", out[i - 2]?.words[0]?.text ?? ""];
      const bench = WITH.test(front) || (ARTICLE.test(front) && WITH.test(before));
      p.meanings = bench ? [{ is: "kind", find: ["amenity=bench"] }] : [];
    }
    // "and a bar?": an article, and not what is left of "à"
    else if (p.words.length === 1 && p.words[0]?.raw.toLowerCase() === "a" && isWhat(out[i + 1]))
      p.meanings = p.meanings.filter((m) => m.is !== "loc");
  }
  return out;
}

const rawOf = (p: Piece[]) =>
  p
    .flatMap((x) => x.words.map((t) => t.joint + t.raw))
    .join("")
    // (but "'s-Hertogenbosch" and "'t Zand")
    .replace(/^ /, "")
    .replace(/^(?:-|['’](?![st][- ]))/, "");
const has = <T extends Meaning["is"]>(p: Piece | undefined, is: T) =>
  p?.meanings.find((m): m is Extract<Meaning, { is: T }> => m.is === is);
/** Words that say what is wanted: a place's name ends in front of them. */
const speaks = (p: Piece) =>
  p.meanings.some((m) =>
    [
      "kind",
      "cuisine",
      "dish",
      "trait",
      "day",
      "part",
      "warm",
      "open",
      "now",
      "then",
      "route",
      "nearMe",
      "not",
    ].includes(m.is),
  );

/** "Weil der Stadt", "gare d'Ulm", "Museum of Bread": a name goes on behind these. */
const IN_NAMES = /^(d|de|du|des|der|of|van|von|aan|op|den)$/;
/** "Bad Essen", "La Terrasse", "De Haven": what stands behind these is a name, whatever else it means. */
const OPENS_NAME = /^(Bad|La|Le|Les|De|Den|Het|Sankt|Saint|St)$/;
/** "Utrecht op Koningsdag", "op Kerstavond" */
const HOLIDAY = /(dag|avond|nacht)$|^(pasen|pinksteren|hemelvaart|kerst|kerstmis|tweede|eerste)$/;
/** "Langenau über Elchingen": the way, not the place. */
const VIA = new Set(["über", "via", "over"].map(fold));

/** They belong to a name without a capital: "Ulm station". */
const PLACE_WORDS = new Set(
  (
    "station|airport|centre|center|cathedral|university|hospital|main|central|city|old|town|hall|" +
    "gate|river|harbour|minster|cathédrale|binnenstad|haven|gare|ville|vieille|vieux|centraal|centrum|oude|stad|noord|zuid|oost|" +
    "hauptbahnhof|hbf|bahnhof|altstadt|innenstadt|stadtmitte|mitte|zentrum|flughafen|münster|dom|" +
    "uni|messe|nord|süd|sud|ost|est|west|střed|město"
  )
    .split("|")
    .map(fold),
);
/** "Rothenburg ob der Tauber", "Stratford upon Avon", "Boulogne sur Mer" */
const LINKS = /^(ob|upon|sur|sous|nad|pod)$/;
/** "zwischen acht und zehn", "between noon and 2 pm" */
const HOURS = new Set(
  (
    "heure|heures|viertel|dreiviertel|quarter|kwart|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf|halb|mittag|mitternacht|" +
    "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|noon|midnight|" +
    "een|twee|drie|vijf|zes|zeven|negen|tien|twaalf|middernacht|" +
    "dreizehn|vierzehn|fünfzehn|sechzehn|siebzehn|achtzehn|neunzehn|zwanzig|dreißig|vierzig|fünfzig|" +
    "thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|" +
    "dertien|veertien|vijftien|zestien|zeventien|achttien|negentien|twintig|dertig|veertig|vijftig|" +
    "treize|quatorze|quinze|seize|vingt|trente|quarante|cinquante|" +
    "ostern|pfingsten|weihnachten|silvester|neujahr|easter|christmas|" +
    "pasen|kerst|nieuwjaar|pâques|noël|januar|februar|märz|april|mai|juni|juli|august|september|" +
    "oktober|november|dezember|january|february|march|may|june|july|october|december|" +
    "januari|februari|maart|mei|augustus|janvier|fevrier|mars|avril|juin|juillet|aout|septembre|octobre|novembre|decembre|" +
    "une|deux|trois|quatre|cinq|sept|huit|neuf|dix|onze|douze|midi|minuit"
  )
    .split("|")
    .map(fold),
);

const CLOSE_TO = folded(
  /^(in der nahe|nahe |nahe$|near|close to|next to|neben|vlakbij|in de buurt|op loopafstand|pres d|a cote d|a proximite)/,
);
/**
 * How many of the pieces are a place's name. It ends in front of what is wanted, and at a small
 * word: "Blaubeuren | mit dem Fahrrad", "my mother | by train", or where the capitals end:
 * "Neu-Ulm | romantisch". It goes on in "Frankfurt am Main", "my mother's house" and "my mother
 * in Blaubeuren".
 */
function nameLength(parts: Piece[]): number {
  let named = false;
  for (const [j, q] of parts.entries()) {
    const front = parts[j - 1]?.words.at(-1);
    if (
      (j === 0 && isTown(q, parts[1])) ||
      // "Noordwijk-Binnen", "Bad Essen"
      (j > 0 && /^[-'’]/.test(q.words[0]?.joint ?? "")) ||
      (OPENS_NAME.test(front?.raw ?? "") && q.words[0]?.capital)
    ) {
      named = true;
      continue;
    }
    // "my hotel"
    if (j > 0 && MINE.test(front?.text ?? "") && has(q, "kind")) {
      named = true;
      continue;
    }
    if (speaks(q) || has(q, "ideally") || has(q, "between")) return j;
    const word = q.words[0] as Token;
    const after = parts[j + 1];
    const small =
      // ("Marne La Vallée", but "Lyon. La terrasse")
      (has(q, "stop") && !(OPENS_NAME.test(word.raw) && after && isName(after))) ||
      has(q, "loc") ||
      has(q, "beside") ||
      VIA.has(word.text);
    // ("near the station before 7")
    if (named && BEFORE_AFTER.test(word.text) && endsAtHour(parts.slice(j, j + 4))) return j;
    // ("in Ulm, near the station": two places)
    if (named && CLOSE_TO.test(q.words.map((w) => w.text).join(" "))) return j;
    // ("Hähnchen am Spieß | in Ulm")
    if (named && has(q, "loc") && AT_TABLE.test(foldWords(rawOf(parts.slice(0, j))).join(" ")))
      return j;
    if (named && small && !/^[-'’]/.test(word.joint)) {
      const next = parts.slice(j + 1).find((n) => !has(n, "stop"));
      const name = next?.words[0];
      if (!name || next.meanings.length || !/^\p{L}/u.test(name.raw)) return j;
      // ("à vélo" is no place, "à Ulm" is; "a" is what is left of "à")
      // "Ulm am Münster", but "Ulm | in zentraler Lage", "London | at seven"
      const town = parts.slice(0, j).some((n) => n.words.some((w) => w.capital));
      const goesOn =
        has(q, "loc") &&
        (name.capital || PLACE_WORDS.has(name.text) || (word.text !== "a" && !town));
      // (not "Utrecht op Koningsdag")
      if (!goesOn && !(IN_NAMES.test(word.text) && name.capital && !HOLIDAY.test(name.text)))
        return j;
    }
    if (
      // (what stands behind the last capital, or behind "Ulm | main station")
      (parts[j - 1]?.words.at(-1)?.capital ||
        (PLACE_WORDS.has(parts[j - 1]?.words.at(-1)?.text ?? "") &&
          parts.slice(0, j).some((n) => n.words[0]?.capital))) &&
      word.joint.startsWith(" ") &&
      !word.capital &&
      !small &&
      !q.meanings.length &&
      !PLACE_WORDS.has(word.text) &&
      !(LINKS.test(word.text) && parts.slice(j + 1).some((n) => n.words[0]?.capital && !speaks(n)))
    )
      return j;
    named ||= word.capital || !q.meanings.length;
  }
  return parts.length;
}

/** What stands behind "before": nothing, an hour, "the show", but not "dem Tor". */
function endsAtHour(parts: Piece[]): boolean {
  const [article, ...words] = parts.flatMap((p) => p.words).slice(1);
  const hour = [article, ...words].find(
    (w) => w && !/^(the|het|de|le|la|l|a|dem|der|den)$/.test(w.text),
  );
  return (
    !hour ||
    // ("before the exhibition", but "Station vor dem Tor")
    (!hour.capital && /^(the|het|de|le|la|l)$/.test(article?.text ?? "")) ||
    !!hour.took ||
    /^\d/.test(hour.text) ||
    HOUR_SAID.test(hour.text)
  );
}
const HOUR_SAID =
  /^(midnight|noon|midday|work|school|breakfast|brunch|fr[üu]hst[üu]ck|ontbijt|lunch|dinner|(?:mon|tues|wednes|thurs|fri|satur|sun)day|dark|sunset|church|kirche|concert|konzert|match|game|show|movie|film|cinema|kino|theat(?:er|re)|spiel|spectacle|mitternacht|mittag|middernacht|minuit|midi|werk|feierabend)$/;
const BEFORE_AFTER = /^(before|after|until|till|avant|apres|jusqu|voor|na|tot|vor|nach|bis)$/;
/** "in Essen", "à Nice": a capital makes these words a name where one is expected. */
const isTown = (q: Piece | undefined, next?: Piece) =>
  q?.words.length === 1 &&
  !!q.words[0]?.capital &&
  !/^(a|the|uns|eine?[mnrs]?|kind(er)?n?|familien?)$/.test(q.words[0].text) &&
  (q.words[0].raw === "Essen" ||
    !!has(q, "kind")?.loose ||
    // "Schwäbisch Gmünd"
    (!!has(q, "cuisine") && !!next?.words[0]?.capital && !next.meanings.length) ||
    // "Au", "Nahe"
    q.meanings.every((m) => ["stop", "loc", "beside", "not"].includes(m.is)));

/** "am See", "an einem Spielplatz", "at the beach": beside it, if it is outside. */
const ON = /^(am|an|an dem|an der|by the|at the|at|by|aan)$/;
/** "Kaffee beim Bäcker", "coffee at a bakery": there, and not near it. */
const THERE = /^(bei|beim|bij|at|in|im|ins|chez|dans|à|a|au)( (der|dem|den|het|de|the|la))?$/;
/** "in a small place": one of many, and no name follows. */
const ONE_OF =
  /^(an|any|another|some|one|ein(e[mnrs]?)?|een|une?|this|that|these|dies(e[mnrs]?)?|jede[mnrs]?|every|each|cet(te)?|ce|deze|dit)$/;
/** With a small letter they are about what follows: "dinner in small places", "à petit prix". */
const ADJECTIVE = folded(
  /^((small|little|big|large|old|quiet|cheap|good|cosy|cozy|fancy)|(klein|gross|alt|ruhig|gunstig|billig)(e[mnrs]?)?|(groot|grote|oude?|rustige?|goedkope?)|(petit|grand|vieux|vieille|joli|bas|moindre)(es?)?)$/,
);
/** Said of what one gets or how, never the name of a place: "bar à vins", "in style". */
const MANNER =
  /^(style|peace|private|volonte|theme|vins?|bieres?|jus|cocktails?|chicha|beurre|carte|kerzenschein|kerzenlicht|candlelight)$/;
/** "am ersten Weihnachtstag", "in two hours": a time, whatever stands around it. */
const DAY_OR_HOURS =
  /^((?!(reichs|bundes|land)tag)\p{L}{3,}tage?n?s?|mittwochs?|karfreitag|heiligabend|(oster|pfingst)(sonn|mon)tag|fronleichnam|allerheiligen|xmas|pentecote|toussaint|ascension|kerstdag|pinksteren|hemelvaart|koningsdag|stunden?|minuten?|tage?n?|wochen?|monate?n?|hours?|minutes?|days?|weeks?|months?|uur|uren|dagen|weken|heures?|jours?|semaines?|mois)$/u;
/** "a romantic place for dinner" */
const SORT_OF_PLACE = /^(places?|spots?|ort|orte|plek|plekje|endroits?|lieux?)$/;
const isOneOf = ({ raw, text }: Token) => raw.toLowerCase() === "a" || ONE_OF.test(text);
const DEFINITE = /^(the|der|die|das|dem|den|des|de|het|la|le|les)$/;
/** ... at the end of "near the", "près de la". (But "près de paris".) */
const ENDS_DEFINITE = / (the|der|het|la)$/;
/** Where nobody can say which one is meant: "im Innenhof", "in Laufweite". */
const NOWHERE =
  /^(.{3,}(nahe|distanz|weite|afstand)|(.*[^b])?lage|walking|innenhof|hinterhof|hof|garten|umgebung|gegend|umkreis|viertel|stadtviertel|stadtteil|kiez|nachbarschaft|ruhe|freien|grunen|keller|erdgeschoss|neighbou?rhood|area|region|vicinity|courtyard|backyard|basement|buurt|wijk|omgeving|loopafstand|quartier|coin|environs|alentours|cour)$/;
/** An outdoor pool and an indoor one are both pools, and not the same. */
const poolOf = (word: string): TraitId | undefined =>
  /^(freib[ae]d(er)?|outdoor .*pool|buitenbad|piscine en plein air)$/.test(word)
    ? "outdoor"
    : /^(hallenb[ae]d(er)?|indoor .*pool|binnenbad|piscine couverte)$/.test(word)
      ? "indoor"
      : undefined;
/** Kinds of places by what one gets there: "Kaffee", "Eis", "Mittagessen". */
const GOODS = folded(
  /^(kaffee|coffee|koffie|eis|ice cream|ijs|ijsje|glace|brotchen|brot|bread|brood|broodjes|pain|food|lunch|dinner|diner|dejeuner|manger|eat|to eat|eten|.*(essen|to eat|trinken|eten)|schuhe|shoes|schoenen|chaussures|kleidung|klamotten|clothes|clothing|kleding|vetements|bucher|books|blumen|flowers|bloemen|fleurs|spielzeug|toys|speelgoed|jouets)$/,
);
/** A meal of its own, that not everybody has who sells food. */
const MEAL = /mittag|abend|lunch|dinner|diner|d[eé]jeuner/i;
/** Something to eat, and not only to drink. */
const DRINK =
  /^(kaffee|coffee|koffie|((einen )?kaffee|koffie) (trinken|drinken)|drink (a )?coffee|boire un cafe)$/;
const COFFEE =
  "(kaffee|milchkaffee|coffee|koffie|tee|tea|thee|the|cappuccino|espresso|latte|latte macchiato|americano|un cafe)";
/** Coffee and cake together, not one after the other. ("Café mit Kuchen" is a café.) */
const COFFEE_WITH = (() => {
  const cake = "\\S*(kuchen|torten?|cakes?|gebak|taart|gateaux?|patisseries?)";
  const few = "((?!(danach|dann|then|afterwards|later|daarna|dan|puis|ensuite|apres) )\\S+ ){0,3}?";
  const drunk = "( (trinken|drinken|drink))?";
  const and = "(und|and|en|et|plus)";
  const either = "(und|and|en|et|plus|mit|with|met|avec)";
  return new RegExp(
    `(^| )(${COFFEE}${drunk} ${either} ${few}${cake}|${COFFEE}${drunk} ((einen?|ein|an?|un|une) )?((stuck|piece of|stuk|morceau de) )?${cake}|cafe ${and} ${few}${cake}|${cake} ${either} ${few}(${COFFEE}|cafe))( |$)`,
  );
})();
const POURED =
  /^(cocktails?|longdrinks?|drinks?|bier|biere|beers?|biertje|pints?|wein|weine|wines?|vin|vins|wijn|wijntje|aperol|spritz)$/;
/** What "outside" stands in front of: "outside of Ulm", "outside the centre", "dehors d'Ulm". */
function isPlaceBehind(next?: Piece, behind?: Piece): boolean {
  if (!next || next.words[0]?.comma) return false;
  const word = next.words.map((w) => w.text).join(" ");
  if (/^(of|de|d|du)$/.test(word)) return true;
  // (but "dehors le dimanche")
  if (/^(the|het|la|le|l)$/.test(word))
    return (
      !!behind &&
      (!speaks(behind) || !!has(behind, "kind")) &&
      !/^(whole|toute?)$/.test(behind.words[0]?.text ?? "")
    );
  // ("waar je buiten kunt zitten")
  return (
    !speaks(next) && !next.meanings.length && !/^(kunt|kan|kunnen|mag|mogen|wil|willen)$/.test(word)
  );
}
/** "Spielplatz mit einem Café in der Nähe": near the playground, and not near me. */
const isItsNearby = (behind?: Piece) =>
  !!has(behind, "nearMe") &&
  !behind?.words[0]?.comma &&
  /^(in der (ganz )?nahe|nearby|close by|in de buurt|dichtbij|a proximite)$/.test(
    behind?.words.map((w) => w.text).join(" ") ?? "",
  );
const IN_THE_OPEN = /^(im freien|drau(ss|ß)en|outside|outdoors?|buiten|dehors|en plein air)$/;
/** What one does at a table. */
const AT_TABLES =
  /^(sitz\w*|sit|sitting|zit|zitten|asseoir|assis|trink\w*|drink\w*|boire|ess\w*|eat\w*|eten|manger|speis\w*|lunch\w*|dinner|dine|dining|diner)$/;
const SEATED = /ice_cream|bakery|pastry|confectionery|biergarten|coffee/;
const ALL_IN_THE_OPEN =
  /^((und|and|en|et|oder|or|lieber|liever|rather|plutot|auch|aber|but|maar|mais) )*(im freien|draussen|outside|outdoors?|buiten|dehors|en plein air)\W*$/;
/** Whether one sits down there, or it is a pool, whose water may be in the open. */
const sits = (find: string[]) =>
  cooks(find) || find.some((f) => STAYS.test(f) || SEATED.test(f) || f === "sport=swimming");
const COCKTAILS = /^(cocktails?|longdrinks?)$/;
const FED = /mittag|abend|lunch|dinner|diner|d[eé]jeuner|food|essen|\beat\b|eten|manger/i;
/** "my hotel", "unserer Kita": one of them, and only the user knows which. */
const MINE = /^(my|our|mein(e[mnrs]?)?|unser(e[mnrs]?)?|mijn|onze?|mon|ma|mes|notre|nos)$/;
const bareLoc = (p: Piece) =>
  /^(in|near|nahe|bei|around|à|rond|bij|dans|vlakbij)$/i.test(rawOf([p]));

const isName = (q: Piece) => !!q.words[0]?.capital && !speaks(q);

/** An end of a way: "Essen" is a town too, "zwischen Zoo und Bahnhof" is one, "between meals" isn't. */
const isPlace = (q: Piece) =>
  !speaks(q) ||
  q.words[0]?.raw === "Essen" ||
  (has(q, "kind")?.find.join() ?? W.EATING.join()) !== W.EATING.join();

const FOOD_TRAITS = new Set<TraitId>(
  "vegan vegetarian glutenFree halal breakfast brunch lunchMenu kidsMenu outdoorSeating beerGarden cake reservation cozy sportsTv".split(
    " ",
  ) as TraitId[],
);

const DIETS = new Set<TraitId>(["vegan", "vegetarian", "glutenFree", "halal"]);
/** (Written like `cooks`' kinds: what sells food without cooking it.) */
const GROCERY =
  /^(shop=(supermarket|convenience|greengrocer|health_food|organic|chocolate|cheese|seafood|frozen_food))$/;

/** What a place without anything to eat can't have. (A museum may have cake.) */
const EATEN = new Set<TraitId>([
  ...(["vegan", "vegetarian", "glutenFree", "halal", "breakfast", "brunch", "lunchMenu"] as const),
  ...(["kidsMenu", "cake"] as const),
]);

/** What a house has of its own when it comes "with a car park", and not somewhere close by. */
const ITS_OWN: Partial<Record<string, TraitId>> = {
  "amenity=parking": "parking",
  "amenity=toilets": "toilets",
};
/** What is said right behind those is about them: "with a car park that is free". */
const OF_ITS_OWN = new Set<TraitId>([
  ...(["free", "lit", "quiet", "wheelchair", "indoor", "outdoor", "fenced", "shade"] as const),
]);
/** "Eintritt frei", "entrée gratuite": the place itself, whatever stands in front. */
const ADMISSION = /eintritt|entr[ée]e|entry|admission/;

/** Things without a door: nobody asks for a playground's wifi. */
const OUTSIDE =
  /^(leisure=(park|playground|pitch|garden|nature_reserve|dog_park|picnic_table|firepit|marina)|natural=.*|water.*|landuse=.*|highway=.*|railway=.*|public_transport=.*|tourism=(viewpoint|picnic_site|information|artwork)|historic=(memorial|monument|ruins)|amenity=(parking|bicycle_parking|bench|bbq|drinking_water|fountain|charging_station|atm|post_box|recycling|toilets|bus_station|shelter|taxi))$/;
const OUTSIDE_TRAITS = new Set<TraitId>(["quiet", "free", "fenced", "shade", "lit", "wheelchair"]);

const ARTICLE =
  /^(a|an|any|the|another|ein(e[rnms]?)?|der|die|das|den|dem|zu|zum|noch|weitere[rs]?|so|too|een|de|het|une?|le|la|les|des|du)$/;
/** Their opposite isn't what "no …" asks for: "no reservation" means one needs none. */
const NEVER_NOT = new Set<TraitId>([
  "reservation",
  "free",
  "wheelchair",
  "wheelchairToilet",
  "indoor",
]);
/** What something is like: "no music, vegan" wants it vegan, "no music, dogs" may want no dogs. */
const ADJECTIVES = new Set<TraitId>(
  "quiet cozy lively vegan vegetarian glutenFree halal organic regional wheelchair free indoor outdoor fenced lit independent cashOnly".split(
    " ",
  ) as TraitId[],
);

/** Something that a place may be or have, where "not" stands in front of it. */
interface Unwanted {
  as: "trait" | "cuisine" | "find" | "names";
  values: string[];
  /** The pieces it is in, with its articles. */
  from: number;
  to: number;
}
function unwantedAt(parts: Piece[], from: number, lexicon: Lexicon): Unwanted | undefined {
  let j = from;
  while (j < parts.length && j < from + 3 && ARTICLE.test(parts[j]?.words[0]?.text ?? "")) j++;
  const q = parts[j];
  const [trait, kind, cuisine] = [has(q, "trait"), has(q, "kind"), has(q, "cuisine")];
  if (trait) return { as: "trait", values: [trait.id], from, to: j };
  if (cuisine) return { as: "cuisine", values: cuisine.values, from, to: j };
  if (kind) return { as: "find", values: kind.find, from, to: j };
  const brand = brandAt(parts, j, lexicon);
  return brand && { as: "names", values: [brand.name], from, to: j + brand.size - 1 };
}
const isDish = (p: Piece, lexicon: Lexicon) =>
  !!has(p, "dish") || (!p.meanings.length && lexicon.isDish(p.words[0]?.text ?? ""));
/** Places and things that are for children anyway: "Spielplatz für Kinder". */
const FOR_THEM = /^(leisure=(playground|indoor_play)|amenity=kindergarten|shop=toys)$/;
const THEIR_TRAITS = new Set<TraitId>(["playArea", "kidsMenu", "highchair", "changingTable"]);
/**
 * "Museum für Kinder", "family friendly": a wish we have no facts for. "Mit Kindern", "mit meinen
 * drei Kindern" only says who is coming along.
 */
function isForThem(parts: Piece[], i: number, find: string[]): boolean {
  if (!CHILDREN.test(parts[i]?.words[0]?.text ?? "") || parts[i]?.words.length !== 1) return false;
  if (find.some((f) => FOR_THEM.test(f))) return false;
  if (parts.some((q) => THEIR_TRAITS.has(has(q, "trait")?.id as TraitId))) return false;
  for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
    const word = parts[j]?.words[0]?.text ?? "";
    if (WITH.test(word)) return false;
    if (speaks(parts[j] as Piece)) break;
  }
  return true;
}
/** (Else they only say who is coming along.) */
const CHILDREN = /^(kind|kindern?|kids|children|kinderen|enfants|famil(y|ien?|ies|les?))$/;
const isMore = (p: Piece | undefined, lexicon: Lexicon) =>
  !!p && (isDish(p, lexicon) || (p.words.length === 1 && CHILDREN.test(p.words[0]?.text ?? "")));
/** What joins the piece there to the one before, and where the second thing begins. */
function linkAt(parts: Piece[], j: number): { by: "or" | "and" | "comma"; at: number } | undefined {
  const [word, more] = parts[j]?.words ?? [];
  if (!word) return undefined;
  if (!more && OR.test(word.text)) return { by: "or", at: j + 1 };
  if (!more && AND.test(word.text)) return { by: "and", at: j + 1 };
  return word.sign ? { by: word.sign, at: j } : word.comma ? { by: "comma", at: j } : undefined;
}
const isLike = ({ as, values }: Unwanted) => as === "trait" && ADJECTIVES.has(values[0] as TraitId);

/**
 * All that a "not" is about: "nicht Aldi oder Rewe", "weder vegan noch vegetarisch", "no gallery,
 * church or museum". `open`: it may be meant too ("kein Grieche, Italiener"): nobody knows.
 */
function unwantedFrom(parts: Piece[], from: number, lexicon: Lexicon, found: boolean) {
  const first = unwantedAt(parts, from, lexicon);
  if (!first) return undefined;
  const all = [first];
  /** Behind commas: what they are shows at the end of the list. */
  let waiting: Unwanted[] = [];
  const open: Unwanted[] = [];
  for (;;) {
    const last = waiting.at(-1) ?? (all.at(-1) as Unwanted);
    const link = linkAt(parts, last.to + 1);
    // ("no dogs, with a terrace")
    if (!link || WITH.test(parts[link.at]?.words[0]?.text ?? "")) break;
    const [or, and] = [link.by === "or", link.by === "and"];
    const next = unwantedAt(parts, link.at, lexicon);
    if (!next) {
      // "ohne Hunde und Kinder", "ohne Musik, Maultaschen": the second isn't wished for
      if (isMore(parts[link.at], lexicon))
        open.push({ as: "names", values: [], from: link.at, to: link.at });
      break;
    }
    if (or) {
      if (isLike(next) === isLike(last)) all.push(...waiting, next);
      else open.push(...waiting, next);
      waiting = [];
      if (open.length) break;
      continue;
    }
    if (isLike(next)) break;
    const same = next.as === last.as;
    if (and) {
      if (same && next.as !== "trait") all.push(...waiting, next);
      else if (next.as === "trait") open.push(...waiting, next);
      else break;
      waiting = [];
      if (open.length) break;
    } else if (same || next.as === "trait") waiting.push(next);
    else break;
  }
  // "kein Museum, Park": before anything was looked for it is what is
  if (waiting[0]?.as !== "find" || found) open.push(...waiting);
  const to = Math.max(...[...all, ...open].map((u) => u.to));
  return { all, open, to };
}

/** "any restaurant but Italian", but not "any café, but a quiet one", "any bar but with wifi" */
function isAnyBut(parts: Piece[], i: number): boolean {
  const next = parts.slice(i + 1).find((q) => speaks(q) || !q.meanings.length);
  // (a brand has no meaning yet)
  const only =
    next && ["trait", "not", "beside", "loc", "open"].some((is) => has(next, is as "loc"));
  return !!next && !only && parts.slice(0, i).some((q) => q.words.some((w) => /^any/.test(w.text)));
}
/** "Kneipe, wo man abends essen kann": what follows is about the one before. */
const THERE_ONE = /^(wo|where|waar|which|that|who|qui|ou|dont|die|das|man|one|we|you|wir|je|jij)$/;
/**
 * "Frühstück und abends essen", "café and tonight dinner": the meal behind the time of day is
 * another stop. But "Restaurant und abends Pizza" may be one place, "vegan und abends offen" is.
 */
function isLaterMeal(group: Piece[], all: Piece[], k: number, lexicon: Lexicon): boolean {
  const [word] = all[k]?.words ?? [];
  // (not "en terrasse")
  const and = all[k]?.words.length === 1 && /^(und|and|en|et)$/.test(word?.text ?? "");
  if (!and && !word?.comma) return false;
  const until = all.slice(k).findIndex((q) => has(q, "part") || has(q, "day"));
  const said = all.slice(k, k + until).flatMap((q) => q.words.map((w) => w.text));
  if (said.some((w) => THERE_ONE.test(w))) return false;
  const when = (q: Piece | undefined) => !!q && (!!has(q, "part") || !!has(q, "day"));
  const behind = all.slice(and ? k + 1 : k).filter((q) => speaks(q) || !q.meanings.length);
  // ("mittags und abends Pizza", "Samstag und Sonntag abends Pizza"; "Brunch am Sonntag und abends …")
  const last = all[k - 1];
  if (has(last, "part") || (has(last, "day") && has(behind[0], "day"))) return false;
  const first = behind.findIndex((q) => !when(q));
  const meal = behind[first];
  if (first < 1 || !meal || !behind.slice(0, first).some((q) => has(q, "part"))) return false;
  // ("Brunch, Sonntag vormittags, Café mit Terrasse": a list of keywords about one place)
  if (!and && meal.words[0]?.comma) return false;
  const isStop = (q: Piece) => !!has(q, "kind") || MEALS.has(has(q, "trait")?.id as TraitId);
  const eats = (q: Piece) => !!has(q, "kind")?.find.includes("amenity=restaurant");
  // ("Café und nachmittags Kuchen", "Hotel und morgens Frühstück": there)
  const offers = (q: Piece) => !!has(q, "kind")?.find.some((f) => FOODISH.has(f) || STAYS.test(f));
  if (has(meal, "trait") && !has(meal, "kind") && group.some(offers)) return false;
  // ("Bar, heute Abend Cocktails": without an "and" a dish may be there)
  const food =
    !!has(meal, "cuisine") ||
    (isDish(meal, lexicon) &&
      (and || group.some((q) => MEALS.has(has(q, "trait")?.id as TraitId)))) ||
    MEALS.has(has(meal, "trait")?.id as TraitId) ||
    !!has(meal, "kind")?.find.some((f) => W.EATING.includes(f) && !/bar|pub/.test(f));
  // ("Italiener und abends in eine Bar" are two, "Italiener und heute Abend essen" is one)
  const before = (q: Piece) => isStop(q) || (!food && isFare(q, lexicon));
  return (isStop(meal) || food) && group.some(before) && !(food && group.some(eats));
}

/** Which day a piece names: "Sonntag", "tonight". */
const dayOf = (p: Piece): AskTime["day"] | undefined =>
  has(p, "day")?.day ?? (has(p, "part")?.today ? "today" : undefined);
/**
 * "dinner tonight and breakfast tomorrow", "Museum am Samstag, Zoo am Sonntag": another day is
 * another stop. But "Café am Samstag und Sonntag" is one place, and "Café und morgen Frühstück"
 * may be.
 */
function isOtherDay(groups: Piece[][], all: Piece[], k: number, lexicon: Lexicon): boolean {
  const group = groups.at(-1) as Piece[];
  const [word] = all[k]?.words ?? [];
  const and = all[k]?.words.length === 1 && /^(und|and|en|et)$/.test(word?.text ?? "");
  if (!and && !word?.comma) return false;
  const isMealOf = (q: Piece) =>
    MEALS.has(has(q, "trait")?.id as TraitId) || has(q, "kind")?.find.join() === W.EATING.join();
  const wish = (q: Piece) =>
    !!has(q, "kind") || !!has(q, "cuisine") || isDish(q, lexicon) || isMealOf(q);
  const behind = all.slice(and ? k + 1 : k);
  const end = behind.findIndex((q) => has(q, "then") || (q.words.length === 1 && isAnd(q)));
  const rest = end < 0 ? behind : behind.slice(0, end);
  const [when, what] = [rest.findIndex((q) => !!dayOf(q)), rest.findIndex(wish)];
  if (when < 0 || what < 0 || !group.some(wish)) return false;
  const fed = MEALS.has(has(rest[what], "trait")?.id as TraitId);
  const said = group.flatMap((q) => q.words);
  // "ein Café, das samstags offen ist und sonntags Brunch hat": the same café, on both days
  // ("Bar mit Terrasse heute Abend und morgen Frühstück" are two)
  const same = said.some((w) => /^(mit|with|met|avec)$/.test(w.text) || OPEN.test(w.text));
  const place = group.flatMap((q) => has(q, "kind")?.find ?? []);
  const own = [group.map(dayOf).find((d) => !!d), dayOf(rest[when] as Piece)];
  const always = own.every((d) => !!d && d !== "today" && d !== "tomorrow");
  if (fed && same && always && place.some((f) => FOODISH.has(f) || STAYS.test(f)))
    if (place.join() !== W.EATING.join()) return false;
  // ("Restaurant heute Abend, danach eine Bar, morgen Frühstück": the bar is today's too)
  const before = groups
    .flat()
    .map(dayOf)
    .findLast((d) => !!d);
  if (before) return before !== dayOf(rest[when] as Piece);
  // ("Museum und morgen Frühstück": nobody has breakfast at a museum)
  const elsewhere = fed && place.length > 0 && !place.some((f) => FOODISH.has(f) || STAYS.test(f));
  const kind = !!has(rest[what], "kind") || elsewhere || (fed && groups.length > 1);
  return (and || groups.length > 1) && when < what && (group.some(isMealOf) || kind);
}
const OPEN = /^(offen|geoffnet|open|opens|geopend|ouverte?s?|opened)$/;
/**
 * Whether the day behind a "then" is that stop's alone: "dinner at 8 and then tomorrow a museum",
 * "dinner, then breakfast tomorrow". But "breakfast, then a museum on Sunday" is one Sunday.
 */
function isOwnDay(
  group: Piece[],
  time: AskTime,
  before: AskStop | undefined,
  lexicon: Lexicon,
): "yes" | "unsure" | "" {
  const [day, at] = [group.map(dayOf).find((d) => !!d), before?.time?.at ?? ""];
  if (!day || day === "today") return "";
  const what = group.findIndex(
    (q) => !!has(q, "kind") || isFare(q, lexicon) || MEALS.has(has(q, "trait")?.id as TraitId),
  );
  if (group.findIndex((q) => !!dayOf(q)) < what) return "yes";
  if (!/^\d/.test(at)) return "";
  const morning = group.some((q) => /^(breakfast|brunch)$/.test(has(q, "trait")?.id ?? ""));
  if (morning ? at >= "12:00" : /^\d/.test(time.at ?? "") && (time.at ?? "") < at) return "yes";
  return at >= "17:00" && !time.at ? "unsure" : "";
}
const isAnd = (q: Piece) => /^(und|and|en|et)$/.test(q.words[0]?.text ?? "");

const OR = /^(oder|or|of|ou|noch|nor|ni)$/;
const MEATLESS = new Set<TraitId>(["vegan", "vegetarian"]);
const AND = /^(und|and|en|et|oder|or|of|ou)$/;
/** The English "of", which is the Dutch "or": "plenty of shade", "a view of the lake". */
const OF_WHAT =
  /^(lots?|plenty|kind|sort|type|bit|cup|glass|out|because|instead|piece|slice|bottle|couple|some|most|one|all|none|front|top|middle|cent(re|er)|side|end)$/;
function isOr(parts: Piece[], j: number): boolean {
  const word = parts[j]?.words[0];
  if (!word || !/^(oder|or|of|ou)$/.test(word.text) || word.raw.toLowerCase() === "où")
    return false;
  if (word.text !== "of") return true;
  const [front, behind] = [parts[j - 1]?.words.at(-1)?.text, parts[j + 1]?.words[0]?.text];
  return !OF_WHAT.test(front ?? "") && !/^(an?|the|this|our|my|any)$/.test(behind ?? "");
}
/**
 * How what stands there is joined to the thing said before it: "Italiener oder ein Burger",
 * "dinner and a bar". `at`: that thing.
 */
function joinOf(parts: Piece[], i: number): { by: "or" | "and" | "comma"; at: number } | undefined {
  let by: "or" | "and" | undefined = parts[i]?.words[0]?.sign;
  let comma = !!parts[i]?.words[0]?.comma;
  for (let j = i - 1; j >= 0; j--) {
    const q = parts[j] as Piece;
    const word = q.words[0] as Token;
    if (speaks(q) || !q.meanings.length)
      return by || comma ? { by: by ?? "comma", at: j } : undefined;
    if (isOr(parts, j)) by ??= "or";
    else if (/^(und|and|en|et)$/.test(word.text)) by ??= "and";
    by ??= word.sign;
    comma ||= word.comma && ARTICLE.test(word.text);
  }
  return undefined;
}
/** "nach dem Kino", but not "ich suche nach einem Kino". */
const isAfter = (parts: Piece[], i: number) =>
  parts[i]?.words[0]?.text === "nach" &&
  !parts
    .slice(0, i)
    .some((q) => q.words.some((w) => /^(such|frag|schau|guck|ausschau|lust)/.test(w.text)));
/** "ohne Bar" is a hotel that has none, "keine Bar" may be one that is none. */
const WITHOUT = /^(ohne|without|sans|zonder)$/;
const WITH = /^(mit|with|met|avec)$/;
/** "A café with wifi", "one that has a terrace": the thing is wished for, and not only spoken of. */
function wantsIt(parts: Piece[], i: number): boolean {
  // ("mit Terrasse" is one phrase)
  let j = WITH.test(parts[i]?.words[0]?.text ?? "") ? i : i - 1;
  while (
    j >= 0 &&
    !parts[j + 1]?.words[0]?.comma &&
    has(parts[j], "stop") &&
    !WITH.test(parts[j]?.words[0]?.text ?? "") &&
    !HAS.test(rawOf([parts[j] as Piece]))
  )
    j--;
  // ("unser Hotel hat kein Frühstück, wo kann man frühstücken?")
  for (let k = i; k >= 0; k--) {
    if (parts[k]?.words.some((w) => /^(wo|where|waar|ou)$/.test(w.text))) return true;
    if (parts[k]?.words[0]?.comma) break;
  }
  if (j < i && parts[j + 1]?.words[0]?.comma) return false;
  const front = parts[j];
  if (HAS.test(front ? rawOf([front]) : "")) return true;
  const [before] = parts.slice(Math.max(0, j - 1), j);
  // (not "Angst mit Hunden")
  return WITH.test(front?.words[0]?.text ?? "") && (!before || before.meanings.length > 0);
}
/** Words that begin something of its own: "mit Kindern, wo ist ein Museum?" */
const BEGINS =
  /^(wo|wohin|where|waar|ist|sind|is|are|est|gibt|find\w*|such\w*|zoek\w*|cherch\w*|dann|danach|then|puis|daarna|zum|zur|ins|to|into|nach|naar|geh\w*|go)$/;
/** "schöner", "sauber": what a thing is like, and nothing to look for. */
const NICE = folded(
  /^(sch[öo]n|nett|gut|toll|gro(ß|ss)|klein|eigen|sauber|sicher|nice|good|great|big|large|small|own|clean|safe|secure|schone?|mooie?|goede?|grote?|veilige?|bon|bonne|beau|belle|joli|grand|petit|propre|s[ûu]r|lecker|lekkere?|k[öo]stlich|authentisch|authentic|echt|richtig|wirklich|sehr|really|very|proper|decent|tasty|delicious|lovely|erg|heel|tr[èe]s|vraiment|d[ée]licieux|super|toll|fein|ordentlich|ganz|frisch|fresh|vers|verse|frais|fraiche?|g[üu]nstig|preiswert|vern[üu]nftig)(e[mnrs]?|es|s)?$/u,
);
/** "a | really | good | Italian", "ein | gemütlicher | Italiener": what only says what it is like. */
const saysLike = (p?: Piece) =>
  !!p &&
  (ADJECTIVES.has(has(p, "trait")?.id as TraitId) ||
    // ("ein hundefreundlicher Grieche", "a dog-friendly Greek")
    p.words.every(
      (w) => NICE.test(w.text) || /(freundlich(e[rnms]?)?|friendly|vriendelijke?)$/.test(w.text),
    ) ||
    /friendly$/.test(p.words.at(-1)?.text ?? ""));
/** The first of the words that say what the thing at `i` is like: "with | free parking". */
function likeFrom(parts: Piece[], i: number): number {
  let j = i;
  while (j > 0 && !parts[j]?.words[0]?.comma && !parts[j]?.words[0]?.sign) {
    const front = parts[j - 1] as Piece;
    const trait = has(front, "trait")?.id;
    const like = trait
      ? ADJECTIVES.has(trait)
      : !front.meanings.length || NICE.test(front.words[0]?.text ?? "");
    if (!like) break;
    j--;
  }
  return j;
}
/** "mit WLAN und Parkplatz?": whether what stands at `i` goes on with what "with" began. */
function goesWith(parts: Piece[], i: number): boolean {
  const led = parts.slice(0, i).findLastIndex((q) => WITH.test(q.words[0]?.text ?? ""));
  if (led < 0) return false;
  let j = likeFrom(parts, i);
  // ("mit kostenlosem Parkplatz")
  const like = j < i;
  while (j > led && !parts[j]?.words[0]?.comma && ARTICLE.test(parts[j - 1]?.words[0]?.text ?? ""))
    j--;
  const link = parts[j]?.words[0];
  const between = parts.slice(led + 1, i);
  // ("mit Kindern, ein Museum?" is another place, "mit WLAN, Museum?" isn't. "mit Terrasse" is
  // one piece)
  const kind = has(parts[i], "kind")?.find.join();
  const said = parts.slice(led, i).some(speaks);
  const comma = !!link?.comma && (!kind || !!ITS_OWN[kind] || said);
  const joined =
    comma ||
    link?.sign ||
    AND.test(parts[j - 1]?.words.at(-1)?.text ?? "") ||
    (like && j - 1 === led);
  return !!joined && !between.some((q) => q.words.some((w) => BEGINS.test(w.text)));
}
const FOODISH = new Set([...W.EATING, "shop=bakery", "shop=pastry", "shop=confectionery"]);
/** Whether one gets something to eat there: else a cuisine is about another place. */
const cooks = (find: string[]) =>
  find.some(
    (f) =>
      FOODISH.has(f) ||
      /^(craft=(bakery|brewery|caterer|confectionery|distillery|winery)|amenity=(ice_cream|marketplace)|shop=(deli|butcher|farm))/.test(
        f,
      ),
  );
/** "Pizza, Restaurant": the same wish in other words. "Pizza, Bar" may be two. */
const isMeal = (find: string[]) =>
  find.some((f) => f === "amenity=restaurant" || f === "amenity=fast_food");
/** Where one goes for a coffee or an ice cream: it costs less than a meal. */
const isSnack = (find: string[]) =>
  !find.includes("amenity=restaurant") &&
  find.some((f) =>
    /^(amenity=(cafe|ice_cream)|shop=(bakery|pastry|confectionery|ice_cream))$/.test(f),
  );
/** "Frühstück", "Brunch": a meal says where to go by itself, "vegan" only what it is like. */
const MEALS = new Set<TraitId>(["breakfast", "brunch", "lunchMenu", "cake"]);
/** "Bäckerei" is a shop, "Brot" is what it sells. */
const isShop = (p: Piece) =>
  /^(backer|bakker|baker|boulanger)/.test(foldWords(rawOf([p])).join(" "));
/** Words that are about something to eat, without a place to eat it: "Frühstück", "Döner", "vegan". */
const isFare = (p: Piece, lexicon: Lexicon) => {
  const trait = has(p, "trait")?.id;
  return !!has(p, "cuisine") || isDish(p, lexicon) || (!!trait && EATEN.has(trait));
};
/** Whether a dish is only OSM's word for what stands there. */
const isAlso = (p: Piece, dish: string) =>
  !!has(p, "dish")?.also.includes(dish) && fold(dish) !== fold(rawOf([p]));
/** "Pizza, Burger oder Döner": the comma is an "or", too. "Pizza, Salat" may be both. */
function endsInOr(parts: Piece[], i: number, lexicon: Lexicon): boolean {
  for (let j = i + 1; j < parts.length; j++) {
    if (!isDish(parts[j] as Piece, lexicon)) continue;
    const by = joinOf(parts, j)?.by;
    if (by !== "comma") return by === "or";
  }
  return false;
}
/** Whether a place looked for could be the other thing too: else "not a playground" says nothing. */
function mayBe(find: string[], other: string[]): boolean {
  if (!find.length || VAGUE.has(find.join())) return true;
  const sortOf = (f: string) =>
    FOODISH.has(f) ? "food" : /^(shop|tourism|historic|sport)=/.exec(f)?.[1];
  const sorts = new Set(find.map(sortOf));
  return other.some((f) => find.includes(f) || (sortOf(f) && sorts.has(sortOf(f))));
}
/** "muss nicht vegan sein", "brauche kein WLAN": it may be, or not. */
const NEEDS = folded(/^(muss|mussen|musst|brauch\w*|benotig\w*|need|needs|hoeft|hoeven|besoin)$/);
function isNeedless(parts: Piece[], not: number): boolean {
  for (let j = not; j > 0 && !parts[j]?.words[0]?.comma; j--) {
    const q = parts[j - 1] as Piece;
    if (q.words.some((w) => NEEDS.test(w.text))) return true;
    if (speaks(q)) break;
  }
  // "ohne WLAN geht auch", "without wifi is fine too"
  const said = parts.slice(not + 1).flatMap((q) => q.words.map((w) => w.text));
  return folded(
    /(^| )((geht|ginge|ist|ware|passt|reicht) (auch|egal|ok|okay|in ordnung|kein problem|nicht schlimm)|(is|would be|s) (also |totally |perfectly )?(ok|okay|fine|alright|no problem)|(mag|kan|is) ook|(is|kan) (ook )?(goed|prima|ok)|(ca va|c est bon|convient) aussi)( |$)/,
  ).test(said.join(" "));
}
/** "a playground, which is fenced": the comma doesn't end what is said about it. */
const RELATIVE = folded(/^(der|die|das|den|dem|wo|which|that|where|waar|qui|que|ou|dont)$/);

const lastOf = (parts: Piece[], i: number) => parts[i]?.words.at(-1)?.text ?? "";
/** The car park or the wifi a place has, if the word at `i` is said of it, and the piece it is in. */
function thingAt(parts: Piece[], i: number): TraitId | undefined {
  for (let j = i; j > 0; j--) {
    const word = parts[j]?.words[0];
    if (word?.sign || (word?.comma && !RELATIVE.test(word.text))) return undefined;
    const front = parts[j - 1] as Piece;
    const id = has(front, "trait")?.id ?? ITS_OWN[has(front, "kind")?.find.join() ?? ""];
    if (id) return id;
    const said = front.words[0]?.text ?? "";
    // ("Hotel mit Parkplatz in ruhiger Lage", "avec parking au calme": the hotel is)
    if (!has(front, "stop") || /^(in|im|an|am|auf|at|on|op|au|aux|dans|en)$/.test(said))
      return undefined;
    if (AND.test(said) || OR.test(said) || WITH.test(said)) return undefined;
  }
  return undefined;
}
/** Where one drinks, and may get nothing to eat. */
const pours = (f: string) => /^amenity=(bar|pub|nightclub|biergarten)$/.test(f);
const DINNER = /^(dinner|abendessen|avondeten|diner)$|^zu abend essen$/;
/** "a diner open on Sunday" is a place, the Dutch and French "diner" a meal. */
const isDinner = (parts: Piece[], i: number) =>
  (DINNER.test(parts[i]?.words[0]?.text ?? "") ||
    DINNER.test(parts[i]?.words.map((w) => w.text).join(" ") ?? "")) &&
  !(
    parts[i]?.words[0]?.raw.toLowerCase() === "diner" &&
    parts.some((q) =>
      q.words.some((w) =>
        /^(on|near|that|with|the|for|my|is|are|today|tomorrow|\p{L}{3,6}day)$/u.test(w.text),
      ),
    )
  );
const isLunch = (p: Piece) =>
  /^(lunch|lunchen|mittagessen|dejeuner|zu mittag essen)( |$)/.test(
    p.words.map((w) => w.text).join(" "),
  );
/** What a hotel or a gym may have itself. */
const IN_HOUSE =
  /^(amenity=(restaurant|bar|cafe|pub|spa)|leisure=(swimming_pool|fitness_centre|sauna|hot_tub|spa|playground)|shop=massage|sport=.*)$/;
const STAYS = /^tourism=(hotel|hostel|guest_house|motel|apartment|chalet)$/;

/** "10 minutes on foot from the station" */
const FROM = /^(von|vom|from|ab|depuis|vanaf|van|vanuit|de|du)$/;

/** One stop's words. `goesOn`: they add to the question before ("and near a playground?"). */
function readStop(
  parts: Piece[],
  lexicon: Lexicon,
  where: { is?: AskWhere },
  left: string[],
  goesOn: boolean,
  reach: { from?: string } | undefined,
  /** What the question before looked for. */
  before: string[],
) {
  const stop: AskStop = { find: [], traits: [], nearby: [] };
  const denied = new Map<AskTrait, string>();
  const time: Partial<AskTime> = {};
  let open = false;
  let sort: AskQuery["sort"];
  let than: AskQuery["than"];
  /** Some of the time is a must. */
  let firm = false;
  /** "a pub where I can eat …": of its food nobody knows, unless a dish is asked for. */
  const dry: string[] = [];
  /** Marks the wish read last as one that isn't a must. */
  let ease: (() => void) | undefined;
  /** What the traits go to: the place itself, or the one close by. */
  let target: Pick<AskStop, "find" | "traits"> = stop;
  /** Where the one close by was read, and whether a wish behind it is about it or the place itself. */
  let nearAt = 0;
  let nearHas = false;
  const about = (id: TraitId, i: number) => {
    if (target === stop) return stop;
    const between = parts.slice(nearAt + 1, i + 1);
    const comma = between.some((q) => q.words[0]?.comma && !RELATIVE.test(q.words[0].text));
    // "near a park and with wifi" is about the place, "near a café with wifi and cake" isn't
    const and =
      !nearHas && between.some((q) => AND.test(q.words[0]?.text ?? "") || q.words[0]?.sign);
    const [one, other] = comma || and ? [stop, target] : [target, stop];
    // ("a restaurant near a playground, vegan", "a playground near a café, vegan")
    const able = (s: typeof target) => {
      // ("am See mit Terrasse" after a restaurant: the terrace is the restaurant's)
      const find = s === stop && !s.find.length ? before : s.find;
      return FOOD_TRAITS.has(id)
        ? find.some((f) => W.EATING.includes(f) || STAYS.test(f))
        : OUTSIDE_TRAITS.has(id) || !find.every((f) => OUTSIDE.test(f));
    };
    const to = able(one) || !able(other) ? one : other;
    nearHas = to === target;
    return to;
  };
  /** What was read as a kind of place, if it is something one gets there. */
  let goods: string | undefined;
  /** The question before was about something to eat, wherever. */
  const ate = before.join() === W.EATING.join();
  /** "ideally" holds for what follows, up to here. */
  let idealUntil = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i] as Piece;
    const next = parts[i + 1];
    const optional = i < idealUntil;
    // "outside Ulm", "buiten het centrum": out of town, and no terrace in it. (But "outside in Ulm")
    if (
      /^(outside|buiten|dehors)$/.test(p.words.at(-1)?.text ?? "") &&
      next &&
      isPlaceBehind(next, parts[i + 2])
    ) {
      left.push(rawOf([p]));
      continue;
    }
    const kindNext = (() => {
      // "near a café": articles in between
      for (let j = i + 1; j < parts.length && j <= i + 3; j++) {
        const q = parts[j] as Piece;
        // ("mit Kindern, ein Museum?": who comes along, and then a place)
        if (WITH.test(p.words[0]?.text ?? "") && j > i + 1) {
          const [front, one] = [parts[j - 1]?.words[0]?.text ?? "", q.words[0]];
          if (one?.comma || AND.test(one?.text ?? "") || CHILDREN.test(front)) return undefined;
        }
        if (has(q, "kind")) return j;
        if (!has(q, "stop")) return undefined;
      }
      return undefined;
    })();
    const word = p.words.map((t) => t.text).join(" ");
    const ofPlace = target === stop;
    // "not a chain", "but no pizzeria"
    if (has(p, "not")) {
      // "no, Greek", "no I want a bar": it is about the answer before, not about the wish
      if (
        word === "no" &&
        (next?.words[0]?.comma || /^(i|we|let|make|rather)$/.test(next?.words[0]?.text ?? ""))
      ) {
        left.push(rawOf([p]));
        continue;
      }
      const not = unwantedFrom(parts, i + 1, lexicon, stop.find.length > 0);
      if (!not) {
        left.push(rawOf([p]));
        continue;
      }
      const rawAt = ({ from, to }: Unwanted) => rawOf(parts.slice(from, to + 1));
      // "ohne Spielplatz (in der Nähe)": what it must not have or be close to, no query can say
      const behind = parts[not.to + 1];
      const close =
        has(behind, "nearMe") ||
        /^(nebenan|daneben|ernaast|erbij)$/.test(behind?.words[0]?.text ?? "");
      const base = stop.find.length ? stop.find : before;
      const kindOf = not.all.find((u) => u.as === "find")?.values;
      // ("Schwimmbad, kein Freibad": no query can tell them apart)
      const same = base.length > 0 && base.every((f) => kindOf?.includes(f));
      const pool = not.all.some((u) => poolOf(rawAt(u).toLowerCase().replace("ä", "a")));
      const vain = kindOf && (close || same || pool || WITHOUT.test(word) || !mayBe(base, kindOf));
      if (vain || isNeedless(parts, i)) {
        const to = vain && close ? not.to + 1 : not.to;
        left.push(rawOf(parts.slice(i, to + 1)));
        i = to;
        continue;
      }
      const wishes: AskTrait[] = [];
      for (const u of not.all) {
        if (u.as !== "trait") {
          stop.not = notToo(stop.not, { [u.as]: u.values });
          continue;
        }
        const id = u.values[0] as TraitId;
        const { traits } = about(id, i);
        const wish: AskTrait = { id, not: true, ...(optional ? { optional } : {}) };
        denied.set(wish, rawOf(parts.slice(i, u.to + 1)));
        if (NEVER_NOT.has(id) || traits.some((t) => t.id === id && !t.not))
          left.push(rawOf([p]), rawAt(u));
        else if (!traits.some((t) => t.id === id)) {
          traits.push(wish);
          wishes.push(wish);
        }
      }
      left.push(...not.open.map(rawAt));
      ease = wishes.length
        ? () => {
            for (const wish of wishes) wish.optional = true;
          }
        : undefined;
      i = not.to;
      continue;
    }
    // "near my hotel": the user's own words for a place, as "my mother" is
    const mine = (() => {
      const is = (q: Piece | undefined) => MINE.test(q?.words.map((t) => t.text).join(" ") ?? "");
      const j = is(p) ? i : is(next) ? i + 1 : kindNext === undefined ? -1 : kindNext - 1;
      const owned = parts[j + 1];
      if (j < i || !is(parts[j])) return undefined;
      const what = owned?.words.map((t) => t.text).join(" ") ?? "";
      // ("my school", "meinem Bruder": words we don't know are theirs, too)
      const own = owned && !owned.meanings.length;
      return own || (has(owned, "kind") && !GOODS.test(what)) || has(owned, "cuisine")
        ? j
        : undefined;
    })();
    if (mine !== undefined && (mine === i || has(p, "beside") || has(p, "loc") || ON.test(word))) {
      const near = mine > i && !WITH.test(word);
      const text = rawOf(parts.slice(near ? mine : i, mine + 2));
      if (near && (!where.is || where.is.kind === "me")) where.is = { kind: "place", text };
      else left.push(text);
      ease = undefined;
      i = mine + 1;
      continue;
    }
    const more = has(p, "closer") ? "closer" : has(p, "cheaper") ? "cheaper" : undefined;
    if (more && goesOn) {
      // "cheaper and closer": one of them can be compared
      if (than && than !== more) left.push(rawOf([p]));
      else than = more;
      continue;
    }
    if (reach && !reach.from && FROM.test(word) && next && !speaks(next)) {
      const start = parts.slice(i + 1).findIndex((q) => !has(q, "stop"));
      const name = parts.slice(i + 1 + Math.max(0, start));
      const size = nameLength(name);
      if (start >= 0 && start < 3 && size && !name[0]?.meanings.length) {
        reach.from = rawOf(name.slice(0, size));
        i += start + size;
        continue;
      }
    }
    // where "nach dem Kino", "neben dem Rewe" and "(Blick) auf den See" lead
    const there = (() => {
      let j = i + 1;
      while (j < i + 4 && has(parts[j], "stop") && ARTICLE.test(parts[j]?.words[0]?.text ?? ""))
        j++;
      return j;
    })();
    const thing = parts[there];
    const isFood = (q: Piece | undefined) =>
      !!q && (!!has(q, "kind") || !!has(q, "cuisine") || isDish(q, lexicon));
    // "nach der Bar noch etwas essen": two places, one after the other
    // ("vegan essen nach dem Café", but "nach einem Café mit Kuchen" is a look for one)
    const the = /^(dem|der|den)$/.test(parts[i + 1]?.words[0]?.text ?? "");
    const isWish = (q: Piece) =>
      isFood(q) ||
      (the && /^(vegan|vegetar|halal|gluten|br|cake|lunch)/.test(has(q, "trait")?.id ?? ""));
    if (isAfter(parts, i) && isFood(thing) && parts.some((q) => q !== thing && isWish(q))) {
      left.push(rawOf(parts.slice(i, there + 1)));
      i = there;
      continue;
    }
    // "Blick auf den See", "auf dem Markt": not that it is open
    if (word === "auf" && thing && (there > i + 1 || has(parts[i - 1], "trait")?.id === "view")) {
      left.push(rawOf(parts.slice(i, there + 1)));
      i = there;
      continue;
    }
    // "Café neben Rewe": there are many, and it isn't one
    const besides =
      has(p, "beside") &&
      !WITH.test(word) &&
      thing?.words[0]?.capital &&
      !parts[i + 1]?.words[0]?.comma
        ? brandAt(parts, there, lexicon)
        : undefined;
    if (besides && (stop.find.length || !has(p, "loc"))) {
      left.push(rawOf(parts.slice(i, there + besides.size)));
      i = there + besides.size - 1;
      continue;
    }
    // ("Burger King", though "burger" means something too)
    const chain = p.words[0]?.capital && !stop.name ? brandAt(parts, i, lexicon) : undefined;
    if (chain && chain.size > 1) {
      stop.name = chain.name;
      if (!stop.find.length || stop.find.some((f) => chain.find.includes(f)))
        stop.find = chain.find;
      ease = undefined;
      i += chain.size - 1;
      continue;
    }
    const close = kindNext === undefined ? undefined : has(parts[kindNext], "kind")?.find;
    const said =
      !!stop.cuisine || !!stop.dish || stop.traits.some((t) => EATEN.has(t.id)) || (goesOn && ate);
    // "Frühstück beim Bäcker" is at the baker's, not near one
    // (but "beim Museum" is near it)
    const house = !!close && (cooks(close) || close.some((f) => STAYS.test(f)));
    const by = /^(bei|beim|bij)( |$)/.test(word);
    const at = by && house && said && !stop.find.length;
    if (
      goods &&
      close &&
      // ("Mittagessen in Essen")
      !(bareLoc(p) && isTown(parts[kindNext ?? i], parts[(kindNext ?? i) + 1])) &&
      THERE.test(word) &&
      (house || !(by || close.every((f) => OUTSIDE.test(f))))
    ) {
      const both = stop.find.filter((f) => close.includes(f));
      const eats = stop.find.join() === W.EATING.join();
      const has = MEAL.test(goods)
        ? close.every((f) => W.EATING.includes(f))
        : cooks(close) || close.every((f) => FOODISH.has(f));
      // ("Kaffee im Museum", "dinner at a pub": whether it has any, no query can say)
      if (FED.test(goods) && close.every(pours)) dry.push(goods);
      else if (!both.length && !(eats && has)) left.push(goods);
      stop.find = both.length ? both : close;
      goods = undefined;
      i = kindNext as number;
      continue;
    }
    // two things close to each other: "playground near a café", "Café mit Spielplatz"
    const beside =
      (has(p, "beside") && !at) ||
      // "am See", "an einem Spielplatz", "at the beach"
      (ON.test(word) && !!close?.every((f) => OUTSIDE.test(f)));
    // "Pizza" and then "im Park?": in it, no query can say
    if (goesOn && !stop.find.length && has(p, "loc") && !beside && close && kindNext && !at)
      if (!(ate && cooks(close)) && !(bareLoc(p) && isTown(parts[kindNext], parts[kindNext + 1]))) {
        left.push(rawOf(parts.slice(i, kindNext + 1)));
        i = kindNext;
        continue;
      }
    // "Frühstück am See", "Döner neben dem Park" and "am See frühstücken" are about somewhere to eat
    const fare = () => {
      if (said) return true;
      const after = parts.findIndex((q, j) => j > (kindNext ?? i) && speaks(q));
      if (after < 0 || !close || cooks(close) || close.some((f) => STAYS.test(f))) return false;
      const next = parts[after] as Piece;
      return (
        joinOf(parts, after)?.by !== "or" &&
        !parts.slice((kindNext ?? i) + 1, after).some((q) => WITH.test(q.words[0]?.text ?? "")) &&
        (isFare(next, lexicon) || has(next, "kind")?.find.join() === W.EATING.join())
      );
    };
    if (!stop.find.length && !goesOn && beside && close && fare()) {
      // ("Pizza mit Eis": from one place or from two?)
      if (WITH.test(word) && cooks(close)) {
        left.push(rawOf(parts.slice(i, (kindNext as number) + 1)));
        i = kindNext as number;
        continue;
      }
      stop.find = W.EATING;
    }
    if ((stop.find.length || goesOn) && beside && kindNext !== undefined) {
      const kind = has(parts[kindNext], "kind") as { find: string[] };
      // "eine Bar mit gutem Essen" isn't one with a restaurant close by
      if (kind.find.join() === W.EATING.join() && WITH.test(word)) {
        if (!stop.find.length || !stop.find.every((f) => /restaurant|food/.test(f)))
          left.push(rawOf(parts.slice(i, kindNext + 1)));
        i = kindNext;
        continue;
      }
      // "Hotel mit Restaurant", "gym with a pool": in the house, and not one close by
      const inHouse =
        WITH.test(word) &&
        (stop.find.length ? stop.find : before).some(
          (f) => STAYS.test(f) || f === "leisure=fitness_centre",
        ) &&
        kind.find.some((f) => IN_HOUSE.test(f)) &&
        !has(parts[kindNext + 1], "nearMe");
      // ("Restaurant mit Raucherbereich")
      if (inHouse || (WITH.test(word) && kind.find.includes("amenity=smoking_area"))) {
        // ("mit Schwimmbad und Sauna")
        let to = kindNext;
        for (let j = to + 1; j < parts.length; j++) {
          const q = parts[j] as Piece;
          if (has(q, "kind")?.find.some((f) => IN_HOUSE.test(f))) to = j;
          else if (speaks(q) || !q.meanings.length) break;
        }
        left.push(rawOf(parts.slice(i, to + 1)));
        i = to;
        continue;
      }
      // "Bar mit Cocktails", "Bäckerei mit Kaffee", "café with books": what it has, and no shop
      // close by. (A playground has none, "mit einem Supermarkt in der Nähe" is about one.)
      const wares = stop.find.length ? stop.find : before;
      const sold =
        kind.find.every((f) => /^shop=/.test(f)) &&
        !wares.every((f) => OUTSIDE.test(f)) &&
        !has(parts[kindNext + 1], "nearMe");
      if (WITH.test(word) && (sold || kind.find.some((f) => wares.includes(f)))) {
        left.push(rawOf(parts.slice(i, kindNext + 1)));
        i = kindNext;
        continue;
      }
      // "Hotel mit einem Parkplatz", "restaurant met een toilet": the house's own. (A playground
      // has none, and "in der Nähe" says that another one will do.)
      const own = ITS_OWN[kind.find.join()];
      const [then, last] = parts.slice(kindNext + 1);
      const nextToIt =
        has(then, "beside") && (!last || /^(it|them)$/.test(last.words[0]?.text ?? ""));
      if (
        own &&
        WITH.test(word) &&
        !wares.every((f) => OUTSIDE.test(f)) &&
        !has(then, "nearMe") &&
        !nextToIt
      ) {
        // "mit einem Parkplatz oder einer Tiefgarage" is one wish, any other "or" none we know
        let to = kindNext;
        let other = false;
        for (let link = linkAt(parts, to + 1); link?.by === "or"; link = linkAt(parts, to + 1)) {
          to = link.at;
          while (to < parts.length - 1 && !speaks(parts[to] as Piece) && has(parts[to], "stop"))
            to++;
          const q = parts[to];
          if ((has(q, "trait")?.id ?? ITS_OWN[has(q, "kind")?.find.join() ?? ""]) !== own)
            other = true;
        }
        if (other) {
          left.push(rawOf(parts.slice(i, to + 1)));
          i = to;
          continue;
        }
        if (!stop.traits.some((t) => t.id === own)) {
          const wish: AskTrait = { id: own, ...(optional ? { optional } : {}) };
          stop.traits.push(wish);
          ease = () => {
            wish.optional = true;
          };
        }
        i = to;
        continue;
      }
      const pool = poolOf(parts[kindNext]?.words.map((w) => w.text).join(" ") ?? "");
      const nearby: AskNearby = {
        ...{ find: kind.find, traits: pool ? [{ id: pool }] : [], withinM: 300 },
        ...(optional ? { optional } : {}),
      };
      stop.nearby.push(nearby);
      ease = () => {
        nearby.optional = true;
      };
      target = nearby;
      i = kindNext;
      nearAt = i;
      nearHas = false;
      // "… in der Nähe" right behind it belongs to it, but not "near a playground, near me"
      if (isItsNearby(parts[i + 1])) i++;
      continue;
    }
    if (has(p, "route")) {
      const name = parts.slice(i + 1, i + 1 + nameLength(parts.slice(i + 1)));
      if (!name.length) left.push(word);
      // "in Ulm auf dem Weg nach …": both can't be looked at
      if (where.is?.kind === "place") left.push(where.is.text);
      // "on the way to the museum": to which one?
      if (name.length && name.every((q) => has(q, "stop"))) left.push(rawOf([p, ...name]));
      else where.is = { kind: "route", to: rawOf(name) };
      ease = undefined;
      i += name.length;
      continue;
    }
    if (has(p, "between")) {
      const and = parts.findIndex(
        (q, j) => j > i + 1 && /^(und|and|en|et)$/.test(q.words[0]?.text ?? ""),
      );
      const from = parts.slice(i + 1, and);
      const start = from.find((q) => !has(q, "stop"));
      // (not "zwischen 14 und 16 Uhr", but "zwischen 89073 Ulm und …")
      const place =
        start &&
        isPlace(start) &&
        !HOURS.has(start.words[0]?.text ?? "") &&
        /^(\p{L}|\d{4,5} \p{L})/u.test(rawOf(from));
      if (and > 0 && place) {
        const rest = parts.slice(and + 1);
        const end = rest.findIndex((q) => !has(q, "stop"));
        const size = nameLength(rest);
        const kind = size <= end && isPlace(rest[end] as Piece);
        const to = rest.slice(0, kind ? end + 1 : size);
        if (to.every((q) => has(q, "stop"))) left.push(word);
        if (where.is?.kind === "place") left.push(where.is.text);
        where.is = { kind: "route", from: rawOf(from), to: rawOf(to) };
        i = and + to.length;
        continue;
      }
    }
    if (has(p, "ideally")) {
      // "with a terrace if possible", but "ideally with a terrace"
      const [here, after] = [p.words[0], next?.words[0]];
      // ("de préférence en terrasse": no "and")
      const and = next?.words.length === 1 && AND.test(after?.text ?? "");
      const ends = !after || and || (after.comma && !here?.comma);
      // ("Italian if possible": what a place is stays a must)
      if (ends && parts.slice(0, i).some(speaks)) ease?.();
      else idealUntil = idealEnd(parts, i);
      continue;
    }
    const trait = has(p, "trait");
    const kind = has(p, "kind");
    // "mit Klo in der Nähe": not in it but close by
    // ("Spielplatz in Ulm", "mit WC in der Nähe": near the playground, and not near me)
    const withIt =
      !stop.find.length &&
      before.length > 0 &&
      parts.slice(0, i + 1).some((q) => WITH.test(q.words[0]?.text ?? "")) &&
      !(next && aboutMe(next));
    if (trait?.id === "parking" && withIt && has(next, "nearMe")) {
      stop.traits.push({ id: "parking", ...(optional ? { optional } : {}) });
      i++;
      continue;
    }
    if (trait?.id === "toilets" && (stop.find.length || withIt) && has(next, "nearMe")) {
      const nearby: AskNearby = {
        ...{ find: ["amenity=toilets"], traits: [], withinM: 300 },
        ...(optional ? { optional } : {}),
      };
      stop.nearby.push(nearby);
      ease = () => {
        nearby.optional = true;
      };
      i++;
      continue;
    }
    // "Kaffee und Kuchen" after a place was named is what it should have
    if (kind || has(p, "cuisine") || has(p, "dish")) ease = undefined;
    // "any restaurant but Italian": what is it that isn't wanted?
    if (word === "but" && !p.words[0]?.comma && isAnyBut(parts, i)) {
      left.push(rawOf([p]));
      continue;
    }
    const join = joinOf(parts, i);
    const [either, both] = [join?.by === "or", join?.by === "and"];
    // "Kneipe, in der man auch essen kann": whether it has any food, that says nothing of
    const aMeal = kind?.find.join() === W.EATING.join();
    if (aMeal && stop.find.length && stop.find.every(pours)) {
      dry.push(rawOf([p]));
      continue;
    }
    // ("bakery that serves coffee": many do, and none of them says so)
    if (kind && DRINK.test(fold(word)) && stop.find.some((f) => f !== "amenity=cafe") && !either) {
      if (!VAGUE.has(stop.find.join())) {
        left.push(rawOf([p]));
        continue;
      }
    }
    // "Italiener mit veganem Eis", "Burgerladen mit glutenfreien Brötchen": no ice cream shop
    if (
      kind &&
      !isMeal(kind.find) &&
      (!stop.find.length || VAGUE.has(stop.find.join())) &&
      (stop.cuisine ||
        stop.dish ||
        // ("breakfast with gluten-free bread")
        (kind.find.join() === "shop=bakery" &&
          !isShop(p) &&
          stop.traits.some((t) => MORNING.has(t.id))))
    ) {
      let j = i - 1;
      while (
        j > 0 &&
        !parts[j + 1]?.words[0]?.comma &&
        (has(parts[j], "trait") || has(parts[j], "stop"))
      )
        if (WITH.test(parts[j]?.words[0]?.text ?? "")) break;
        else j--;
      if (j > 0 && WITH.test(parts[j]?.words[0]?.text ?? "") && !parts[j + 1]?.words[0]?.comma) {
        left.push(rawOf([p]));
        continue;
      }
    }
    // "Restaurant", "mit Terrasse und Parkplatz?": the restaurant's, and no search for car parks
    if (kind && !stop.find.length && before.length && goesWith(parts, i)) {
      const own = ITS_OWN[kind.find.join()];
      const close = has(next, "nearMe") || has(next, "beside");
      // ("mit WLAN oder Parkplatz": no query can say either of them)
      const or = joinOf(parts, i)?.by === "or" && !(own && stop.traits.at(-1)?.id === own);
      // ("mit kostenlosem Parkplatz": the parking is to be free, not the hotel)
      for (const q of parts.slice(likeFrom(parts, i), i)) {
        const like = has(q, "trait")?.id;
        const at = stop.traits.findIndex((t) => t.id === like);
        if (at < 0) continue;
        stop.traits.splice(at, 1);
        left.push(rawOf([q]));
      }
      if (!own || close || or || before.every((f) => OUTSIDE.test(f))) {
        left.push(rawOf(close ? [p, next as Piece] : [p]));
        if (close) i++;
      } else if (!stop.traits.some((t) => t.id === own))
        stop.traits.push({ id: own, ...(optional ? { optional } : {}) });
      continue;
    }
    if (kind && !stop.find.length) {
      stop.find = kind.find;
      const pool = poolOf(word);
      if (pool) stop.traits.push({ id: pool, ...(optional ? { optional } : {}) });
      if (GOODS.test(word)) goods = rawOf([p]);
      const eats = stop.cuisine || stop.dish;
      const fare = stop.traits.find((t) => EATEN.has(t.id));
      // "Frühstück, Museum", "vegan im Park": but "veganer Supermarkt", "Kuchen im Museum"
      const inside = !join && (has(parts[i - 1], "loc") || has(parts[i - 2], "loc"));
      const serves = stop.find[0]?.startsWith("shop=")
        ? !both
        : inside && !stop.find.some((f) => OUTSIDE.test(f));
      // "Pizza nach dem Kino", but "ein asiatischer Supermarkt"
      if (eats && !cooks(stop.find)) {
        if (
          !stop.find[0]?.startsWith("shop=") ||
          !(has(parts[i - 1], "cuisine") || has(parts[i - 1], "dish"))
        )
          left.push(word);
      } else if (fare && !cooks(stop.find) && !stop.find.some((f) => STAYS.test(f)) && !serves)
        left.push(rawOf([p]));
      // "Pizza und Eis", "vegan oder ein Café": two wishes, and one place needn't be both
      else if (either || (eats && (both || (join && !isMeal(kind.find))))) left.push(rawOf([p]));
      continue;
    }
    if (trait) {
      // "in Regen" is a town, "im Regen" isn't
      if (p.words[0]?.raw === "Regen" && parts[i - 1]?.words.at(-1)?.text === "in") {
        left.push(rawOf([p]));
        continue;
      }
      // "ohne Fleisch oder Fisch" is one phrase and a second thing nobody wants
      const without =
        p.words.length > 1 && meaningsOf([p.words[0]?.text ?? ""])?.some((m) => m.is === "not");
      if (without && isNeedless(parts, i)) {
        left.push(rawOf([p]));
        continue;
      }
      const link = without ? linkAt(parts, i + 1) : undefined;
      const second = link && parts[link.at];
      if (link && second && !WITH.test(second.words[0]?.text ?? "")) {
        const thing = has(second, "trait")?.id;
        const too =
          isMore(second, lexicon) ||
          (link.by === "or" && speaks(second)) ||
          (link.by === "and" && !!thing && !ADJECTIVES.has(thing));
        if (too) {
          left.push(rawOf([second]));
          i = link.at;
        }
      }
      // "WLAN oder Steckdosen": one of them is enough, a query can't say that
      if (!has(p, "not") && join && either) {
        const other = has(parts[join.at], "trait")?.id;
        if (MEATLESS.has(trait.id) && other && MEATLESS.has(other)) {
          // (what is vegan is vegetarian)
          for (const t of about(trait.id, i).traits) if (MEATLESS.has(t.id)) t.id = "vegetarian";
        } else left.push(rawOf([p]));
        continue;
      }
      // "coffee to go", but "I want to go to a museum", "where to go for dinner"
      if (word === "to go" && i > 0) {
        const front = parts[i - 1] as Piece;
        const said = front.words.at(-1)?.text ?? "";
        const goods =
          GOODS.test(front.words.map((w) => w.text).join(" ")) ||
          isFare(front, lexicon) ||
          /^(something|anything|order|me|some|it|cups?)$/.test(said) ||
          has(front, "kind")?.find.every((f) => FOODISH.has(f));
        if (!goods || /^(to|for|with|there|out)$/.test(next?.words[0]?.text ?? "")) {
          if (goods) left.push(rawOf([p]));
          continue;
        }
      }
      // "Hotel mit kostenlosem Parkplatz": the parking is to be free, not the hotel
      const it = next && !next.words[0]?.comma && (has(next, "trait") || has(next, "kind"));
      if (trait.id === "free" && it && stop.find.length) {
        left.push(rawOf([p]));
        continue;
      }
      // "Hôtel avec parking gratuit": the same with the word behind it
      // (or behind "that is": "Museum mit einem Parkplatz, der kostenlos ist")
      const its = ADMISSION.test(word) ? undefined : thingAt(parts, i);
      const wish = its && ofPlace && stop.traits.find((t) => t.id === its);
      if (wish && its && !ADJECTIVES.has(its)) {
        // ("Restaurant mit Toilette, das barrierefrei ist": the restaurant, by the grammar)
        const house =
          parts[i - 1]?.words[0]?.text === "das" && !/^(wc|klo)$/.test(lastOf(parts, i - 2));
        if (its === "toilets" && trait.id === "wheelchair" && !house) {
          wish.id = "wheelchairToilet";
          continue;
        }
        if (trait.id === "free" || (OF_ITS_OWN.has(trait.id) && /^(parking|toilets)$/.test(its))) {
          left.push(rawOf([p]));
          continue;
        }
      }
      const target = about(trait.id, i);
      // "See mit Frühstück", "Spielplatz mit Kuchen": there is none
      if (EATEN.has(trait.id) && target.find.length && target.find.every((f) => OUTSIDE.test(f))) {
        left.push(rawOf([p]));
        continue;
      }
      // ("Tischtennisplatte im Freien", "Kino im Freien": where it is, not where one sits)
      if (
        trait.id === "outdoorSeating" &&
        IN_THE_OPEN.test(word) &&
        target.find.length &&
        !sits(target.find)
      ) {
        left.push(rawOf([p]));
        continue;
      }
      // (a dog is brought along, not taken away: "meinen Hund mitnehmen")
      const dog = trait.id === "takeaway" && target.traits.some((t) => t.id === "dogs");
      // ("No wifi here, a café with wifi please": nobody wants both)
      const not = target.traits.find((t) => t.id === trait.id && t.not);
      if (not && wantsIt(parts, i)) {
        delete not.not;
        left.push(denied.get(not) ?? word);
      }
      // ("without dogs, I'm allergic to dogs")
      else if (not) left.push(rawOf([p]));
      if (!dog && !target.traits.some((t) => t.id === trait.id)) {
        // "Schwimmbad draußen": the water, not the tables
        const open = trait.id === "outdoorSeating" && target.find.includes("sport=swimming");
        const wish: AskTrait = {
          id: open ? "outdoor" : trait.id,
          ...(optional ? { optional } : {}),
        };
        target.traits.push(wish);
        ease = () => {
          wish.optional = true;
        };
      }
      continue;
    }
    // "Hotel mit WLAN und Parkplatz"
    if (
      kind?.find.join() === "amenity=parking" &&
      !stop.find.includes("amenity=parking") &&
      join &&
      !either &&
      parts.slice(0, i).some((q) => WITH.test(q.words[0]?.text ?? ""))
    ) {
      // ("... und einem Parkplatz in der Nähe": not its own, and it isn't the search that is near)
      if (has(next, "nearMe")) {
        left.push(rawOf([p, next as Piece]));
        i++;
        continue;
      }
      if (!stop.traits.some((t) => t.id === "parking"))
        stop.traits.push({ id: "parking", ...(optional ? { optional } : {}) });
      continue;
    }
    if (kind) {
      // "Bäcker oder Café", "playground near a café or a bakery"
      if (join && either) {
        // ("Freibad oder See": what the lake needn't be)
        if (poolOf(word) || target.traits.some((t) => t.id === "indoor" || t.id === "outdoor"))
          left.push(rawOf([p]));
        // ("Café mit WLAN oder Bar": what the bar needn't have, no query can say)
        else if (has(parts[join.at], "kind")?.find.some((f) => target.find.includes(f))) {
          target.find = [...new Set([...target.find, ...kind.find])];
          // ("playground with a kiosk or a café nearby")
          if (!ofPlace && isItsNearby(next)) i++;
        } else left.push(rawOf([p]));
      }
      // "essen beim Italiener", "ein Ausflug ins Museum": the second one says it better
      else if (VAGUE.has(stop.find.join())) {
        // (but "essen und danach Kino", "dinner and a bar" are about both)
        const eats = stop.find.join() === W.EATING.join();
        if (both || (eats && !kind.find.some((f) => FOODISH.has(f)))) left.push(rawOf([p]));
        else if (eats && join && !isMeal(kind.find)) left.push(rawOf([p]));
        stop.find = kind.find;
      } else if (both && kind.find.join() === W.EATING.join()) left.push(rawOf([p]));
      // ("Bar mit Live-Musik und Cocktails": whether it has any, nothing says)
      // (but "a bar for cocktails")
      else if (
        COCKTAILS.test(word) &&
        !/(^| )(for|fur|pour|voor)( (des|some|a|einen))?$/.test(
          parts
            .slice(Math.max(0, i - 2), i)
            .flatMap((part) => part.words.map((w) => w.text))
            .join(" "),
        )
      )
        left.push(rawOf([p]));
      else if (kind.find.some((f) => stop.find.includes(f))) continue;
      // ("nach dem Kino essen" is about both, "ein Restaurant zum Essen" isn't)
      else if (
        kind.find.join() === W.EATING.join()
          ? !stop.find.every((f) => FOODISH.has(f))
          : !VAGUE.has(kind.find.join())
      )
        left.push(rawOf([p]));
      continue;
    }
    const cuisine = has(p, "cuisine");
    if (isDish(p, lexicon) && !has(p, "cuisine") && stop.dish?.length) {
      const known = stop.dish.map(fold);
      if (known.includes(fold(rawOf([p])))) continue;
      const last = parts[i - 1];
      if (!join && last && isDish(last, lexicon)) {
        // "Spaghetti Carbonara", "Chicken Curry": one dish of two words
        const name = `${rawOf([last])} ${rawOf([p])}`;
        const both = stop.dish.findLast(
          (d) => rawOf([last]).endsWith(d) || d.endsWith(rawOf([last])),
        );
        stop.dish = [
          ...stop.dish.filter((d) => d !== both && !isAlso(last, d)),
          both ? `${both} ${rawOf([p])}` : name,
        ];
        continue;
      }
      // "Schnitzel mit Pommes", "Burger und Pizza": both, and a query asks for any of its dishes
      if (!either && !(join?.by === "comma" && endsInOr(parts, i, lexicon))) {
        left.push(rawOf([p]));
        continue;
      }
    }
    if (cuisine || isDish(p, lexicon)) {
      // "Italiener oder Burger", "Bar und Sushi": another sort of thing than the one before
      const front = join && (parts[join.at] as Piece);
      const alike = front && (cuisine ? has(front, "cuisine") : isDish(front, lexicon));
      if (front && !alike && (either || (both && !has(front, "trait")))) {
        left.push(rawOf([p]));
        continue;
      }
    }
    if ((cuisine || has(p, "dish")) && stop.find.length && !cooks(stop.find)) {
      // "erst Kino, Pizza": nobody looks for an Italian cinema
      left.push(rawOf([p]));
      continue;
    }
    if (cuisine) {
      // "Italiener oder Grieche", "Italiener & Grieche" is either
      const old = stop.cuisine ?? [];
      const [less, more] = [old, cuisine.values].sort((a, b) => a.length - b.length);
      // ("asiatisch thailändisch" is Thai, "italienisch griechisch" nobody knows)
      if (!join && !less?.every((c) => more?.includes(c))) left.push(rawOf([p]));
      else stop.cuisine = [...new Set([...(join ? old : []), ...cuisine.values])];
      continue;
    }
    const dish = has(p, "dish");
    if (dish) {
      const known = (stop.dish ?? []).map(fold);
      const words = [rawOf([p]), ...dish.also];
      stop.dish = [
        ...(stop.dish ?? []),
        ...words.filter((w, j) => ![...known, ...words.slice(0, j).map(fold)].includes(fold(w))),
      ];
      continue;
    }
    const day = has(p, "day");
    if (day || has(p, "part") || has(p, "warm") || has(p, "now") || has(p, "open")) {
      if (!optional) firm = true;
      ease = () => {
        firm = false;
      };
    }
    if (day) {
      // "morgen früh" is tomorrow, "Sonntagmorgen" and "am Morgen" are not
      const joined = !!has(parts[i - 1], "day") && !p.words[0]?.comma;
      if (time.day && day.day === "tomorrow" && joined) time.at ??= "09:00";
      // "Saturday and Sunday": a place is only asked about one
      else if (time.day && time.day !== day.day) left.push(rawOf([p]));
      else time.day = day.day;
      continue;
    }
    const part = has(p, "part");
    // "a late lunch" is no lunch at eleven in the evening, nor is "late afternoon"
    const meal = (q: Piece | undefined) =>
      ["breakfast", "brunch", "lunchMenu"].includes(has(q, "trait")?.id ?? "") ||
      MEAL.test(q?.words.map((w) => w.text).join(" ") ?? "");
    const hour = has(next, "part")?.at;
    if (
      /^(fruh|spat|late|laat|tard)/.test(word) &&
      (meal(next) || meal(parts[i - 1]) || (hour && hour !== part?.at))
    ) {
      left.push(rawOf([p]));
      continue;
    }
    if (part) {
      if (part.today && time.day && time.day !== "today") {
        left.push(rawOf([p]));
        continue;
      }
      // "mittags und abends geöffnet": a query asks for one time
      if (time.at && time.at !== part.at) left.push(rawOf([p]));
      time.at ??= part.at;
      if (part.today) time.day = "today";
      open = true;
      continue;
    }
    if (has(p, "warm")) {
      // "somewhere warm to sit"
      if (
        /^(somewhere|place|ergens|irgendwo|endroit)$/.test(parts[i - 1]?.words.at(-1)?.text ?? "")
      )
        if (word === "warm") {
          left.push(rawOf([p]));
          continue;
        }
      // "warme Kleidung"
      if (has(next, "kind") && !cooks(has(next, "kind")?.find ?? [])) {
        left.push(rawOf([p]));
        continue;
      }
      time.kitchen = true;
      continue;
    }
    if (has(p, "now")) {
      time.day = "today";
      time.at = "now";
      continue;
    }
    if (has(p, "nearest")) {
      // "nächsten Sonntag"
      if (has(next, "day")) continue;
      sort = "distance";
      where.is ??= { kind: "me" };
      continue;
    }
    if (has(p, "cheapest")) {
      sort = "price";
      continue;
    }
    // "in der Stadt", "in town": the one on the map
    const city = parts.slice(i + 1).findIndex((q) => !has(q, "stop"));
    if (
      /^(in|im|dans)$/.test(word) &&
      city >= 0 &&
      city < 2 &&
      /^(stadt|town|city|stad|ville)$/.test(parts[i + 1 + city]?.words[0]?.text ?? "") &&
      // (not "in der Stadt Ulm", "in the city centre")
      (!parts[i + 2 + city] ||
        parts[i + 2 + city]?.words[0]?.comma ||
        (!!parts[i + 2 + city]?.meanings.length && !isTown(parts[i + 2 + city])))
    ) {
      i += 1 + city;
      continue;
    }
    // "une pizza au thon", "un pain au chocolat": what is in it, and no place. ("végan au port" is
    // about a restaurant there)
    const had = parts[i - 1];
    const like = has(had, "trait")?.id;
    const what = like && !MEALS.has(like) ? parts[i - 2] : had;
    if (
      word === "au" &&
      had &&
      what &&
      (isFare(what, lexicon) ||
        has(what, "kind")?.find.join() === "amenity=ice_cream" ||
        /^pains?$/.test(what.words.at(-1)?.text ?? "")) &&
      next &&
      !speaks(next) &&
      !next.words[0]?.capital &&
      !PLACE_WORDS.has(next.words[0]?.text ?? "") &&
      !townAt(parts, i + 1, lexicon)
    ) {
      left.push(rawOf([p, next]));
      i++;
      continue;
    }
    // "Schnitzel im Brötchen": how it is served, and no bakery
    if (/^(im|in|dans|op)$/.test(word) && had && isFare(had, lexicon)) {
      const bread = next && has(next, "stop") ? parts[i + 2] : next;
      if (bread && has(bread, "kind")?.find.join() === "shop=bakery" && !isShop(bread)) {
        left.push(rawOf(parts.slice(i, parts.indexOf(bread) + 1)));
        i = parts.indexOf(bread);
        continue;
      }
    }
    // "in Ulm", "am Münster": a name follows (known words are none, "in the evening")
    // ("à" is one, the English "a" isn't)
    const bare = bareLoc(p);
    if (
      has(p, "loc") &&
      p.words[0]?.raw !== "a" &&
      next &&
      (!speaks(next) || (bare && isTown(next, parts[i + 2])))
    ) {
      // "in der Friedrichsau", but "in Den Haag"
      const rest = parts.slice(i + 1);
      let articles = Math.max(
        0,
        rest.findIndex(
          (q) => !has(q, "stop") || q.words[0]?.capital || /['’]/.test(q.words[0]?.joint ?? ""),
        ),
      );
      // "im Stadtteil Söflingen"
      const town = NOWHERE.test(rest[articles]?.words[0]?.text ?? "")
        ? rest[articles + 1]
        : undefined;
      if (town?.words[0]?.capital && !town.meanings.length) articles++;
      const from = rest.slice(articles);
      const front = [...p.words.slice(1), ...rest.slice(0, articles).flatMap((q) => q.words)];
      const [head, after] = [from[0]?.words[0], from[1]];
      const small = !head?.capital && /^\p{L}/u.test(head?.raw ?? "") && !has(from[0], "kind");
      const nameless =
        [...front, ...(small && head ? [head] : [])].some(isOneOf) ||
        isNowhere(rawOf(from.slice(0, nameLength(from)))) ||
        // ("rond acht" is no place, but Zeven is a town)
        (HOURS.has(head?.text ?? "") && !head?.capital) ||
        // (Norden is a town as well)
        ((word !== "in" || articles > 0) &&
          TOWARDS.test(foldWords(rawOf(from.slice(0, nameLength(from)))).join(" "))) ||
        // (Hof is a town as well)
        (NOWHERE.test(head?.text ?? "") && !(word === "in" && !articles && head?.raw === "Hof")) ||
        from.slice(0, nameLength(from)).some((q) => DAY_OR_HOURS.test(q.words[0]?.text ?? "")) ||
        (from.length > 0 && MANNER.test(head?.text ?? "") && !townAt(from, 0, lexicon)) ||
        // "a romantic place" ("a" may be "à")
        (small && SORT_OF_PLACE.test(after?.words[0]?.text ?? "")) ||
        // "in zentraler Lage"
        (small && from.slice(1, 3).some((q) => NOWHERE.test(q.words[0]?.text ?? ""))) ||
        (small &&
          ADJECTIVE.test(head?.text ?? "") &&
          !PLACE_WORDS.has(after?.words[0]?.text ?? "")) ||
        (small &&
          !townAt(from, 0, lexicon) &&
          !from.slice(0, 3).some((q) => PLACE_WORDS.has(q.words[0]?.text ?? "")) &&
          // "in the shadow", but "in ulm"; "in small restaurants"
          (rest.slice(0, articles).some((q) => DEFINITE.test(q.words[0]?.text ?? "")) ||
            ENDS_DEFINITE.test(word) ||
            (!!has(after, "kind") && !after?.words[0]?.comma)));
      // (a dish's word in a place's name, "Alte Fischerei", has a capital in front of it)
      // and in "in Gouda" it is no cheese
      const dish = lexicon.isDish(head?.text ?? "");
      const inIt = !articles && !nameless && /^(in|near|nahe|dans|vlakbij)$/.test(word);
      if (dish && inIt && !head?.capital && !townAt(from, 0, lexicon)) {
        left.push(rawOf(from.slice(0, 1)));
        i++;
        continue;
      }
      const name = dish && !inIt ? [] : from.slice(0, nameLength(from));
      // (not "in 10 Minuten", but "in 89073 Ulm")
      const known = name.every((n) => n.meanings.length) && !(bare && isTown(name[0], name[1]));
      if (!known && !nameless && /^(['’]?\p{L}|\d{4,5} \p{L})/u.test(rawOf(name))) {
        // "am See | in Konstanz": there are many
        if (name[0]?.words[0]?.raw === "See" && (!name[1] || has(name[1], "loc"))) {
          left.push("See");
          i += articles + 1;
          continue;
        }
        // "Biergarten bei schönem Wetter", but "in Wetter (Ruhr)"
        const isWeather = name.findIndex((q) =>
          /^(wetter|weather|weer|sonnenschein|hitze)$/.test(q.words.at(-1)?.text ?? ""),
        );
        if (isWeather >= 0 && !(word === "in" && name[0]?.words[0]?.raw === "Wetter")) {
          left.push(rawOf(name.slice(0, isWeather + 1)));
          i += articles + isWeather + 1;
          continue;
        }
        // one place only: what else is named wasn't understood
        if (where.is && where.is.kind !== "me") left.push(rawOf(name));
        else where.is = { kind: "place", text: rawOf(name) };
        ease = undefined;
        i += articles + name.length;
        continue;
      }
    }
    if (has(p, "nearMe")) {
      where.is ??= { kind: "me" };
      continue;
    }
    if (has(p, "open")) {
      open = true;
      continue;
    }
    const brand = p.meanings.length ? undefined : brandAt(parts, i, lexicon);
    if (brand && !stop.name) {
      stop.name = brand.name;
      if (!stop.find.length || stop.find.some((f) => brand.find.includes(f)))
        stop.find = brand.find;
      ease = undefined;
      i += brand.size - 1;
      continue;
    }
    // "Zahnarzt Augsburg", "cinema hasselt", "bioscoop den haag": people leave out the "in"
    const article = has(p, "stop") && next && !next.meanings.length;
    // ("a romantic place for dinner")
    const place = parts[i + (article ? 2 : 1)]?.words[0]?.text ?? "";
    const isSort = SORT_OF_PLACE.test(place);
    const town =
      !isSort && (!where.is || where.is.kind === "me")
        ? townAt(parts, i, lexicon, article ? 2 : 1)
        : 0;
    if (town && (article || (!p.meanings.length && !lexicon.isDish(word)))) {
      where.is = { kind: "place", text: rawOf(parts.slice(i, i + town)) };
      ease = undefined;
      i += town - 1;
      continue;
    }
    // "hat sonntags zu", "Hat Rewe heute zu?": closed, and that no query can ask for
    const shut =
      word === "zu" &&
      (!next ||
        next.words[0]?.comma ||
        /^(hat|haben|hab|ist|sind|macht)$/.test(next.words[0]?.text ?? ""));
    // "Restaurant mit schwäbischer Küche"
    const of = has(parts[i - 1], "cuisine") || EATEN.has(has(parts[i - 1], "trait")?.id as TraitId);
    if (of && /^(k[üu]che|cuisine|keuken|spezialitaten)$/.test(word)) continue;
    if (
      shut ||
      isForThem(parts, i, [
        ...(stop.find.length ? stop.find : before),
        ...stop.nearby.flatMap((n) => n.find),
      ])
    ) {
      left.push(rawOf([p]));
      continue;
    }
    // ("und ein Café daneben", "and a café next to it": near which place, no query can say here)
    if (
      has(p, "beside") &&
      // ("playground with a café next to it")
      !stop.nearby.length &&
      (/^(daneben|nebenan|ernaast)$/.test(word) ||
        (!WITH.test(word) && /^(it|them|this|that)$/.test(parts[i + 1]?.words[0]?.text ?? "")))
    )
      left.push(rawOf([p]));
    if (has(p, "stop") || has(p, "loc") || has(p, "beside") || has(p, "then")) continue;
    if (!p.meanings.length && lexicon.isDish(word)) {
      // ("Park mit Enten": nobody eats those there)
      if (stop.find.length && !cooks(stop.find)) {
        left.push(rawOf([p]));
        continue;
      }
      stop.dish = [...(stop.dish ?? []), rawOf([p])];
      continue;
    }
    if (i === 0 && GO_ON.has(word)) continue;
    left.push(rawOf([p]));
  }
  if (!stop.dish && !stop.cuisine && !stop.traits.some((t) => EATEN.has(t.id))) left.push(...dry);
  // "dinner tomorrow", "Mittagessen am Bahnhof": open in the morning won't do
  const meal = parts.findIndex((q, i) => isDinner(parts, i) || isLunch(q));
  const early = [parts[meal - 1]?.words.at(-1), parts[meal + 1]?.words[0]].some((w) =>
    /^(fruh\w*|spat\w*|early|late|vroeg\w*|laat|late|tot|tard|tardif)$/.test(w?.text ?? ""),
  );
  // ("lunch or dinner": a query asks for one time)
  const second =
    meal >= 0 &&
    parts.findLast((q, i) => (isLunch(parts[meal] as Piece) ? isDinner(parts, i) : isLunch(q)));
  if (second && !left.includes(rawOf([second]))) left.push(rawOf([second]));
  if (!time.at && meal >= 0 && !early) {
    time.at = isLunch(parts[meal] as Piece) ? "12:30" : "19:00";
    firm = true;
  }
  // "lunch op zaterdagmiddag": the Dutch "middag" is noon, if one eats
  const middag = parts.some((q) => /^(s )?middags?$/.test(q.words.map((w) => w.text).join(" ")));
  const lunch = parts.some((q) => /^lunch/.test(q.words[0]?.text ?? ""));
  if (time.at === "15:00" && middag && lunch) time.at = "12:30";
  // "Italian on Friday night": the English night begins with the evening, only bars wait for it
  const night = parts.findIndex((q) => /^(night|nights)$/.test(q.words[0]?.text ?? ""));
  // ("pizza" after a pub is about places to eat)
  // ("Schwimmbad", "welche sind draußen?": the water. "draußen essen": the tables)
  const out = stop.traits.findIndex((t) => t.id === "outdoorSeating");
  const wet = (stop.find.length ? stop.find : before).includes("sport=swimming");
  const inTheAir = parts.some(
    (q) => has(q, "trait") && IN_THE_OPEN.test(q.words.map((w) => w.text).join(" ")),
  );
  const fed =
    stop.cuisine ||
    stop.dish ||
    time.kitchen ||
    stop.traits.some((t) => t.id !== "outdoorSeating" && FOOD_TRAITS.has(t.id)) ||
    parts.some((q) => q.words.some((w) => AT_TABLES.test(w.text)));
  if (out >= 0 && wet && inTheAir && !fed)
    stop.traits[out] = { ...(stop.traits[out] as AskTrait), id: "outdoor" };
  const aboutFood =
    stop.cuisine || stop.dish || time.kitchen || stop.traits.some((t) => FOOD_TRAITS.has(t.id));
  const base = stop.find.length ? stop.find : aboutFood ? W.EATING : before;
  const late = base.length > 0 && base.every((f) => /=(bar|pub|nightclub)$/.test(f));
  const isLate = parts.some((q) => q.words.some((w) => /^(late|later)$/.test(w.text)));
  if (night >= 0 && time.at === "23:00" && !late && !isLate)
    if (has(parts[night - 1], "day")) time.at = "19:00";
  // "Museum open late", "supermarket open late": not at eleven, but when, nobody says
  const lateAt = parts.filter((q) => has(q, "part")?.at === "23:00");
  const atNight = parts.some((q) => q.words.some((w) => /night|nacht|nuit/.test(w.text)));
  const goesOut = (f: string) =>
    FOODISH.has(f) ||
    /=(nightclub|cinema|theatre|casino|hookah_lounge|karaoke_box|ice_cream|music_venue)$/.test(f);
  if (
    time.at === "23:00" &&
    lateAt.length &&
    !atNight &&
    !time.until &&
    base.length &&
    !base.some(goesOut)
  ) {
    left.push(...lateAt.map((q) => rawOf([q])));
    delete time.at;
  }
  // "a hotel for tonight": whether it has a room nobody knows, and that is no opening hour
  const opens = parts.some((q) => has(q, "open") || has(q, "now"));
  if (base.length && base.every((f) => STAYS.test(f)) && !opens && (time.day || time.at)) {
    open = false;
    // ("Hotel und morgens Frühstück": when else)
    const early = stop.traits.some((t) => t.id === "breakfast");
    // ("for one night" says nothing)
    const one = (q: Piece | undefined) =>
      /^(an?|one|eine?|een|une)$/.test(q?.words.at(-1)?.text ?? "");
    const whens = parts.filter((q, i) => {
      const at = has(q, "part")?.at;
      return has(q, "day") || (at && !(early && at === "09:00") && !one(parts[i - 1]));
    });
    left.push(...whens.map((q) => rawOf([q])));
    delete time.day;
    delete time.at;
  }
  // "Sonntag" alone says when, "offen" alone says now
  if (time.day || time.at || time.kitchen || open)
    stop.time = {
      day: time.day ?? "today",
      ...(time.at ? { at: time.at } : !time.day ? { at: "now" } : {}),
      ...(time.kitchen ? { kitchen: true } : {}),
      ...(firm ? {} : { optional: true }),
    };
  if (!stop.find.length && aboutFood) stop.find = W.EATING;
  // "rollstuhlgerechte Toilette" and nothing else: the toilet is what is looked for
  const toilet = stop.traits.findIndex((t) => t.id === "wheelchairToilet");
  // (but "mit barrierefreier Toilette?" after a restaurant is about the restaurant's)
  const said = parts.findIndex((q) => has(q, "trait")?.id === "wheelchairToilet");
  const itsOwn =
    before.length > 0 &&
    (said < 0 ||
      goesWith(parts, said) ||
      // ("with kids, where is an accessible toilet?")
      parts.slice(0, said).findLastIndex((q) => WITH.test(q.words[0]?.text ?? "")) >
        parts.slice(0, said).findLastIndex((q) => {
          const [first] = q.words;
          return (
            !has(q, "trait") &&
            !/^(und|and|en|et)$/.test(first?.text ?? "") &&
            !ARTICLE.test(first?.text ?? "") &&
            !WITH.test(first?.text ?? "")
          );
        }));
  if (!stop.find.length && toilet >= 0 && !itsOwn) {
    stop.find = ["amenity=toilets"];
    stop.traits[toilet] = { id: "wheelchair" };
  }
  return { stop, sort, than };
}

/** "ideally vegan, with a terrace": it is about what stands before the comma. */
function idealEnd(parts: Piece[], from: number): number {
  for (let i = from + 1; i < parts.length; i++) {
    const word = parts[i]?.words[0];
    const said = (q: Piece) => speaks(q) || !q.meanings.length;
    if (word?.comma && (word.took || parts.slice(from + 1, i).some(said))) return i;
  }
  return parts.length;
}

/** What it must not be, and that neither. */
function notToo(old: AskNot = {}, more: AskNot = {}): AskNot {
  const out: AskNot = {};
  for (const key of ["find", "cuisine", "names"] as const) {
    const all = [...new Set([...(old[key] ?? []), ...(more[key] ?? [])])];
    if (all.length) out[key] = all;
  }
  return out;
}

/** "kein Grieche", and then "und Griechen?": what was said last holds. */
function takenBack(not: AskNot | undefined, more: AskStop): AskNot | undefined {
  const { find = [], cuisine = [], names = [] } = not ?? {};
  const out = notToo({
    find: find.filter((f) => !more.find.includes(f)),
    cuisine: cuisine.filter((c) => !more.cuisine?.includes(c)),
    names: names.filter((n) => n !== more.name),
  });
  return Object.keys(out).length ? out : undefined;
}

/** How many pieces are a town's name, with a part of it behind: "Wien Leopoldstadt". */
function townAt(parts: Piece[], at: number, lexicon: Lexicon, least = 1): number {
  for (let size = Math.min(4, parts.length - at); size >= least; size--) {
    const some = parts.slice(at, at + size);
    const words = some.flatMap((q) => q.words.map((t) => t.text)).join(" ");
    if (!lexicon.isTown?.(words)) continue;
    // (a short word without a capital is more likely a mistyped one)
    if (!some[0]?.words[0]?.capital && words.length < 5) continue;
    const next = parts[at + size];
    return next && !next.meanings.length && next.words[0]?.capital
      ? size + townAt(parts, at + size, lexicon)
      : size;
  }
  return 0;
}

function brandAt(parts: Piece[], at: number, lexicon: Lexicon) {
  for (let size = Math.min(3, parts.length - at); size > 0; size--) {
    const some = parts.slice(at, at + size);
    const brand = lexicon.brand?.(some.flatMap((q) => q.words.map((t) => t.text)).join(" "));
    if (!brand) continue;
    // "real food" and "action" are words too: without a capital only if nothing else is looked for,
    // and at the start, where every word has one, only if there is no other kind of place
    const other = parts.some((q) => {
      const kind = has(q, "kind");
      return kind && !kind.find.some((f) => brand.find.includes(f));
    });
    const capital = some[0]?.words[0]?.capital && (at > 0 || !other);
    if (size === 1 && !capital && parts.length > 1 && GO_ON.has(some[0]?.words[0]?.text ?? ""))
      continue;
    const more = parts.some((q) => has(q, "kind") || has(q, "trait"));
    if (size === 1 && !capital && more) continue;
    return { ...brand, size };
  }
  return undefined;
}

const VAGUE = new Set([W.EATING.join(), W.TRIP[0]]);

const ALWAYS =
  /(?<!\p{L})(rund um die uhr|a?round the clock|jour et nuit|nuit et jour|dag en nacht|tag und nacht|day and night|(?<!(om|tot|vanaf|tegen) )24 ?(uur|h)(?! ?[/.]| ?\d)( per dag| op een dag)?|24 ?h ?(\/|sur) ?24)(?!\p{L})/iu;

/** "Kino", "und im Freien?", "Museum", "draußen": where it is, not where one sits. */
function inTheOpen(question: string, previous: AskQuery): RulesResult | undefined {
  const stop = previous.stops.at(-1);
  if (!stop || !ALL_IN_THE_OPEN.test(fold(question).trim())) return undefined;
  if (stop.find.includes("sport=swimming")) {
    // ("Hallenbad", "lieber draußen?")
    const traits = [
      ...stop.traits.filter((t) => t.id !== "outdoor" && t.id !== "indoor"),
      { id: "outdoor" as const },
    ];
    return {
      query: { ...previous, stops: [...previous.stops.slice(0, -1), { ...stop, traits }] },
      left: [],
    };
  }
  if (sits(stop.find)) return undefined;
  const left = [question.replace(/[\s?!.]+$/u, "")];
  const notUnderstood = [...new Set([...previous.notUnderstood, ...left])];
  return { query: { ...previous, notUnderstood }, left };
}

/** What nobody misses: "gibt es keine Musik?", "is there no entry fee?" */
const NOT_MISSED =
  "(?!\\s*(?!(?:kids|children)\\P{L}{0,2}s?\\s+(?:menu|meal|corner|area|play))(?:(?:musik|music|muziek|musique)(?! live)|eintritt|geb[üu]hr|kosten|wartezeit|rauche[nr]|hunde|kinder|kette|l[äa]rm|krach|trubel|stufen?|treppen?|noise|stairs|steps|entry|entrance|fee|cover|charge|smok(?:ing|e)|queue|wait|dogs|kids|children|chain|entree|roken|ketens?|honden|frais|attente|chiens|enfants|cha[îi]ne)(?:$|\\P{L}|en|s))";
/** Up to there no comma, and not much. */
const [FRONT, GAP] = ["^(?<front>[^,;.:?!]{0,40}?", "(?<gap>[^,;.:?!]{0,60}?)"];
/** "Gibt es hier kein veganes Restaurant?" asks for one: how it asks, what says no, and what to read. */
const MISSED: Array<[RegExp, (no: string) => string]> = [
  [
    new RegExp(
      `${FRONT}(?<!\\p{L})(?:gibt['’]?s|(?:es )?gibt(?: es)?|haben (?:die|sie|wir)|habt ihr|hat (?:er|sie|es|der|das))(?!\\p{L})${GAP}\\s)(?<no>kein(?:e[nrs]?|s)?|nichts)(?!\\p{L})${NOT_MISSED}`,
      "iu",
    ),
    (no) => (/^n/i.test(no) ? "etwas" : no.slice(1)),
  ],
  [
    new RegExp(
      `${FRONT}(?<!\\p{L})(?:(?:is|are) there|there(?: is| are|['’]s))(?!\\p{L})${GAP}\\s)(?<no>no|not an?|not any|nothing)(?!\\p{L})${NOT_MISSED}`,
      "iu",
    ),
    (no) => (/^noth/i.test(no) ? "something" : "any"),
  ],
  [
    new RegExp(
      `${FRONT}(?<!\\p{L}))(?<gap>)(?<no>(?:is|are)n['’]?t there|there (?:(?:is|are)n['’]?t|(?:is|are) not))(?!\\p{L})(?!\\s+(?:any|an?)\\s*${NOT_MISSED.replace("?!", "?=")})`,
      "iu",
    ),
    () => "is there",
  ],
  [
    new RegExp(
      `${FRONT}(?<!\\p{L})(?:(?:is|zijn) er|er (?:is|zijn))(?!\\p{L})${GAP}\\s)(?<no>geen|niet een|niets|niks)(?!\\p{L})${NOT_MISSED}`,
      "iu",
    ),
    (no) => (/s$/i.test(no) ? "iets" : "een"),
  ],
  [
    new RegExp(
      `${FRONT}(?<!\\p{L})(?:il\\s+)?(?:n['’]\\s?)?y(?:\\s+|['’])a(?:-t-il)?(?!\\p{L})${GAP}\\s)(?<no>(?:pas|aucune?|rien)(?!\\p{L})\\s*(?:de(?=\\s)|d['’]|une?(?=\\s)|des(?=\\s))?)${NOT_MISSED}`,
      "iu",
    ),
    () => "un ",
  ],
];
/** What is meant by "they" and "there": "haben die", "hat das Café", "do they", "is daar". */
const THEY = {
  de: "(?:(?:das|der|die|dieses?|dieser)(?:\\s+\\p{L}+)?|sie|er|es|wir|ihr|da|dort|hier)",
  nl: "(?:(?:het|de|dit|deze)\\s+\\p{L}+|ze|zij|hij|het|we|wij|jullie|er|daar|hier)",
  en: "(?:they|it|we|you|here|(?:the|this|that)\\s+\\p{L}+)",
};
const VERB_LEADS = "^(?<led>)(?<front>\\s*(?:(?:und|aber|and|but|en|maar|et|mais)\\s+)?";
/** "Hebben ze geen terras?", "Do they have no wifi?", "Ist da kein Italiener dabei?": a question
 * that begins with its verb misses what it denies. "Hat kein WLAN" without a question mark may
 * say how it is, and "ist das keine Kette?", "ist es nicht laut?" ask for just that.
 */
const verbFirst = (asked: boolean): typeof MISSED => {
  const one = asked ? "?" : "";
  const no = (which: string) => `(?<no>${which})(?!\\p{L})${NOT_MISSED}`;
  const gap = "(?!\\p{L})(?<gap>[^,;.:?!]{0,40}?)\\s)";
  const kein = "kein(?:e[nrs]?|s)?|nichts";
  const positive = (n: string) =>
    /^nichts/i.test(n)
      ? "etwas"
      : /^k/i.test(n)
        ? n.slice(1)
        : /^noth/i.test(n)
          ? "something"
          : /^ni/i.test(n)
            ? "iets"
            : /^g/i.test(n)
              ? "een"
              : "any";
  const all: Array<[string, (no: string) => string]> = [
    // ("Hat keins eine Terrasse?")
    [
      `${VERB_LEADS}(?:hat|bietet|serviert|macht)\\s+)(?<gap>)(?<no>keine[rs](?=\\s+\\p{L})|keins(?=\\s+\\p{L})|keine(?=\\s+(?:(?:davon|von\\s+(?:denen|ihnen)|der\\s+\\p{L}+)\\s+)?(?:eine?n?|vegan\\p{L}*|vegetarisch\\p{L}*)(?!\\p{L})))`,
      () => "eins",
    ],
    [
      `${VERB_LEADS}(?:hat|haben|habt|bietet|bieten|serviert|servieren|macht|machen|f[üu]hr(?:t|en))(?:\\s+${THEY.de})${one}${gap}${no(kein)}`,
      positive,
    ],
    [`${VERB_LEADS}(?:ist|sind)(?:\\s+(?:da|dort|hier))${one}${gap}${no(kein)}`, positive],
    [
      `${VERB_LEADS}(?:ist|sind)${gap}${no(kein)}(?=[^,;.:?!]*(?<!\\p{L})(?:dabei|inklusive|drin|enthalten)(?!\\p{L}))`,
      positive,
    ],
    [
      `${VERB_LEADS}(?:heeft|hebben|hebt|biedt|bieden|serveert|serveren)(?:\\s+${THEY.nl})${one}${gap}${no("geen|niets|niks")}`,
      positive,
    ],
    [
      `${VERB_LEADS}(?:is|zijn|zit|zitten)\\s+(?:er|daar|hier)${gap}${no("geen|niets|niks")}`,
      positive,
    ],
    [
      `${VERB_LEADS}(?:do|does|did)\\s+${THEY.en}\\s+(?:have|serve|offer|do|sell|provide)${gap}${no("no|not an?|not any|nothing")}`,
      positive,
    ],
    [
      `${VERB_LEADS}(?:have|has)\\s+${THEY.en}(?:\\s+got)?${gap}${no("no|not an?|not any|nothing")}`,
      positive,
    ],
    // ("Kann man da nicht draußen sitzen?", "haben die nicht auch WLAN?")
    [
      `${VERB_LEADS}(?:kann|k[öo]nnen|k[öo]nnten?|darf|d[üu]rfen)\\s+(?:man|wir|ich)${gap}${no("nicht")}`,
      () => "",
    ],
    [
      `${VERB_LEADS}(?:hat|haben|bietet|bieten)\\s+${THEY.de}${gap}${no("nicht")}(?!\\s+(?:so|zu)(?!\\p{L}))`,
      () => "",
    ],
    [
      `${VERB_LEADS}(?:kun|kunt|kan|kunnen|mag|mogen)\\s+(?:je|jij|u|we|wij|ik|men)${gap}${no("niet")}`,
      () => "",
    ],
    [
      `${VERB_LEADS}(?:heeft|hebben)\\s+${THEY.nl}${gap}${no("niet")}(?!\\s+(?:zo|te)(?!\\p{L}))`,
      () => "",
    ],
    [
      `${VERB_LEADS}(?:(?:can|could|may)\\s+(?:you|we|i|one|they)|(?:do|does)\\s+${THEY.en})(?!\\p{L})(?<gap>)\\s)${no("not")}`,
      () => "",
    ],
    [
      `${VERB_LEADS}(?<gap>))(?<no>(?:don|doesn)['’]?t)(?=\\s+${THEY.en}\\s+(?:have|serve|offer|do|sell|provide)(?!\\p{L}))`,
      () => "do",
    ],
  ];
  // (in French only the question mark tells)
  if (asked)
    all.push(
      [
        `${VERB_LEADS}(?:(?:est-ce\\s+qu['’]\\s?)?(?:ils?|elles?|on)\\s+(?:n['’]\\s?)?(?:a|ont)|(?:n['’]\\s?)?(?:ont-(?:ils|elles)|a-t-(?:il|elle|on)))(?!\\p{L})(?<gap>)\\s+)${no("pas\\s+(?:de(?=\\s)|d['’]|une?(?=\\s)|des(?=\\s)|le(?=\\s)|la(?=\\s))")}`.replace(
          `${"(?!\\p{L})"}${NOT_MISSED}`,
          NOT_MISSED,
        ),
        () => "un ",
      ],
      [
        `${VERB_LEADS}(?:(?:est-ce\\s+qu['’]\\s?)?on\\s+(?:ne\\s+)?peut|(?:ne\\s+)?peut-on)(?!\\p{L})(?<gap>)\\s+)${no("pas")}`,
        () => "",
      ],
    );
  return all.map(([re, to]) => [new RegExp(re, "iu"), to]);
};
/** Without a question mark "there is no live music" may be what somebody wants. */
const LIVE_MUSIC = "(?!\\s*(?:(?:any|an?)\\s+)?(?:live[- ]?mu[sz]i|musique live))";
const MISSED_ASKED = [...MISSED, ...verbFirst(true)];
const MISSED_SAID = [...MISSED, ...verbFirst(false)].map(
  ([wording, positive]): (typeof MISSED)[number] => [
    new RegExp(wording.source + LIVE_MUSIC, "iu"),
    positive,
  ],
);
/** "Hat das Café …": it was found before. */
const THE_ONE = /^\s*(?:das|der|die|dieses?|dieser|the|this|that|het|de|dit|deze)\s+\p{L}+/iu;
const NO_LIVE = /^\s*(?:il\s+)?n['’]\s?y\s+a\s+(pas de musique live)/iu;
/** "Kein veganes Restaurant in der Nähe?" as a first question: nothing is there to take it from. */
const NOTHING_YET = new RegExp(
  `^\\s*(?<no>kein(?:e[nrs]?|s)?|no|geen|pas (?:de(?=\\s)|d['’]))(?!\\p{L})${NOT_MISSED}(?=[^,;:]*\\p{L}[^,;:]*$)`,
  "iu",
);
/** The next one that is missed, in the same breath. */
const NOR = new RegExp(
  `(?<=^[^,;.]*)((?<!\\p{L})(?:und|oder|and|or|en|of)\\s+)(kein(?:e[nrs]?)?|no|geen)(?!\\p{L})${NOT_MISSED}`,
  "giu",
);
const PLACED =
  /^(in|im|ins|am|an|auf|bei|beim|nahe|um|near|at|by|on|around|a|au|aux|pres|de|du|dans|bij|op|rond|aan|to|zum)$/;
const isWished = (p: Piece) =>
  ["kind", "cuisine", "dish", "trait"].some((is) => has(p, is as Meaning["is"]));
/** Only when and where: "heute Abend", "in ganz Ulm", "rund um den Bahnhof". Not "Restaurants, die". */
function onlyWhenAndWhere(text: string): boolean {
  const all = pieces(tokensOf(text));
  return all.every((p, i) => {
    const word = p.words.at(-1)?.text ?? "";
    // ("in der Altstadt")
    if (/^(der|das|une?)$/.test(word) && PLACED.test(all[i - 1]?.words[0]?.text ?? "")) return true;
    // ("Lokale, die keine Kette sind", "a place with no music", "wo gibt es kein …")
    if (
      /^(ein(e[mnrs]?)?|was|etwas|some|something|any|anything|anywhere|place|places|iets|une?|quelque|chose|die|der|das|welche[rs]?|that|which|who|qui|wo|where|waar|ou|quels?|quelles?|mit|with|met|avec|ohne|aber|but|maar|mais)$/.test(
        word,
      )
    )
      return p.words.length > 1;
    return (
      !isWished(p) ||
      all.slice(Math.max(0, i - 2), i).some((q) => PLACED.test(q.words[0]?.text ?? ""))
    );
  });
}
/** "diner rond half acht", "vers 8 heures pour souper": the evening meal, no American place or soup. */
const DINER = /(?<!\p{L})(diner|dineren|souper)(?!\p{L})/iu;
const DUTCH_OR_FRENCH_TIME =
  /(?<!\p{L})(?:om|rond|na|vanaf|tegen|tot|uur|vanavond|vers|à|après|dès|avant|ce soir|heures?|\d{1,2} ?h(?:\d\d)?)(?!\p{L})/iu;
/** "Im Hotel gibt es kein Frühstück, wo …": what is asked for comes behind it. (But not behind "a
 * restaurant that is not a chain, where …") */
const BACKGROUND = new RegExp(
  `^\\s*(?!\\S+\\s[^,;.!?]*(?<!\\p{L})(?:that|which|who|qui|dat|die)(?!\\p{L}))(?:${[
    "(?:hier |here |ici )?(?:es )?gibt(?: es)?|there (?:is|are)|there['’]s|er (?:is|zijn)|(?:il )?n['’]y a",
    "(?:im|in|am|bei|beim|at|dans|à|au|unser|mein|das|der|die|our|my|the|notre|mon|le|la|l['’]|ons|mijn|het|de)(?!\\p{L})[^,;.!?]*?(?<!\\p{L})(?:gibt|hat|haben|is|are|has|have|does|heeft|hebben|a)",
    "(?:our|my|the)(?!\\p{L})[^,;.!?]*?(?=\\s(?:does|do|has|have|is|are)n['’]t)",
    "(?:it|es|das|c|ce|het|dat|this|that)(?:['’]s|['’]est| is| ist| n['’]est)",
  ].join(
    "|",
  )})(?!\\p{L})[^,;.!?]*(?<!\\p{L})(?:kein(?:e[nrms]?|s)?|nicht|no|not|geen|niet|pas|(?:does|do|has|have|is|are)n['’]t)(?!\\p{L})[^,;.!?]*[,;.!]\\s*(?=(?:(?:und|and|en|et|also|so|dus|donc|alors)\\s+)?(?:wo|where|waar|où)(?!\\p{L}))`,
  "iu",
);
/** "Den Kinderwagen mitnehmen", "mijn rolstoel kan meenemen": brought along, and no takeaway. */
const BROUGHT =
  /(?<!\p{L}|(?:für|for|voor|pour)\s+(?:[\p{L}\d]+\s+)?)(?<thing>(?:(?:mein|unser|sein|ihr|ein)(?:e[mnrs]?)?\s+|(?:den|das|die|mijn|onze|ons|een|de|het)\s+)?(?:(?<chair>rollst[uü]hle?|rolstoel(?:en)?)|kinderwagen|buggy|rollator|babys?|kind(?:er|eren)?|fahrr[aä]d(?:er)?|(?:e-?)?bikes?|fiets(?:en)?|katzen?|kat|haustiere?|huisdier(?:en)?|gep[aä]ck|koffer|bagage))(?:(?:\s+(?:kann|darf|können|dürfen|kan|mag|kunnen|mogen|mit|auch|ook))*\s+)(?<take>mitnehmen|meenemen)(?!\p{L})/iu;
/** "We have no wifi", "Das Restaurant ist nicht vegan": how things are, and not a wish. */
const STATES =
  /(?<!\p{L})(?:gibt|hat|habe|haben|ist|sind|bin|bietet|bieten|serviert|erlaubt|is|are|am|has|have|had|offers?|serves?|allows?|heeft|hebben|heb|zijn|n['’](?:a|ai|ont|avons|est|y)|(?:on|il|elle|y) a|j['’]ai|avons|ont|est|sont)(?!\p{L})|\p{L}['’](?:s|re|ve)(?!\p{L})/iu;
const DENIES =
  /(?<!\p{L})(?:kein(?:e[nrms]?|s)?|nicht|no|not|never|geen|niet|pas|\p{L}+n['’]t|cannot)(?!\p{L})/iu;
/** "a place that has no music", "ein Lokal, das keine Kette ist" */
const THAT_HAS =
  /\S\s+(?:that|which|who|qui|dat|die)(?!\p{L})|,\s*(?:der|die|das|welche[rs]?)(?!\p{L})/iu;
/** "We have a dog and no car, …": the dog is part of the wish. */
const COMES_ALONG =
  /(?<!\p{L})(?:mit|with|met|avec|have|haben|habe|hebben|heb|ai|avons|bring|sitzt|sitze|use|am|bin)\s+(?:(?:im|in|an?|einen?|einem|een|une?|my|our|meine[mn]?|unsere[mn]?|mijn|onze|mon|notre|the)\s+)*(?:hunde?|dogs?|honde?n?|chiens?|rollstuhl|wheelchair|rolstoel|fauteuil)(?!\p{L})/iu;
/** Where the question begins: "where can …" and "wo gibt es …", but not "where dogs are welcome". */
const ASKED = new RegExp(
  `(?<!\\p{L})(?:${[
    "(?:wo|where|waar|où)(?:['’]s|(?:\\s+(?:sonst|denn|dann|hier|else|here|then|anders|nog|(?:in|à|near|bei|around)\\s+\\S+))?\\s+(?:ist|sind|gibt|kann|können|könnten?|darf|dürfen|finden?|bekomm\\p{L}*|krieg\\p{L}*|gehen?|essen?|frühstücken|is|are|can|could|do|does|should|would|may|might|to|kan|kun|kunnen|mag|mogen|vind|vinden|krijg\\p{L}*|eten|est|sont|peut|peut-on|puis-je|pouvons|trouver|manger|boire|aller|prendre|déjeuner|dîner|dormir|acheter|y\\s+a)(?!\\p{L}))",
    "(?:is|are)\\s+there(?!\\p{L})|gibt(?:\\s+es|['’]?s)(?!\\p{L})|(?:is|zijn)\\s+er(?!\\p{L})|(?:est-ce\\s+qu['’]\\s?il\\s+)?y\\s+a-t-il(?!\\p{L})",
    "(?<=[,;.!]\\s*)(?:which|what|welche[rs]?|welke?|quel(?:le)?s?)\\s+\\p{L}+\\s+(?:has|have|is|are|offers?|hat|haben|ist|sind|bietet|bieten|heeft|hebben|zijn|a|ont|est|sont)(?!\\p{L})",
    "(?:(?:wir|ich)\\s+)?(?:suchen?|brauchen?)(?!\\p{L})|(?:(?:we|i)(?:\\s+are|\\s+am|['’]re|['’]m)?\\s+)?(?:looking\\s+for|need)(?!\\p{L})|(?:we|ik)\\s+zoeken?(?!\\p{L})|(?:on|je|nous)\\s+cherch\\p{L}+",
  ].join("|")})`,
  "giu",
);
/** "We are vegan": that is a wish. */
const WE_ARE =
  /(?:(?<!\p{L})(?:am|are|bin|sind|ben|zijn|suis|sommes)|['’](?:m|re))\s+(?:vegan|vegetari|v[ée]g[ée]t)/iu;
/** Where the question begins behind "We have no wifi, …": that wants no café without. */
function askedAt(text: string): number | undefined {
  for (const m of text.matchAll(ASKED)) {
    const clause = text.slice(0, m.index);
    // ("Where is a cafe, not too loud, I need wifi": it began before. But "Hier gibt es kein …")
    if (!DENIES.test(clause)) {
      if (/(?:^|[,;.!?]|(?<!\p{L})(?:und|and|en|et|hallo|hello|hi))\s*$/iu.test(clause))
        return undefined;
    } else if (STATES.test(clause))
      return [THAT_HAS, COMES_ALONG, WE_ARE].some((re) => re.test(clause)) ? undefined : m.index;
  }
  return undefined;
}
/** "Hier gibt es", "bei uns zu Hause ist", "bij ons in het dorp hebben we", "at home there is" */
const AT_OURS = `(?:${[
  "(?:(?:hier\\s+)?bei (?:uns|mir)(?:\\s+(?:hier|zu ?hause|daheim|vor ort|(?:im|am|in der|auf dem|in unsere\\p{L}+)\\s+\\p{L}+))?|hier|zu ?hause|daheim|im\\s+\\p{L}+|in unsere\\p{L}+\\s+\\p{L}+)\\s+(?:gibt(?: es|['’]?s)|ist|sind|haben wir|habe? ich)",
  "(?:(?:hier\\s+)?bij (?:ons|mij)(?:\\s+(?:hier|thuis|(?:in|op) (?:het|de|ons|onze)\\s+\\p{L}+))?|hier|thuis|in (?:ons|onze)\\s+\\p{L}+)\\s+(?:(?:is|zijn)(?: er)?|hebben (?:we|wij)|heb ik)",
  "(?:here|at home|(?:at|in) (?:our|my)\\s+\\p{L}+|where (?:we are|i am)),?\\s+(?:is|there (?:is|are)|there['’]s|(?:we|i) have|(?:we|i)['’]ve got)",
  "(?:ici|chez (?:nous|moi)|[àa] (?:la maison|l['’]h[ôo]tel)|dans (?:notre|mon)\\s+\\p{L}+),?\\s+(?:il )?(?:n['’])?(?:y a|on (?:n['’])?a|nous (?:n['’])?avons|je n['’]ai|on n['’]a)",
].join("|")})`;
/** "Im Hotel gibt es kein Frühstück.": one is there already, and looks for a breakfast. */
const WHERE_I_AM =
  /^\s*(?<where>(?:(?:hier\s+)?bei uns\s+)?(?:im|in unsere[rm]|in (?:het|ons|onze|de|the)|at the|bij ons in het|[àa] (?:la|l['’])|dans (?:notre|l['’]|le|la)|au)\s*(?:hotel|h[ôo]tel|hostel|pension|ferienwohnung|unterkunft|apart?e?ment|appartement|b[üu]ro|office|kantoor|bureau|caf[ée]|restaurant|campingplatz|camping)),?\s+(?=(?:gibt|is|there|il|on|haben|hebben|we)(?!\p{L}))(?=[^,;:.?!]*(?<!\p{L})(?:kein(?:e[nrs]?)?|no|geen|pas)(?:\s+[\p{L}-]+){1,3}\s*[.!]?\s*$)/iu;
/** "Bei uns gibt es kein WLAN. Restaurant in Ulm": no question word says where it begins. */
const STATED_FIRST = new RegExp(
  `^\\s*${AT_OURS}\\s+(?:(?:hier|leider|helaas|unfortunately|here)\\s+)*(?:kein(?:e[nrms]?)?|no|geen|pas)(?!\\p{L})[^,;.!?]*[,;.!?]\\s*(?=\\p{L})`,
  "iu",
);
/** "Hier gibt es kein Café, in dem Hunde erlaubt sind?" goes on, and misses one. */
const GOES_ON =
  /^(?:(?:in|bei|an|auf|mit)\s+)?(?:der|die|das|dem|denen|welche[rs]?|wo|waar|dat|die|which|that|where|o[uù]|qui)\s[^,;.!?]*(?<!\p{L})(?:ist|sind|hat|haben|gibt|kann|darf|können|dürfen|bietet|anbietet|serviert|verkauft|macht|liegt|is|zijn|heeft|hebben|kan|mag|mogen)(?:,?\s*(?:oder|nicht wahr|right|toch|of))?\s*\?\s*$/iu;
/** "Wo gibt es ein Café? Wir haben kein WLAN": the same behind the question. */
const STATED_LAST = new RegExp(
  `(?:[,;.!?]\\s*|\\s+(?=(?:da\\s+(?:wir|ich|es|hier|unser\\p{L}*|mein\\p{L}*)|denn|weil|because|since|car|want|omdat|parce que?)(?!\\p{L})))(?<clause>(?:(?:denn|weil|da|because|since|car|want|omdat)\\s+|parce qu(?:e\\s+|['’]\\s?))?(?:(?:wir|ich|we|i|on|nous|je|ik|they|die|(?:dies|this|dit|cet?|unser|mein|our|my|notre|mon|ons|mijn|the|das|het|l['’])\\p{L}*\\s*\\p{L}+)\\s+(?:haben|habe|hat|have|has|hebben|heb|heeft|a|n['’](?:a|ai|avons))|(?:we|i)['’]ve got|${AT_OURS}|(?:es gibt|there (?:is|are)|there['’]s|il n['’]y a|er (?:is|zijn))(?=[^,;.!?]*(?<!\\p{L})(?:hier|here|ici|hotel|hôtel|where\\s+(?:we|i))(?!\\p{L})))\\s+(?:(?:hier|leider|helaas|unfortunately|malheureusement|got|here)\\s+)*(?:kein(?:e[nrms]?)?|no|geen|pas)(?!\\p{L})[^,;.!?]*|(?:da|weil|omdat)\\s+[^,;.!?]*?(?<!\\p{L})(?:kein(?:e[nrms]?)?|geen)\\s[^,;.!?]*(?<!\\p{L})(?:haben|habe|hat|gibt|ist|hebben|heb|heeft|is))(?:[,.!?\\s]*(?:vielen dank|danke\\p{L}*|thanks|thank you|cheers|merci|bedankt|dank je|bitte|please|s['’]il vous pla[iî]t|alsjeblieft|graag)[^,;.!?]*)?[.!?\\s]*$`,
  "iu",
);
/** "Und wo kann man danach was trinken?": "danach" in the middle. */
const LATER_ON =
  /^(?<front>\s*(?:(?:und|and|en|et)\s+)?(?:wo|where|waar|où|was|what|wat|gibt es|is there|kann man|kann ich)(?!\p{L}).*(?<!\p{L}))(?<then>danach|hinterher|anschlie(?:ß|ss)end|afterwards?|after that|daarna|ensuite)(?!\p{L})/iu;
const IN_WHICH =
  /(^|(?<!\p{L}))(?:bei|in) (?:(?:welche[mnr]?|wem)(?: (?:davon|von (?:denen|ihnen)))?(?= (?:ist|sind|gibt|gibts|hat|haben|kann|können|darf|wird)(?!\p{L}))|denen|ihnen)(?!\p{L}) ?/iu;
/** "cafes in which you can work" */
const WHERE_EN = /(?<!\p{L})(?:in|at) which(?= (?:you|i|we|one|people|there|it|dogs)(?!\p{L}))/iu;
const LEAST_SAID =
  /(?<!\p{L})(?:at least|au moins)(?!\p{L})(?!\s*(?:[€£$]|\d+(?:[.,]\d+)?\s*(?:€|£|\$|euros?|pounds?|dollars?|people|persons)))/iu;
/** "At all", "im Notfall", "in principe": they begin like a place ("in Ulm") and are none. */
const IN_A_PINCH = new RegExp(
  `(?<!\\p{L})(?:${[
    "auf (?:jeden|alle) f[aä]lle?|in jedem fall|im (?:ideal|not|zweifels|normal)fall|im (?:besten|schlimmsten) fall|im (?:zweifel|prinzip|grunde|allgemeinen|endeffekt|besonderen)|zur not|bei bedarf|in k[üu]rze|in der regel",
    "at all|at (?:short|the last) notice|at last|at best|at worst|in (?:general|particular|principle|theory|any case|short|fact)|in case(?: of)?|in a pinch|by any chance|on occasion",
    "in (?:ieder|elk) geval|in het algemeen|in principe|in noodgeval(?:len)?|in geval van(?: nood)?|op zijn minst|in theorie|in feite",
    "au pire|au mieux|au cas où|en (?:principe|g[ée]n[ée]ral|particulier|tout cas|th[ée]orie|cas (?:de|d['’])(?: ?besoin)?|fait)|[àa] la rigueur|du moins",
  ].join("|")})(?!\\p{L})`,
  "iu",
);
/** (behind a price it belongs to the price) */
const IN_TOTAL = /(?<!\p{L})(?:in total|in totaal|au total)(?!\p{L})(?<!\d.*)(?!.*\d)/iu;
/** "wir haben den Hund bei uns", "we hebben een hond bij ons": that is where the dog is. */
const WITH_US =
  /(?<!\p{L})(?<!(?:f[üu]r|voor)\s+(?:\p{L}+\s+)?)(?:hund(?:e[ns]?)?|hond(?:en)?|rollst[uü]hl(?:en?|s)?|rolstoel(?:en)?|kind(?:ern?|eren)?)(?<us>\s+(?:bei\s+(?:uns|mir)|bij\s+(?:ons|mij|me)))(?=\s*(?:$|[,.;!?]|(?:haben?|hebben|heb)(?!\p{L})))/iu;
/** "gibt es bei uns was zum Essen?": that is around here, and "bij ons hotel" is another place.
 * "Bei uns gibt es kein WLAN" says how things are: that is looked for before.
 */
const AROUND_US =
  /(?<!\p{L})(?:bei\s+uns|bij\s+ons)(?!\p{L})(?!\s+(?:in\s+der\s+(?:ganz\s+)?n[äa]he|in\s+de\s+buurt|um\s+die\s+ecke|om\s+de\s+hoek)(?!\p{L}))(?!\s+(?:hotel|t?huis|appartement|vakantie|pension|camping|adres|kantoor|werk|hostel|kamer|dorp|station))/iu;
/** "accessible toilet near the town hall": the toilet is looked for, and no town hall with one. */
const TOILET_NEAR = new RegExp(
  `(?<!\\p{L})(?<toilet>${(W.TRAITS.find(([id]) => id === "wheelchairToilet")?.[1] ?? "").replaceAll(" ", "[\\s-]+")})\\s+(?:near|close\\s+to|next\\s+to|by|bei[m]?|neben|nahe|in\\s+der\\s+n[äa]he\\s+(?:vom?n?|des|der)|vlak\\s?bij|bij|naast|pr[èe]s\\s+d(?:e|u|es)|[àa]\\s+c[ôo]t[ée]\\s+d(?:e|u|es))\\s+(?!(?:me|us|here|mir|uns|mij|ons|moi|nous)(?!\\p{L}))\\p{L}`,
  "iu",
);
/** "welches ist am ruhigsten?": no place is called so. */
const MOST =
  /(?<=(?<!\p{L})[Aa]m\s+)(?!(?:n[äa]ch|be|lieb|g[üu]nstig|billig)sten)[a-zäöüß]{3,}sten(?!\p{L})/u;
function statedFirst(text: string): string | undefined {
  const clause = STATED_FIRST.exec(text)?.[0];
  return clause && !GOES_ON.test(text.slice(clause.length)) ? clause : undefined;
}
/** The question as it is read, and how to say what is left of it in the person's words. */
function reworded(asked: string, first: boolean) {
  const back: Array<[string, string]> = [];
  const left: string[] = [];
  let text = asked;
  let turned = "";
  const put = (from: string, to: string, at = text.indexOf(from)) => {
    text = text.slice(0, at) + to + text.slice(at + from.length);
    if (to.trim()) back.push([to.trim(), from.trim()]);
  };
  const phrase = /(?<!\S)as\s+well\s+as(?=\s+\S)/iu.exec(asked)?.[0];
  while (phrase && text.includes(phrase)) put(phrase, "and");
  const beside = WITH_US.exec(text);
  if (beside?.groups?.us)
    put(beside.groups.us, "", beside.index + beside[0].length - beside.groups.us.length);
  const wc = TOILET_NEAR.exec(text);
  const { toilet } = wc?.groups ?? {};
  if (
    wc &&
    toilet &&
    !pieces(tokensOf(text.slice(0, wc.index))).some(
      (p) => isWished(p) || WITH.test(p.words[0]?.text ?? ""),
    )
  )
    put(toilet, "wheelchair toilet", wc.index);
  const most = MOST.exec(text);
  if (most) {
    left.push(most[0]);
    text =
      text.slice(0, most.index).replace(/am\s+$/iu, "") + text.slice(most.index + most[0].length);
  }
  const meal = DINER.exec(text);
  if (meal?.[1] && DUTCH_OR_FRENCH_TIME.test(text)) put(meal[1], "dîner", meal.index);
  // ("und wo kann man danach was trinken?")
  const later = first ? null : LATER_ON.exec(text);
  const { then, front = "" } = later?.groups ?? {};
  // ("wo gibt es ein Café und danach ein Kino?" names both)
  const both = /(?:(?<!\p{L})(?:und|and|en|et|dann|then)|[,;])\s*$/iu.test(front);
  const named = pieces(tokensOf(front));
  // ("wo kann man am Sonntag hin und danach …?": the day is about the place before)
  const dated = named.some((p) => has(p, "day") || has(p, "part")) || /\d/.test(front);
  const alone = both && !named.some(isWished);
  const unsure = !!then && alone && dated;
  if (then && (alone || !both) && !unsure) {
    text = `${then} ${(both ? front.replace(/(?:(?<!\p{L})(?:und|and|en|et|dann|then)|[,;])\s*$/iu, "") + text.slice(front.length) : text).replace(/^\s*(?:und|and|en|et)\s+/iu, "").replace(new RegExp(`\\s*(?<!\\p{L})${then}(?!\\p{L})`, "iu"), "")}`;
    turned = text;
  }
  // ("vegan or at least vegetarian": no place called "least")
  for (const re of [LEAST_SAID, IN_A_PINCH, IN_TOTAL])
    for (let m = re.exec(text); m; m = re.exec(text)) {
      left.push(m[0]);
      text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(
        /\s{2,}/g,
        " ",
      );
    }
  const brought = BROUGHT.exec(text);
  if (brought?.groups?.take) {
    const { chair, take } = brought.groups;
    if (!chair) left.push(brought[0]);
    text = text.replace(brought[0], () => (chair ? brought[0].replace(take, "") : ""));
    if (!chair) text = text.replace(/,\s*in (?:das|die|den) (?:ich|man|wir)(?!\p{L})/iu, "");
  }
  const { where } = WHERE_I_AM.exec(text)?.groups ?? {};
  if (where) {
    left.push(where.trim());
    put(where, "");
    text = text.replace(/^[\s,]+/, "");
  }
  const at = askedAt(text);
  const clause =
    at === undefined ? (BACKGROUND.exec(text)?.[0] ?? statedFirst(text)) : text.slice(0, at);
  if (clause) {
    const wished = pieces(tokensOf(text.slice(clause.length))).some(isWished);
    // ("In Ulm gibt es keinen Zoo, wo ist der nächste?": what is asked for stands in the clause)
    if (wished || at !== undefined)
      left.push(
        clause
          .replace(/(?:[,;.!]|(?<!\p{L})(?:und|and|en|et|also|so|dus|donc|but|aber))\s*$/iu, "")
          .trim(),
      );
    if (wished) text = text.slice(clause.length);
  }
  const last = STATED_LAST.exec(text);
  const said = last?.groups?.clause;
  // ("we have no car but a dog")
  const besides = /(?<!\p{L})(?:but|aber|sondern|maar|mais)(?!\p{L})/iu.test(said ?? "");
  if (last && said && !besides && pieces(tokensOf(text.slice(0, last.index))).some(isWished)) {
    left.push(said.trim());
    text = text.slice(0, last.index);
  }
  const us = AROUND_US.exec(text);
  if (us) put(us[0], "", us.index);
  // ("is there no live music?" misses it, "there is no live music" may be a wish)
  if (!/\?\s*$/.test(text)) text = text.replace(NO_LIVE, "$1");
  const missed = /\?\s*$/.test(text) ? MISSED_ASKED : MISSED_SAID;
  for (const [wording, positive] of missed) {
    const { front = "", gap = "", no, led } = wording.exec(text)?.groups ?? {};
    if (!no) continue;
    const start = front.slice(0, front.length - gap.length);
    // ("Hat das Café kein WLAN?")
    const meant = gap.replace(THE_ONE, " ");
    const begins = led === undefined ? start.replace(ASKS, " ") : "";
    if (!onlyWhenAndWhere(begins) || !onlyWhenAndWhere(meant)) continue;
    put(no, positive(no), front.length);
    // ("il n'y a un" is no French)
    const ne = /(?<!\p{L})(?:n['’]\s?(?=y|ont|a)|ne\s+(?=peut))/iu.exec(front);
    // ("keine veganen und keine vegetarischen Restaurants")
    const end = front.length + positive(no).length;
    text =
      text.slice(0, end) +
      text.slice(end).replace(NOR, (_, and: string, again: string) => {
        const one = /^k/i.test(again) ? again.slice(1) : /^g/i.test(again) ? "een" : "any";
        back.push([one, again]);
        return and + one;
      });
    if (ne) put(ne[0], "", ne.index);
    break;
  }
  const none = first ? NOTHING_YET.exec(text)?.groups?.no : undefined;
  if (none) {
    left.push(none);
    put(none, "");
  }
  const own = (said: string) =>
    said === turned || (!first && said === text)
      ? asked
      : back.reduce(
          (t, [now, was]) =>
            saidIn(asked, t) ? t : t.replace(new RegExp(`(?<!\\p{L})${now}(?!\\p{L})`, "iu"), was),
          said,
        );
  return { text, left, own, unsure };
}
/** ("eins" isn't what was said in "keins") */
const saidIn = (asked: string, text: string) =>
  asked.split(text).some((_, i, all) => {
    const [front = "", behind = ""] = [all[i], all[i + 1]];
    return (
      i + 1 < all.length &&
      !(/\p{L}$/u.test(front) && /^\p{L}/u.test(text)) &&
      !(/^\p{L}/u.test(behind) && /\p{L}$/u.test(text))
    );
  });
/** How a question for what there is begins. */
const ASKS =
  /(?<!\p{L})(gibt['’]?s|(es )?gibt( es)?|haben (die|sie|wir)|habt ihr|hat (er|sie|es|der|das)|(is|are) there|there(['’]s| is| are)|(is|zijn) er|er (is|zijn)|(il\s+)?(n['’]\s?)?y(\s+|['’])a(-t-il)?|est-ce|qu['’])(?!\p{L})/giu;

/** What is shown stays the person's words. */
export function parseRules(asked: string, previous?: AskQuery, lexicon?: Lexicon): RulesResult {
  const { text, left: no, own, unsure } = reworded(asked, !previous);
  if (previous && unsure) return handedBack(asked, previous);
  // ("zur Not", and no more)
  if (previous && !/\p{L}|\d/u.test(text)) return handedBack(asked, previous);
  const read = onTheDay(text, previous, parseOne(text, previous, lexicon), lexicon);
  const { left, query } = withCompany(asked, onlySuch(asked, read, !!previous));
  if (text === asked) return { left, ...(query ? { query: withMeal(asked, query) } : {}) };
  const words = (said: string[]) => {
    const all = [...no, ...said.map(own)].filter((said) => said.trim());
    // (what is handed back as a whole is handed back once)
    return all.includes(asked) ? all.filter((w) => w === asked || !saidIn(asked, w)) : all;
  };
  return {
    left: words(left),
    ...(query
      ? { query: withMeal(asked, { ...query, notUnderstood: words(query.notUnderstood) }) }
      : {}),
  };
}
/** "Pizza in Ulm am Sonntag", "wo kann man zu Mittag essen?": on Sunday, too. */
function onTheDay(
  question: string,
  previous: AskQuery | undefined,
  read: RulesResult,
  lexicon?: Lexicon,
): RulesResult {
  const { left, query } = read;
  const [stop, ...others] = query?.stops ?? [];
  const last = previous?.stops.at(-1);
  if (!query || !previous || !last?.time || !stop?.time?.at || others.length) return read;
  const time = sameDay(last, stop.time, question);
  if (time.day === stop.time.day && time.at === stop.time.at) return read;
  if (JSON.stringify(query.where) !== JSON.stringify(previous.where)) return read;
  // ("where is a pharmacy open at 8pm?": the pharmacy has nothing to do with the Sunday)
  if (!stop.find.every(isOuting)) return read;
  // ("restaurant near me for lunch" is a question of its own, and so is "Döner zum Mittagessen",
  // where no town was named before. But "is there lunch nearby?" after a museum in Ulm isn't.)
  const own = readRules(question, undefined, lexicon).query?.where.kind;
  const goesOn =
    query.where.kind === "map" || query.where.kind === "me"
      ? SOMEWHERE.test(foldWords(question).join(" "))
      : own === "map" || own === "me";
  return goesOn ? { left, query: { ...query, stops: [{ ...stop, time }] } } : read;
}
/** What belongs to the plans for a day: a coffee, the cinema, but no errand. */
const isOuting = (find: string) =>
  FOODISH.has(find) ||
  /^(amenity=(ice_cream|cinema|theatre|nightclub)|shop=ice_cream|leisure=|sport=|tourism=)/.test(
    find,
  );
const DIET_WORD = {
  vegan: "(?:v[ée]gan|v[ée]g[ée]talien)\\p{L}*",
  vegetarian: "(?:vegetari|v[ée]g[ée]tarien|veggie)\\p{L}*",
  glutenFree: "(?:gluten[- ]?(?:frei|free|vrij)\\p{L}*|sans gluten)",
  halal: "halal\\p{L}*",
};
const DIET_WORDS = `(?:${Object.values(DIET_WORD).join("|")})`;
const MEAL_WORD =
  "(?:\\p{L}*fr[üu]hst[üu]ck|breakfast|\\p{L}*brunch|ontbijt|petit[- ]d[ée]jeuner|mittag(?!s?\\s)|lunch|menu du midi|kinder(?:men[üu]|karte|teller|gericht|essen)|kids?['’]? (?:menu|meal)|menu enfant)\\p{L}*";
/** "Vegan breakfast", "vegan and gluten free brunch", "vegan options for lunch", "brunch végétalien" */
const OF_MEAL = (diet: string) =>
  new RegExp(
    `(?<!\\p{L})(?:${diet}(?:\\s*(?:,|/|&|\\s(?:und|oder|and|or|en|of|et|ou))\\s*${DIET_WORDS})*\\s+(?:(?:options?|food|dishes|essen|gerichte?n?|opties|eten)\\s+)?(?:(?:for|at|zum|beim?|voor|bij|pour|au|le|the|het)\\s+){0,2}${MEAL_WORD}|${MEAL_WORD}(?:,?\\s+(?:that|which|das|die|der|dat|qui))?\\s+(?:(?:ist|is|est|are|sind|(?:mit|with|met|avec)(?:\\s+(?:some|een|des|einer|einem))?)\\s+)?(?:${DIET_WORDS}\\s*(?:,|/|&|(?:und|oder|and|or|en|of|et|ou)\\s)\\s*)*${diet})(?!\\p{L})`,
    "iu",
  );
const THERE_SAID =
  /\s+(?:da|dort|there|er|daar|sur place|(?:bei|in) (?:denen|ihnen))(?=\s)|-(?:t-)?(?:il|elle)s?(?!\p{L})/giu;
const OF_MEALS = Object.entries(DIET_WORD).map(([id, diet]) => [id, OF_MEAL(diet)] as const);
const IS_MEAL = new Set<TraitId>(["breakfast", "brunch", "lunchMenu", "kidsMenu"]);
/** "Veganes Frühstück" wants the breakfast vegan, "Frühstück und vegane Gerichte" both. */
export function withMeal(asked: string, query: AskQuery): AskQuery {
  // ("ist das Frühstück dort auch vegan?")
  const plain = asked.replace(FILLER, "").replace(THERE_SAID, " ");
  const ids = OF_MEALS.flatMap(([id, re]) => (re.test(plain) ? [id as string] : []));
  if (!ids.length) return query;
  const stops = query.stops.map((stop) =>
    stop.traits.some((t) => IS_MEAL.has(t.id) && !t.not)
      ? {
          ...stop,
          traits: stop.traits.map((t) =>
            ids.includes(t.id) && !t.not ? { ...t, ofMeal: true } : t,
          ),
        }
      : stop,
  );
  return { ...query, stops };
}
/** "Rein vegan", "only vegan food": nothing else on the menu, which no source of ours says. */
const ONLY_SUCH = new RegExp(`(?<!\\p{L})(?:rein|nur|only|alleen)\\s+${DIET_WORDS}`, "iu");
export function nothingBut(asked: string, goesOn: boolean): string | undefined {
  const said = ONLY_SUCH.exec(asked);
  // ("only vegan ones" after a question for restaurants takes the others away, "rein vegan" doesn't)
  const takesAway = goesOn && !asked.slice(0, said?.index).trim() && !/^rein/i.test(asked.trim());
  return takesAway ? undefined : said?.[0];
}
function onlySuch(asked: string, read: RulesResult, goesOn: boolean): RulesResult {
  const said = nothingBut(asked, goesOn);
  if (!said || !read.query) return read;
  const left = [...read.left, said];
  return { left, query: { ...read.query, notUnderstood: left } };
}
/** "dinner for two" says little, until a price follows. */
function withCompany(asked: string, read: RulesResult): RulesResult {
  const together = TOGETHER.exec(asked)?.[0];
  return together && read.query ? { ...read, query: { ...read.query, together } } : read;
}
function parseOne(question: string, previous?: AskQuery, lexicon?: Lexicon): RulesResult {
  // ("any places near us for dinner?", "gibt es bei uns in der Nähe was zum Abendessen?")
  if (
    previous?.stops.length &&
    NEAR_US.test(question) &&
    (ASKS_IF.test(question) || ANY_OF.test(question))
  ) {
    const { left, query } = readRules(question, undefined, lexicon);
    if (query?.where.kind === "me" && !left.length && isAnyMeal(onMap({ left, query })))
      return { left, query: elsewhere(previous, query, question) };
  }
  // ("do these places have breakfast?")
  const they = previous?.stops.length ? asThey(question, previous) : undefined;
  if (they && previous) {
    const said = parseOne(they.said, previous, lexicon);
    // ("are these places nice?": nothing new was understood)
    const isNew = JSON.stringify(said.query?.stops) !== JSON.stringify(previous.stops);
    if (!said.left.length && isNew && keepsAll(previous, said.query)) return said;
    if (they.sure) return handedBack(question, previous);
  }
  // ("Playground", "any places with cake?": nobody eats at one)
  const last = previous?.stops.at(-1);
  const isFed = (query?: AskQuery) =>
    !!previous &&
    keepsAll(previous, query) &&
    !!query?.stops.at(-1)?.traits.some((t) => EATEN.has(t.id) && !t.not);
  if (previous && last && PLACES_THAT.test(question) && !feeds(last.find)) {
    const plain = WHICH_PLACES.reduce((q, [re, ones]) => q.replace(re, ones), question);
    const any = readRules(plain, undefined, lexicon);
    const [one, ...others] = any.query?.stops ?? [];
    const eaten =
      one?.find.join() === W.EATING.join() &&
      (!one.traits.length || one.traits.some((t) => EATEN.has(t.id)));
    if (any.query && eaten && !others.length && !any.left.length)
      return { ...any, query: elsewhere(previous, any.query, question) };
    const texts = [question, asWith(question)?.text ?? question];
    if (texts.some((text) => isFed(readRules(text, previous, lexicon).query)))
      return handedBack(question, previous);
  }
  // ("Pizza", "which places are open for lunch?")
  if (previous && last)
    for (const [re, ones] of WHICH_PLACES) {
      const places = re.exec(question)?.[0];
      // ("Zoo", "welche Lokale haben Kuchen?")
      if (!places || (/lokal/iu.test(places) && !last.find.some((f) => W.EATING.includes(f))))
        continue;
      const said = parseOne(question.replace(re, ones), previous, lexicon);
      const own = (text: string) => text.replace(ones, places);
      const { query } = said;
      if (!feeds(last.find) && isFed(query)) return handedBack(question, previous);
      return {
        left: said.left.map(own),
        ...(query ? { query: { ...query, notUnderstood: query.notUnderstood.map(own) } } : {}),
      };
    }
  // "which ones have a car park?" is about the places shown: "with a car park?"
  const having = previous?.stops.length ? asWith(question) : undefined;
  if (having && previous) {
    const { left, query } = readRules(having.text, previous, lexicon);
    const nearby = (q: AskQuery | undefined) => q?.stops.at(-1)?.nearby.length ?? 0;
    // ("Restaurant in Ulm", "gibt es dort ein Café?": in Ulm)
    const kindOf = (q: AskQuery | undefined) => q?.stops.at(-1)?.find.join();
    const other = !!query && kindOf(query) !== kindOf(previous);
    const inTown =
      having.there &&
      ((previous.where.kind === "place" && (left.length > 0 || nearby(query) > nearby(previous))) ||
        other);
    // (what they have never makes them another kind of place)
    const handBack = handedBack(question, previous);
    const isLost = query?.where.kind === "map" && previous.where.kind !== "map";
    if (!having.there && (other || isLost)) return handBack;
    if (inTown) {
      const read = readRules(question, previous, lexicon);
      const kind = kindOf(read.query) ?? "";
      const strays = JSON.stringify(read.query?.where) !== JSON.stringify(previous.where);
      return strays || (ITS_OWN[kind] && kind !== kindOf(previous)) ? handBack : read;
    }
    if (!inTown) {
      const own = (text: string) =>
        text.startsWith(`${having.by} `) ? text.slice(having.by.length + 1) : text;
      const notUnderstood = query?.notUnderstood.map(own) ?? [];
      return { left: left.map(own), ...(query ? { query: { ...query, notUnderstood } } : {}) };
    }
  }
  // ("in welchem ist es ruhig?", "bei denen": they stand for the places, and are none)
  const read = readRules(
    question.replace(IN_WHICH, "$1").replace(WHERE_EN, "where"),
    previous,
    lexicon,
  );
  const can = previous?.stops.length ? asCan(question) : undefined;
  // ("Italiener", "kann man draußen essen?": anywhere, it would forget the Italian. "Kann man
  // parken?" looks for no car park of its own)
  const there = previous?.stops.length && !can ? withThere(question) : undefined;
  const parks = !!there && isParking(read, previous);
  const asksIf = ASKS_IF.test(question);
  const anyPlace =
    // ("dann irgendwo Kaffee" is a second stop)
    ((asksIf || FIND_ME.test(question)) && ANY_PLACE.test(question) && !OF_THESE.test(question)) ||
    // ("Italiener", "irgendwo Pizza", but "somewhere quiet" is an Italian still)
    (!!previous && SOME_PLACE.test(question) && !keepsAll(previous, read.query)) ||
    // ("Museum", "any vegan places?", and "any Italian places?" after everything)
    (!!previous &&
      ANY_OF.test(question) &&
      (isCooked(read)
        ? !keepsAll(previous, read.query)
        : isAnyMeal(read) && !isAnyMeal(read, previous)));
  if (previous?.stops.length && !can && (asksIf || anyPlace)) {
    const generic = parks || isAnyMeal(read, previous);
    if (anyPlace) {
      const any = generic ? read : readRules(question, undefined, lexicon);
      const fed = any.query?.stops[0]?.traits.every((t) => EATEN.has(t.id));
      if (any.query && (generic || (fed && !any.left.length && isAnyMeal(onMap(any)))))
        return { ...any, query: elsewhere(previous, any.query, question) };
      // ("gibt es irgendwo Pizza?")
      const { query } = read;
      const isOpen = query?.where.kind === "map" || (query && isNearIt(previous, query, question));
      if (query && isOpen && query.stops.length === 1)
        return { ...read, query: elsewhere(previous, query, question) };
    }
    if (generic && asksIf) {
      const its = staysWith(previous, read, question, true);
      if (its) return its;
      const said = there ? parseOne(there, previous, lexicon) : undefined;
      // (what is handed back stays the person's words)
      return said?.query && !said.left.length ? said : handedBack(question, previous);
    }
  }
  // ("Museum in Ulm on Sunday", "what's open for lunch?": the restaurants, the museum isn't)
  if (previous?.stops.length && !can && isAnyMeal(onMap(read)) && WHATS_OPEN.test(question)) {
    if (keepsAll(previous, read.query)) return read;
    const [asked, before] = [read.query?.stops[0], previous.stops.slice(0, -1)];
    const its =
      asked &&
      last?.find.some((f) => W.EATING.includes(f)) &&
      staysWith(
        { ...previous, stops: [...before, forMeal(last, asked)] },
        onMap(read),
        question,
        true,
      );
    // ("what's open for dinner near us?")
    const isNear = read.query && read.query.where.kind !== "map";
    const near = isNear && !isNearIt(previous, read.query as AskQuery, question);
    if (its && near && read.query)
      return { ...its, query: { ...its.query, where: read.query.where } };
    if (its) return its;
    if (read.query && !read.left.length)
      return { ...read, query: elsewhere(previous, read.query, question) };
  }
  // ("Italiener", "which ones are open for lunch?", but no zoo is)
  if (
    previous?.stops.length &&
    !can &&
    isAnyMeal(read) &&
    !keepsAll(previous, read.query) &&
    ONES.test(foldWords(question).join(" "))
  )
    return staysWith(previous, read, question, true) ?? handedBack(question, previous);
  // ("is the museum open on Monday?", "bei denen": about the places shown, or not understood)
  if (previous?.stops.length && !can && (IN_WHICH.test(question) || ABOUT_ONE.test(question))) {
    const its = staysWith(previous, read, question);
    if (its) return its;
    // ("Italiener", "ist das Café ruhig?" and "Hotel", "ist das Restaurant gut?": theirs, but the
    // zoo is another place)
    const known = [...(previous.stops.at(-1)?.find ?? []), ...W.EATING];
    const theirs = !!read.query?.stops[0]?.find.every((f) => known.includes(f));
    if (!keepsAll(previous, read.query) && (theirs || IN_WHICH.test(question)))
      return handedBack(question, previous);
  }
  // ("kann man da parken und in der Nähe essen?")
  if (can && previous && can.wishes.length > 1 && NEARBY_SAID.test(question))
    return handedBack(question, previous);
  if (can && previous && !NEARBY_SAID.test(question)) {
    const same = (q: AskQuery | undefined) => keepsAll(previous, q);
    // ("kann man da draußen sitzen?" is read as it stands, "… und essen?" isn't)
    const find = previous.stops.at(-1)?.find ?? [];
    const feeds = find.some((f) => W.EATING.includes(f));
    const cooked = find.some((f) => /=(restaurant|fast_food|food_court)$/.test(f));
    const several = can.wishes.length > 1;
    const eats = several && can.wishes.some(({ text }) => ONLY_EATS.test(text));
    if (!same(read.query) || read.left.length || can.left.length || eats) {
      // (each wish on its own: none is lost)
      let query: AskQuery | undefined = can.wishes.length ? previous : undefined;
      for (const { text: wish, eats: ate, own } of can.wishes) {
        // (one eats at a restaurant anyway, but not at a hotel)
        if (several && cooked && /^\S+\s+(?!zu\s)/u.test(wish) && ONLY_EATS.test(wish)) continue;
        const before = query?.stops.at(-1);
        const said = query && !MEAL_TIME.test(wish) ? readRules(wish, query, lexicon) : undefined;
        const now = said?.query?.stops.at(-1);
        // ("verkaufen die Eis?" asks for no ice cream parlour nearby, a charging station is fine)
        const next = now?.nearby.slice(before?.nearby.length ?? 0) ?? [];
        // (that a hotel is open at eight says nothing of its food)
        const isNew = timeless(now) !== timeless(before);
        // (it was wished for before, or only says who comes along)
        const isKnown =
          several &&
          JSON.stringify(now) === JSON.stringify(before) &&
          pieces(tokensOf(wish)).some((p) => isWished(p) || isMore(p, NO_LEXICON));
        // ("mit Hund essen" at a hotel: the dog is no answer)
        const fed =
          !ate ||
          feeds ||
          timeless({ ...(now as AskStop), traits: [] }) !==
            timeless({ ...(before as AskStop), traits: [] }) ||
          !!now?.traits
            .slice(before?.traits.length ?? 0)
            .some((t) => EATEN.has(t.id) || EATS_OUT.has(t.id));
        const kept =
          !said?.left.length &&
          same(said?.query) &&
          (isNew || isKnown) &&
          // (when the house is open says nothing of its toilets or its breakfast)
          !(own && now?.time?.at && now.time.at !== before?.time?.at) &&
          !(own && OF_DOORS.test(wish)) &&
          fed &&
          next.every((near) => near.find.join() === "amenity=charging_station");
        query = kept ? said?.query : undefined;
      }
      if (query && timeless(query.stops.at(-1)) === timeless(previous.stops.at(-1)))
        query = undefined;
      const its = query ? undefined : staysWith(previous, read, question);
      const notUnderstood = missedToo(previous, can.left);
      if (its) return { left: can.left, query: { ...its.query, notUnderstood } };
      if (query) return { left: can.left, query: { ...query, notUnderstood } };
      if (eats) return handedBack(question, previous);
      if (!same(read.query)) return handedBack(question, previous);
    }
  }
  // "Welche Hotels haben einen Parkplatz?", if "Hotels mit einem Parkplatz" says it all
  const kind = read.left.length ? kindWith(question) : undefined;
  const better = kind ? readRules(kind, previous, lexicon) : undefined;
  return better?.query && !better.left.length ? better : read;
}
/** "irgendwo", "is there a good place for breakfast?", "y a-t-il un endroit pour manger ?" */
const PLACES =
  "places?|spots?|orte?|lokale?|l[äa]den|plek(?:ken|je|jes)?|plaats(?:en)?|endroits?|lieux?";
const NOT_THESE =
  "(?:(?!(?:the|these|this|those|that|of|dies\\p{L}*|den|dem|deze|dit|dat|ces?|cet|park(?:ing)?|at|in|on|near)(?!\\p{L}))[\\p{L}-]+\\s+)";
const ANY_PLACE = new RegExp(
  `(?<!\\p{L})(?:${[
    "(?:irgendwo\\p{L}*|(?:was|etwas),?\\s+wo|some ?where|any ?where|ergens|quelque part)",
    // "is there a good place", "can you show us vegan places": but not "any places with wifi?"
    `(?:gibt(?:\\s+es|['’]?s)|(?:is|are)\\s+there|(?:is|zijn)\\s+er|il\\s+y\\s+a|y\\s+a-t-il|find|show|know|recommend|suggest|have|find\\p{L}*|zeig\\p{L}*|kenn\\p{L}*|empfehl\\p{L}*|vinden|weet|trouver|montrer|conseiller)\\s+${NOT_THESE}{0,4}(?:${PLACES})`,
    `(?:best|nicest|beste[nrs]?|sch[öo]nste[nrs]?|leukste|meilleure?s?)\\s+(?:${PLACES})\\s+(?:for|to|where|zum|f[üu]rs?|om|voor|pour|o[ùu])`,
    `any\\s+${NOT_THESE}{0,3}(?:${PLACES})\\s+(?:for|to|where)`,
    `(?:an?|another|some|ein(?:e[nmr]?)?|een|une?|des|irgendein\\p{L}*)\\s+${NOT_THESE}{0,3}(?:${PLACES})`,
  ].join("|")})(?!\\p{L})`,
  "iu",
);
const FIND_ME =
  /^\s*(?:(?:please|bitte)\s+)?(?:find|show|give|recommend|suggest|finde?|zeige?|empfiehl|suche?|zoek|vind|toon|trouvez?|montrez?|cherche|(?:what|which|where)(?:['’]?s|\s+is|\s+are)|(?:was|wo|welche[rs]?)\s+(?:ist|sind)|wat\s+(?:is|zijn)|quel(?:le)?s?\s+(?:est|sont))(?!\p{L})/iu;
const ANY_OF = new RegExp(`^\\s*any\\s+${NOT_THESE}{0,5}(?:${PLACES})(?!\\p{L})`, "iu");
/** "Which places have vegan food?", but not "which ones" */
const PLACES_THAT =
  /^\s*(?:(?:and|or|but)\s+)?(?:(?:(?:is|are)\s+there\s+)?(?:which|what|any)\s+places?\s+(?:(?:that|which)\s+)?(?:has|have|got|offer(?:s|ing)?|with|serv(?:es?|ing)|sell(?:s|ing)?|do|does|doing|mak(?:es?|ing)|is|are)|welche[rs]?\s+(?:orte?|pl[äa]tze)\s+\p{L}+|welke\s+(?:plek(?:ken)?|plaats(?:en)?)\s+\p{L}+|quels?\s+(?:endroits?|lieux?)\s+\p{L}+)(?!\p{L})/iu;
/** "Which places are open?" as "which ones are open?" */
const WHICH_PLACES: Array<[RegExp, string]> = [
  [
    /(?<=^\s*(?:(?:and|or|but)\s+)?)(?:which|what)\s+places?(?=\s+(?:has|have|got|offers?|serves?|sells?|do|does|makes?|is|are|would)\s+(?!there(?!\p{L})))/iu,
    "which ones",
  ],
  [
    /(?<=^\s*(?:(?:und|oder|aber)\s+)?)welche[rs]?\s+(?:orte?|lokale?|pl[äa]tze)(?=\s+(?:ist|sind|haben|hat|bieten|bietet|servier\p{L}*|verkauf\p{L}*|machen|macht)\s)/iu,
    "welche",
  ],
  [
    /(?<=^\s*(?:(?:en|of|maar)\s+)?)welke\s+(?:plek(?:ken)?|plaats(?:en)?)(?=\s+(?:is|zijn|heeft|hebben|serve\p{L}*|verkope?n?|verkoopt|maken)\s)/iu,
    "welke",
  ],
  [
    /(?<=^\s*(?:(?:et|ou|mais)\s+)?)quels\s+(?:endroits|lieux)(?=\s+(?:sont|ont|servent|proposent|vendent|font)\s)/iu,
    "lesquels",
  ],
];
/** "What's open for lunch?", "was gibt es zum Mittagessen?" */
const WHATS_OPEN =
  /^\s*(?:(?:und|and|en|et)\s+)?(?:what|was|wer|wat|who|qu['’]est-ce\s+qui)(?:['’]?s|\s+(?:is|hat|ist|est|are))\s(?:.*\s)?(?:open|offen|auf|ge[öo]ffnet|geopend|ouvert)(?!\p{L})|^\s*(?:(?:und|and|en|et)\s+)?(?:was\s+gibt(?:\s+es|['’]?s)|what(?:\s+is|['’]?s)(?:\s+there)?|wat\s+is\s+er|qu['’](?:y\s+a-t-il|est-ce\s+qu['’]il\s+y\s+a))\s+(?:zum|for|voor|pour)\s/iu;
/** "Irgendwo Pizza", "what places are there to eat?" */
const SOME_PLACE =
  /^\s*(?:irgendwo|some ?where|any ?where|ergens|quelque part|(?:what|which)\s+places?\s+(?:is|are)\s+there|welche\s+lokale|welche\s+(?:orte|pl[äa]tze)\s+gibt|welke\s+(?:plekken|plaatsen)\s+zijn\s+er|quels\s+(?:endroits|lieux)\s+y\s+a)(?!\p{L})/iu;
/** "Is this a good place for breakfast?", "do they have a place to park?", "one with a place to eat" */
const OF_THESE =
  /(?<!\p{L})(?:ones?|eine?[rs]|eentje|une?)\s+(?:with|mit|met|avec)\s|^\s*(?:(?:und|and|en|et)\s+)?(?:(?:is|are|do|does|ist|sind|hat|haben|zijn|heeft|hebben)\s+(?:it|this|that|they|these|those|the|das|es|er(?=\s+ein)|sie|die|der|dies\p{L}*|het|ze|zij|dit|dat|deze|de)|(?:est-ce que\s+)?(?:c['’]est|(?:ils?|elles?)(?!\s+y\s)))(?!\p{L})/iu;
/**
 * The search for any place behind another one: just as near, or on the same way. What the people
 * bring along and when they go is still so, breakfast is on the same day.
 */
function elsewhere(previous: AskQuery, any: AskQuery, question: string): AskQuery {
  const isOpen = any.where.kind === "map" || isNearIt(previous, any, question);
  const where = isOpen ? previous.where : any.where;
  const [stop, last] = [any.stops[0], previous.stops.at(-1)];
  if (!stop || !last) return { ...any, where };
  const sells = stop.find.some((f) => FOODISH.has(f) || f === "amenity=ice_cream");
  // (a wheelchair has to get into a cinema, too, but no dog wants a car park)
  const isPlace = !stop.find.some((f) => VEHICLES.test(f));
  const isDog = sells || stop.find.every((f) => f.startsWith("tourism="));
  const along = last.traits.filter(
    (t) =>
      ALONG.has(t.id) &&
      (t.id === "dogs" ? isDog : isPlace) &&
      !stop.traits.some((n) => n.id === t.id),
  );
  // ("irgendwo Eis": on the same day. When a car park is open hardly anybody writes down)
  if (stop.find.join() !== W.EATING.join() && !stop.find.every(isRestaurant)) {
    // (no bakery is open at the hour of dinner)
    const isShop = stop.find.every((f) => f.startsWith("shop="));
    const was = last.time && sells ? sameEvening(last.find, last.time) : undefined;
    const day = was && isShop && was.at !== "now" ? { day: was.day } : was;
    const time = stop.time ? sameDay(last, stop.time, question) : day;
    const traits = [...along, ...stop.traits];
    return { ...any, where, stops: [{ ...stop, traits, ...(time ? { time } : {}) }] };
  }
  const early = stop.traits.some((t) => MORNING.has(t.id));
  const was = early ? morningOf(last.time) : last.time;
  const time = stop.time ? sameDay(last, stop.time, question) : was;
  const price = stop.price ?? (early || last.dish || !isMeal(last.find) ? undefined : last.price);
  // ("Vegan breakfast", "somewhere for dinner", but not "somewhere for a steak")
  const isAnyFood = !stop.dish && !stop.cuisine && !stop.traits.some((t) => DIETS.has(t.id));
  const diets = last.traits.flatMap(({ ofMeal: _, ...t }) =>
    isAnyFood && DIETS.has(t.id) ? [t] : [],
  );
  const next = {
    ...stop,
    ...(time ? { time } : {}),
    ...(price ? { price } : {}),
    traits: [...along, ...diets, ...stop.traits],
  };
  return { ...any, where, stops: [next] };
}
/** The day for a breakfast: after "tonight" nobody says which. */
const morningOf = (was: AskTime | undefined): AskTime | undefined =>
  !was || (was.day === "today" && was.at && was.at !== "now" && was.at >= "17:00")
    ? undefined
    : { day: was.day };
/** "Restaurant tonight at 8", "somewhere for a drink": tonight, but after lunch at one any time. */
function sameEvening(find: string[], { kitchen: _, ...was }: AskTime): AskTime {
  const at = was.at ?? was.until;
  const isLate = !!at && (at >= "17:00" || at < "05:00") && find.some((f) => W.EATING.includes(f));
  return was.at === "now" || isLate ? was : { day: was.day };
}
const TODAY =
  /(?<!\p{L})(?:heut|today|tonight|this\s+(?:morning|noon|lunch|afternoon|evening)|(?:right\s+)?now(?!\p{L})|jetzt|gerade|vandaag|van(?:avond|middag|morgen|ochtend|nacht)|nu(?!\p{L})|aujourd|ce\s+(?:midi|soir|matin)|cet(?:te)?\s+(?:apr|nuit)|maintenant)/iu;
/** "Am Sonntag", "which ones are open for lunch?": on Sunday. */
function sameDay({ find, traits, time: was }: AskStop, time: AskTime, question: string): AskTime {
  if (!was || time.day !== "today" || time.at === "now" || TODAY.test(question)) return time;
  // ("Restaurant um 20 Uhr", "zum Abendessen?": at eight. But a museum's hour is no meal's, and
  // the brunch's is no lunch's)
  const [from, to] = time.at === "12:30" ? ["11:00", "15:00"] : ["17:00", "23:59"];
  const isMealtime =
    find.some((f) => DINES.test(f)) &&
    !traits.some((t) => MORNING.has(t.id)) &&
    (time.at === "12:30" || time.at === "19:00") &&
    !/\d/.test(question);
  const at = isMealtime && was.at && was.at >= from && was.at <= to ? was.at : time.at;
  return { ...time, day: was.day, ...(at ? { at } : {}) };
}
/** "Museum in Ulm", "somewhere nearby for lunch": near the museum, not near me. */
const isNearIt = (previous: AskQuery, { where }: AskQuery, question: string) =>
  where.kind === "me" &&
  previous.where.kind !== "map" &&
  NEARBY_SAID.test(question) &&
  !OF_ME.test(question);
const NEAR_US =
  /(?<!\p{L})(?:(?:bei|in) (?:uns|mir) in der n[äa]he|in (?:unserer|meiner) n[äa]he|in der n[äa]he von (?:uns|mir)|hier in der n[äa]he|(?:near|close to|around) (?:us|me|here)|(?:bij (?:ons|mij)|hier) in de buurt|(?:pr[èe]s|autour) (?:de (?:chez )?(?:nous|moi)|d['’]ici))(?!\p{L})/iu;
const OF_ME =
  /(?<!\p{L})(?:mir|mich|meine[rm]?|me|mij|mijn|moi|hier|here|ici|(?:bei|um) uns|unsere[rm]?|(?:near|around|by|to) us|(?:bij|om) ons|onze|(?:de|chez) nous)(?!\p{L})/iu;
const VEHICLES = /^amenity=(parking|fuel|charging_station|bicycle_|car_|motorcycle_)/;
const ALONG = new Set<TraitId>(["dogs", "wheelchair", "wheelchairToilet"]);
/** "these places", "this hotel", "diese Läden": they, it. "At these places": there. */
const THE_PLACES = (
  [
    [/(?:at|in)\s+(?:any\s+of\s+)?(?:these|those|this|that|the)\s+(\p{L}+)/u, "there"],
    [/(?:(?:one|any|some)\s+of\s+)?(?:these|those)\s+(\p{L}+)/u, "they"],
    [/(?:this|that|the(?:\s+first)?)\s+(\p{L}+)/u, "it"],
    [/(?:bei|in)\s+(?:diese[mnr]?|den|dem)\s+(\p{L}+)/u, "da"],
    [/(?:diese[rs]?|die|das|der)\s+(\p{L}+)/u, "die"],
    [/(?:in|op|bij)\s+(?:deze|dit|die|dat|de|het)\s+(\p{L}+)/u, "daar"],
    [/(?:deze|dit|die|dat|de|het)\s+(\p{L}+)/u, "ze"],
    [/(?:dans|[àa])\s+(?:ces?|cet|cette|l['’]|les?)\s*(\p{L}+)/u, "là-bas"],
    [/(?:ces?|cet|cette|l['’]|les?)\s*(\p{L}+)/u, "ils"],
  ] as const
).map(([re, as]) => [new RegExp(`(?<!\\p{L})${re.source}(?!\\p{L})`, "giu"), as] as const);
const A_PLACE = new RegExp(`^(?:${PLACES})$`, "iu");
/** "are they quiet?" is read as "is it quiet?" */
const PLURAL: Array<[RegExp, string]> = [
  [/^(\s*(?:and\s+)?)are (?:they|these|those)(?=\s+\p{L})/iu, "$1is it"],
  [/^(\s*(?:en\s+)?)zijn (?:ze|zij|die|deze)(?=\s+\p{L})/iu, "$1is het"],
  [
    /^(\s*(?:et\s+)?)(?:est-ce\s+qu['’]\s*)?(?:ils|elles)\s+sont(?=\s+\p{L})|^(\s*(?:et\s+)?)(?:est-ce\s+que\s+)?c['’]est(?=\s+\p{L})/iu,
    "$1$2est-il",
  ],
  [/^(\s*(?:and\s+)?)do they(?=\s+\p{L})/iu, "$1does it"],
  [/(?<!\p{L})que ils(?!\p{L})/iu, "qu'ils"],
];
/** "do these places have breakfast?" as "do they have breakfast?" */
function asThey(question: string, previous: AskQuery): { said: string; sure: boolean } | undefined {
  if (question.length > 200) return undefined;
  const single = (text: string) => PLURAL.reduce((t, [re, as]) => t.replace(re, as), text);
  const find = previous.stops.at(-1)?.find ?? [];
  if (ASKS_IF.test(question) || /^\s*(?:et\s+)?ce[st]?(?:te)?\s/iu.test(question))
    for (const [re, as] of THE_PLACES)
      for (const m of question.matchAll(re)) {
        const noun = m[1] ?? "";
        const sure = A_PLACE.test(noun);
        const named = (sure ? undefined : has(pieces(tokensOf(noun))[0], "kind"))?.find ?? [];
        // ("Italiener": the restaurants are these, the café isn't)
        const theirs =
          !!named.length &&
          (named.join() === find.join() ||
            (named.every(isRestaurant) && find.includes(named[0] ?? "")));
        if (sure || theirs)
          return {
            said: single(question.slice(0, m.index) + as + question.slice(m.index + m[0].length)),
            sure,
          };
      }
  const said = single(question);
  return said === question ? undefined : { said, sure: false };
}
/** Questions for a yes or a no, which name no other place. */
const ASKS_IF =
  /^\s*(?:(?:und|and|en|et)\s+)?(?:kann|k[öo]nnen?|k[öo]nnten?|darf|gibt|gibt['’]s|hat|haben|ist|sind|can|could|may|is|are|has|have|do|does|kun|kan|kunnen|mag|zijn|heeft|hebben|any|on\s+peut|peut-on|puis-je|je\s+peux|est-ce|il\s+y\s+a|y\s+a-t-il)(?!\p{L})/iu;
const isParking = (read: RulesResult, previous?: AskQuery) =>
  read.query?.where.kind === "map" &&
  read.query.stops.length === 1 &&
  read.query.stops[0]?.find.join() === "amenity=parking" &&
  previous?.stops.at(-1)?.find.join() !== "amenity=parking";
const isLodging = (find: string) => /^tourism=(hotel|hostel|guest_house)$/.test(find);
/** Where one gets something to eat, a hotel's breakfast included. */
const feeds = (find: string[]) =>
  find.some((f) => W.EATING.includes(f) || isLodging(f) || /=(bakery|ice_cream)$/.test(f));
/** "Italian", "pizza": another search than the hotels before. */
const isCooked = ({ query }: RulesResult) =>
  query?.stops.length === 1 && !!(query.stops[0]?.cuisine || query.stops[0]?.dish);
/** "somewhere near us for lunch": asked for as "somewhere for lunch". */
const onMap = (read: RulesResult): RulesResult =>
  read.query?.where.kind === "me"
    ? { ...read, query: { ...read.query, where: { kind: "map" } } }
    : read;
/** Any place to eat, on the map in view, where the search before was for one, or a hotel. */
function isAnyMeal(read: RulesResult, previous?: AskQuery): boolean {
  const [one, ...others] = read.query?.stops ?? [];
  const last = previous?.stops.at(-1)?.find ?? W.EATING;
  const { cuisine, dish, find = [] } = one ?? {};
  return (
    !others.length &&
    find.join() === W.EATING.join() &&
    !(cuisine || dish) &&
    read.query?.where.kind === "map" &&
    feeds(last) &&
    !(previous && keepsAll(previous, read.query))
  );
}
/** "ist das Museum …?", "is the museum …?", "le musée est …?" */
const ABOUT_ONE =
  /^\s*(?:(?:und|and|en|et)\s+)?(?:(?:ist|sind)\s+(?:das|der|die)|(?:is|are)\s+(?:the|its|their)|(?:is|zijn)\s+(?:de|het)|(?:est-ce\s+que\s+)?(?:les?\s|la\s|l['’])(?:\p{L}+\s+){1,2}?(?:est|sont))(?!\p{L})/iu;
/** "are the toilets open?" */
const OF_DOORS =
  /(?<!\p{L})(?:ge[öo]ffnet|offen|geschlossen|open(?:ed)?|closed|geopend|gesloten|ouverte?s?|ferm[ée]e?s?)(?!\p{L})/iu;
/**
 * "Vegan breakfast", "what's open for dinner?": still vegan, but no breakfast any more. Nor does a
 * pizza, a bar or its price say anything about another meal, "Italian" does.
 */
function forMeal(last: AskStop, { traits: asked, time }: AskStop): AskStop {
  const isSame = (id: TraitId) =>
    asked.some((t) => t.id === id) || (id === "lunchMenu" && time?.at === "12:30");
  if (last.traits.some((t) => MEALS.has(t.id) && isSame(t.id))) return last;
  const { dish, cuisine, price, time: was, ...more } = last;
  const other = last.traits.some((t) => MEALS.has(t.id));
  const isBar = !last.find.some((f) => DINES.test(f));
  const dines = !dish && !isBar;
  // ("Brunch um 11": that is no hour for lunch, nor is tonight one for breakfast)
  const early = asked.some((t) => MORNING.has(t.id));
  const timed = early ? morningOf(was) : other || isBar ? was && { day: was.day } : was;
  return {
    ...more,
    find: dines ? last.find : W.EATING,
    // (the bar had live music, but the guests are still vegan)
    traits: last.traits.flatMap(({ ofMeal, ...t }) =>
      MEALS.has(t.id) || (isBar && !ALONG.has(t.id) && !DIETS.has(t.id))
        ? []
        : [{ ...t, ...(ofMeal && !other ? { ofMeal } : {}) }],
    ),
    ...(cuisine && !dish ? { cuisine } : {}),
    ...(price && dines && !other ? { price } : {}),
    ...(timed ? { time: timed } : {}),
  };
}
/** It is still the same search, and nothing that was wished for is gone. */
function keepsAll(previous: AskQuery, query: AskQuery | undefined): boolean {
  const [was, now] = [previous.stops.at(-1), query?.stops.at(-1)];
  if (!was || !now || !query) return false;
  return (
    query.stops.length === previous.stops.length &&
    now.find.join() === was.find.join() &&
    JSON.stringify(query.where) === JSON.stringify(previous.where) &&
    was.traits.every((t) => now.traits.some((n) => n.id === t.id)) &&
    now.nearby.length >= was.nearby.length &&
    (["cuisine", "dish", "price", "time"] as const).every((key) => !was[key] || !!now[key])
  );
}
/** "Parkplatz in Ulm", "ist der Parkplatz kostenlos?": the kind is named again, not another one. */
function staysWith(
  previous: AskQuery,
  read: RulesResult,
  question: string,
  meal = false,
): (RulesResult & { query: AskQuery }) | undefined {
  const [one, ...others] = read.query?.stops ?? [];
  const last = previous.stops.at(-1);
  if (!one || !last || others.length || read.left.length || read.query?.where.kind !== "map")
    return undefined;
  const { find, traits, nearby, time, ...more } = one;
  // ("Italiener", "kann man draußen essen?")
  const anyMeal =
    meal &&
    find.join() === W.EATING.join() &&
    (last.find.some((f) => W.EATING.includes(f)) ||
      // ("Hotels", "gibt es Frühstück?", but when it is open says nothing of its food)
      (last.find.some(isLodging) &&
        !time &&
        traits.every((t) => EATEN.has(t.id) || EATS_OUT.has(t.id))));
  if (!(find.join() === last.find.join() || anyMeal)) return undefined;
  if (nearby.length || Object.keys(more).length) return undefined;
  if (!traits.length && !time) return undefined;
  const kept = last.traits.filter((t) => !traits.some((n) => n.id === t.id));
  const stop = { ...last, traits: [...kept, ...traits] };
  if (time) stop.time = sameDay(last, time, question);
  const stops = [...previous.stops.slice(0, -1), stop];
  return { left: [], query: { ...previous, stops } };
}
/** "mit essen?", "with something to eat?" */
const ONLY_EATS =
  /^\S+\s+(?:(?:et)?was\s+|iets\s+|(?:some|any)thing\s+(?:to\s+)?|zu\s+(?:mittag|abend)\s*|to\s+)?(?:essen|trinken|speisen|eat|drink|dine|eten|drinken|manger|boire)?\s*\?$/iu;
/** "Kann man da draußen essen?" */
const EATS_OUT = new Set<TraitId>(["outdoorSeating", "beerGarden"]);
const NO_LEXICON: Lexicon = { isDish: () => false };
const timeless = (stop?: AskQuery["stops"][number]) => JSON.stringify({ ...stop, time: undefined });
/** ("do they do lunch?" isn't answered by who is open at noon) */
const MEAL_TIME =
  /(?<!\p{L})(lunch|dinner|supper|mittag\p{L}*|abendessen|abendbrot|middageten|avondeten|diner|d[îi]ner|(?<!petit[- ])d[ée]jeuner)(?!\p{L})/iu;
/** "kann man da in der Nähe parken?" */
const NEARBY_SAID =
  /(?<!\p{L})(in der (?:n[äa]he|umgebung|gegend)|nearby|near|around|close by|in de buurt|[àa] proximit[ée]|pr[èe]s|autour)(?!\p{L})/iu;
/** What nobody understood in the search before is still missing: "kosher restaurant". */
const missedToo = (previous: AskQuery, left: string[]) =>
  [...new Set([...previous.notUnderstood.slice(0, 6), ...left])].slice(0, 8);
/** The search before stays, and all that was asked now is not understood. */
const handedBack = (question: string, previous: AskQuery): RulesResult => ({
  left: [question],
  query: { ...previous, notUnderstood: missedToo(previous, [question]) },
});
/** "Open for breakfast" isn't open now. ("zum Frühstück auf dem Marktplatz" is where) */
const OPEN_FOR =
  /(?<!\p{L})(?:open|geopend|ouverte?s?|ge[öo]ffnet|offen|auf)\s+(?=(?:for|voor|pour|zum|f[üu]rs?)\s+(?:(?:le|das|het)\s+)?(?:breakfast|brunch|fr[üu]hst[üu]ck|ontbijt|petit[- ]d[ée]jeuner)(?!\p{L}))|(?<=(?<!\p{L})(?:zum|f[üu]rs?) fr[üu]hst[üu]ck\s+)(?:ge[öo]ffnet|offen|auf(?=\s*(?:$|[?!.,;]|(?:am|um|ab|bis|heute|morgen)\s)))(?!\p{L})/iu;
function readRules(question: string, previous?: AskQuery, lexicon?: Lexicon): RulesResult {
  const open = previous && inTheOpen(question, previous);
  if (open) return open;
  const always = ALWAYS.exec(question)?.[0];
  const spoken = spokenOut(
    question
      .slice(0, 500)
      .replace(always ?? "", " ")
      // ("einen schönen Döner": the Dutch "schoenen" are shoes)
      .replace(/(?<!\p{L})(sch)ö(nen)(?!\p{L})/giu, "schönes")
      .replace(OPEN_FOR, ""),
  );
  const { query, left } = readSpoken(question, spoken, previous, lexicon);
  // (what is shown are the person's own words)
  const own = (text: string) =>
    spoken.said.reduce((said, [ours, theirs]) => said.replace(ours, theirs), text);
  return {
    left: left.map(own),
    ...(query ? { query: { ...query, notUnderstood: query.notUnderstood.map(own) } } : {}),
  };
}

function readSpoken(
  question: string,
  spoken: Spoken,
  previous: AskQuery | undefined,
  lexicon: Lexicon | undefined,
): RulesResult {
  const given = lexicon ?? { isDish: () => false };
  // ("only under €15" isn't about the shops called "Only", "Only" alone is)
  const [begins, ...behind] = tokensOf(question).map((t) => t.text);
  const words: Lexicon = {
    ...given,
    brand: (name) =>
      behind.length && name === begins && GO_ON.has(name) ? undefined : given.brand?.(name),
  };
  const left: string[] = [];
  // "rund um die Uhr" is no time and no place: nothing says it of a query yet
  const always = ALWAYS.exec(question)?.[0];
  if (always) left.push(always);
  left.push(...spoken.unsure);
  const price = takePrice(spoken.text);
  // ("in total" is no town)
  const inTotal =
    price.max === undefined
      ? undefined
      : /(?<!\p{L})(in total|in totaal|au total|insgesamt)(?!\p{L})/iu.exec(price.rest)?.[0];
  const back = takeBack(inTotal ? price.rest.replace(inTotal, " ") : price.rest);
  const way = takeReach(back.rest);
  const asked = pieces(tokensOf(way.rest));
  const talked = previous?.stops.at(-1)?.time?.at;
  // ("Frühstück bis 11 Uhr" names a time of its own like a kind of place does)
  const kind = asked.some(
    (p, i) =>
      // ("mit WLAN und Parkplatz?" goes on)
      (has(p, "kind") && !(previous && goesWith(asked, i))) ||
      ["breakfast", "brunch"].includes(has(p, "trait")?.id ?? ""),
  );
  // "italienisch bis 1 Uhr", "warme Küche bis 1 Uhr": the same talk, or something new? But
  // "mit Hund bis 10 Uhr" only goes on: it says nothing to look for
  const other =
    kind ||
    price.max !== undefined ||
    asked.some((p) => {
      const trait = has(p, "trait")?.id;
      return (
        has(p, "cuisine") ||
        has(p, "warm") ||
        has(p, "dish") ||
        (trait && (FOOD_TRAITS.has(trait) || trait === "wheelchairToilet")) ||
        words.isDish(p.words.map((w) => w.text).join(" "))
      );
    });
  const alone = takeClock(way.rest);
  const clock =
    talked === undefined ||
    talked === "now" ||
    (kind && startsAnew(pieces(tokensOf(alone.rest)))) ||
    asked.some(saysDay)
      ? alone
      : takeClock(way.rest, talked);
  // "und Frühstück bis 11 Uhr" after an evening: nobody knows which day's eleven
  if (other && clock.until !== alone.until && clock.until) {
    clock.unsure.push(clock.said.find((s) => s.as === "until")?.text ?? clock.until);
    delete clock.until;
  }
  const all = pieces(tokensOf(clock.rest));
  // one stop after the other: "Frühstück, dann Museum"
  const groups: Piece[][] = [[]];
  /** Another stop without a "then": what a clock or a price is about, nobody knows. */
  let unsaid = false;
  /** Stops on days of their own. */
  let apart = false;
  for (const [k, p] of all.entries()) {
    const group = groups.at(-1) as Piece[];
    const otherDay = isOtherDay(groups, all, k, words);
    if (otherDay || isLaterMeal(group, all, k, words)) {
      groups.push(speaks(p) || dayOf(p) ? [p] : []);
      unsaid = true;
      apart ||= otherDay;
      continue;
    }
    if (!has(p, "then") || !group.some(speaks)) {
      group.push(p);
      continue;
    }
    // "Museum, abends dann eine Bar": the evening is the bar's; "Museum abends dann Bar" can be both
    const from = group.findLastIndex((q) => !has(q, "part") && !has(q, "day")) + 1;
    const evening = p.words[0]?.comma || p.words.length > 1 ? [] : group.slice(from);
    if (!from || !evening.some((q) => has(q, "part"))) groups.push([]);
    else {
      group.length = from;
      const apart = evening[0]?.words[0]?.comma || AND.test(group.at(-1)?.words[0]?.text ?? "");
      groups.push(apart ? evening : []);
      if (!apart) left.push(rawOf(evening));
    }
  }
  // "Kino, dann Bar bis 2 Uhr": the hours are the first stop's, another one's have no place here
  const then = thenAt(way.rest);
  for (const { as, text, index } of clock.said) {
    // ("und um 18 Uhr dann essen": it stands in front of "dann", but is the dinner's)
    const own = LONE_THEN.test(way.rest.slice(index + text.length));
    if (groups.length < 2 || (index < then && !own && !unsaid)) continue;
    delete clock[as];
    clock.unsure.push(text);
  }
  left.push(...clock.unsure, ...(price.unsure ? [price.unsure] : []));
  // "dinner for two under 40 euros" is no main dish for 40
  // ("20 euros per person" is for one)
  const each = EACH.test(price.rest);
  const shared = price.max === undefined || each ? undefined : TOGETHER.exec(spoken.text)?.[0];
  if (shared) left.push(shared);
  if (inTotal) left.push(inTotal);
  for (const unsure of [way.unsure, back.unsure]) if (unsure) left.push(unsure);
  const where: { is?: AskWhere } = {};
  let sort: AskQuery["sort"];
  let than: AskQuery["than"];
  // "a day out by train": how far, nobody said
  if (way.mode && !way.minutes && all.some((p) => has(p, "trip"))) way.minutes = 120;
  const reach: { from?: string } | undefined = way.minutes ? {} : undefined;
  // (a talk goes on without an "and" too: "something closer")
  // "ein günstiger, guter Italiener", "mit günstiger Pizza", "günstiger Mittagstisch": a cheap one, and
  // no cheaper one. (But "etwas günstiger mit Terrasse", "günstiger draußen sitzen")
  for (const [i, p] of all.entries()) {
    // ("il y a des restaurants": no "à")
    if (p.words[0]?.text === "a" && all[i - 1]?.words.at(-1)?.text === "y")
      p.meanings = p.meanings.filter((m) => m.is === "stop");
    // ("est-ce que")
    if (p.words[0]?.text === "ce" && all[i - 1]?.words.at(-1)?.text === "est")
      p.meanings = [{ is: "stop" }];
    // ("un peu moins cher", "a bit cheaper")
    if (
      (has(all[i + 1], "cheaper") ||
        has(all[i + 1], "closer") ||
        (/^(plus|more|meer)$/.test(all[i + 1]?.words[0]?.text ?? "") &&
          has(all[i + 2], "closer"))) &&
      /^(iets|peu|bit|little|bisschen|wenig|beetje|tick)$/.test(p.words[0]?.text ?? "")
    )
      p.meanings = [{ is: "stop" }];
    if (!/^(gunstiger|billiger)$/.test(foldWords(rawOf([p])).join(" "))) continue;
    let front = i - 1;
    while (saysLike(all[front])) front--;
    const thing = all[i + 1];
    const kindOfThing =
      !!thing &&
      !thing.words[0]?.comma &&
      !NO_THING.test(thing.words[0]?.text ?? "") &&
      (!thing.meanings.length ||
        !!has(thing, "trait") ||
        !!has(thing, "kind") ||
        isFare(thing, words));
    // ("günstiger, guter Italiener", but "günstiger, vegan", "günstiger, ruhig und mit Terrasse")
    let what = i + 1;
    while (saysLike(all[what])) what++;
    const named = all[what];
    const like =
      what > i + 1 &&
      (!thing?.words[0]?.comma ||
        (!!named && !named.words[0]?.comma && (!!has(named, "kind") || isFare(named, words))));
    const some = /^(etwas|bisschen|wenig|viel|deutlich|noch|tick)$/;
    if (some.test(all[i - 1]?.words.at(-1)?.text ?? "") && (thing?.words[0]?.comma || !kindOfThing))
      continue;
    if (/^(ein|mit)$/.test(all[front]?.words[0]?.text ?? "") || kindOfThing || like)
      p.meanings = p.meanings.filter((m) => m.is !== "cheaper");
  }
  const comparing = all.some((p) => has(p, "closer") || has(p, "cheaper"));
  const before = previous?.stops.at(-1)?.find ?? [];
  const talk = foldWords(spoken.text).join(" ");
  // "gibt es in der Nähe einen Supermarkt, der sonntags offen hat?" asks for the supermarket, and
  // not for a museum near one
  // ("in der Nähe eines Parks" is near one, and so is "ein Café, das in der Nähe einen Park hat")
  const nearAt = all.findIndex((p) => has(p, "nearMe"));
  const nearIt = all.slice(0, Math.max(0, nearAt));
  if (
    IS_THERE.test(talk) &&
    !/ nahe (eines|einer|meines|meiner|unseres|unserer) /.test(talk) &&
    !nearIt.some((p) => has(p, "kind") || HAS.test(rawOf([p])))
  )
    for (const p of all)
      if (has(p, "nearMe")) p.meanings = p.meanings.filter((m) => m.is !== "beside");
  // ("for lunch" after a museum is something new)
  const eatsThere =
    FOR_MEAL.test(talk) &&
    before.some((f) => FOODISH.has(f)) &&
    all.every((p) => (has(p, "kind")?.find ?? W.EATING).join() === W.EATING.join());
  // "which ones are Italian?", "am liebsten Pizza", "Pizza wäre schön": the places shown
  const fare = all.some((p) => has(p, "cuisine") || isDish(p, words));
  // ("Italienisch essen wäre schön", after a restaurant)
  const same = all.every((p) => {
    const find = has(p, "kind")?.find ?? before;
    return (
      find.every((f) => before.includes(f)) ||
      (find.join() === W.EATING.join() && before.some(isRestaurant))
    );
  });
  // (but "Pizza, am liebsten mit Terrasse", "ideally near the station" may be about anything: only
  // if nothing else is said. "Italian with a terrace would be nice" is all one wish)
  const comma = all.some((p, i) => i > 0 && p.words[0]?.comma);
  const oneWish = !comma && (WHOLE_WISH.test(talk) || ANY_ONE.test(talk));
  const plainly = (when: boolean) =>
    all.every(
      (p) =>
        [has(p, "cuisine"), isDish(p, words), has(p, "ideally"), has(p, "kind")].some(Boolean) ||
        (oneWish && has(p, "trait")) ||
        (when && (has(p, "day") || has(p, "part") || has(p, "now"))) ||
        // ("am liebsten ein gemütlicher Italiener")
        (!comma && PREFER_FIRST.test(talk) && saysLike(p)) ||
        p.words.every(
          (w) =>
            SAYS_LITTLE.test(w.text) ||
            NICE.test(w.text) ||
            // ("am Sonntag", "for under €12")
            (when &&
              /^(am|on|an|fur|for|pour|voor|at|um|a|om|op|bis|until|till|tot|ab|from)$/.test(
                w.text,
              )),
        ),
    );
  const plain = price.max === undefined && !clock.said.length && plainly(false);
  const preferred = PREFER_FIRST.test(talk) || (plain && PREFER_LAST.test(talk));
  // ("gibt es Gyros unter 12 Euro?", "is there pizza tonight?")
  const anyOne = plainly(true) && ANY_ONE.test(talk) && before.some(isRestaurant);
  const thisOne = ONES.test(talk) || anyOne;
  const next = !!previous && isNext(all, previous.stops.at(-1), words);
  // ("Bar in Ulm", "ein Italiener wäre schön": no Italian bar, but in Ulm)
  const wish = plain && (oneWish || preferred) && cooks(before) && !before.some(isRestaurant);
  const cooksSo = wish && all.some((p) => has(p, "cuisine"));
  const elsewhereEats =
    cooksSo &&
    (asksWhere(all, talk, before, words) ||
      all.some((p) => (has(p, "kind")?.find ?? []).some(isRestaurant)));
  // ("Café", "Italian would be nice": an Italian café, or an Italian? "Kino, dann Bar": instead of which?)
  if (
    previous &&
    (elsewhereEats ? previous.stops.length > 1 : cooksSo && WHOLE_WISH.test(talk) && !AN.test(talk))
  )
    return handedBack(question, previous);
  const thenWish = THEN_SOMETHING.test(talk) && !next && cooks(before);
  const ofThese =
    !!previous && ((fare && same && !elsewhereEats && (thisOne || preferred)) || thenWish);
  const clash = previous && clashOf(all, previous, words);
  if (clash && previous && (anyOne || !ONES.test(talk)) && groups.length === 1) {
    // ("Pizza", "gibt es einen Inder?": instead of it, and not an Indian pizza)
    const swaps = anyOne || thenWish || AND_A.test(talk);
    // ("Schnitzel", "am liebsten schwäbisch" is both. "Pizza", "Indian would be nice", "Italiener",
    // "und Döner?" may be instead)
    // (but "und wo gibt es Sushi?" is about somewhere else)
    const unclear =
      preferred || (/^(und|and|en|et) /.test(talk) && !WITH_IT.test(talk) && !SOMEWHERE.test(talk));
    if (swaps || (clash.narrower && unclear))
      return readSpoken(question, spoken, clash.without, lexicon);
    if (unclear) return handedBack(question, previous);
  }
  // (no museum is Italian. "Hotel", "mit italienischem Restaurant": no query can say that)
  const besideFare = isBeside(all, talk, cooks(before), words);
  if (previous && ((ofThese && !cooks(before)) || (besideFare && groups.length === 1)))
    return handedBack(question, previous);
  const there = !!previous && (eatsThere || ABOUT_IT.test(talk) || ofThese);
  const more =
    !!previous && (comparing || there || elsewhereEats || !startsAnew(all) || addsOn(all));
  /** The places of later stops: each holds until the next one. */
  const later: AskWhere[] = [];
  const stops = groups.map((g, i) => {
    const own: { is?: AskWhere } = {};
    const read = readStop(g, words, own, left, more, reach, before);
    // "Museum in Ulm, then a café nearby": near the museum, and not near me
    if (i > 0 && own.is?.kind === "me" && !g.some(aboutMe)) {
      delete own.is;
      // (what is nearest to the museum, no query can say)
      left.push(...g.filter((p) => has(p, "nearest")).map((p) => rawOf([p])));
      if (g.some((p) => has(p, "nearest"))) delete read.sort;
    }
    sort ??= read.sort;
    than ??= read.than;
    // the first place said is the whole question's, unless a later stop has one of its own
    if (own.is && !where.is) where.is = own.is;
    else if (own.is && JSON.stringify(own.is) !== JSON.stringify(where.is))
      read.stop.where = own.is;
    else if (!own.is && i > 0) {
      const before = later.at(-1);
      if (before) read.stop.where = before;
    }
    if (read.stop.where) later.push(read.stop.where);
    return read.stop;
  });
  const [only] = stops;
  if (there && only?.find.length && stops.length === 1 && !only.name) {
    const eats = only.find.join() === W.EATING.join();
    const fed = only.dish || only.cuisine || only.traits.some((t) => EATEN.has(t.id));
    const drinks = all.some((p) => DRINK.test(fold(rawOf([p]))));
    const known = drinks
      ? before.every((f) => f === "amenity=cafe")
      : eats
        ? before.some((f) => FOODISH.has(f)) && (!!fed || !before.every(pours))
        : before.every((f) => only.find.includes(f));
    const about = (p: Piece) => !!has(p, "kind") || isFare(p, words);
    if (!known) left.push(...all.filter(about).map((p) => rawOf([p])));
    if (!known && eats) only.traits = only.traits.filter((t) => !EATEN.has(t.id));
    only.find = [];
  }
  // ("at 8", and then "for dinner": it is at eight)
  const past = previous?.stops.at(-1)?.time;
  const meal = ["12:30", "19:00"].indexOf(only?.time?.at ?? "");
  if (there && only?.time && past?.at && past.at !== "now" && meal >= 0)
    if (meal ? past.at >= "17:00" : past.at >= "11:00" && past.at <= "15:00")
      only.time = { ...only.time, at: past.at };
  // "ein Café am Wasser": any water, not the village of that name
  if (where.is?.kind === "place" && isNowhere(where.is.text)) {
    left.push(where.is.text);
    delete where.is;
  }
  if (where.is?.kind === "route") {
    const { from = "", to } = where.is;
    if ([from, to].some((end) => isNowhere(end))) {
      left.push([from, to].filter(Boolean).join(" – "));
      delete where.is;
    }
  }
  for (const s of stops)
    if (s.where?.kind === "place" && isNowhere(s.where.text)) {
      left.push(s.where.text);
      delete s.where;
    }
  // ("in Ulm, within walking distance": of what?)
  if (spoken.walk && where.is?.kind !== "me") left.push(spoken.walk);
  if (way.mode && way.minutes) {
    if (where.is && where.is.kind !== "me") left.push(way.words ?? way.mode);
    else
      where.is = {
        kind: "reach",
        mode: way.mode,
        withinMin: way.minutes,
        ...(reach?.from ? { from: reach.from } : {}),
      };
  } else if (way.mode) {
    if (where.is?.kind === "route") where.is.mode = way.mode;
    else left.push(way.words ?? way.mode);
  }
  const [first] = stops as [AskStop, ...AskStop[]];
  if (clock.at || clock.until) {
    const { at, ...rest } = first.time ?? { day: "today" as const };
    // ("open now until six" is open all the way. "Open until six" says nothing about now.)
    const now = at === "now" && !!clock.until && !!groups[0]?.some((p) => has(p, "now"));
    // "Sonntag früh um 8": the clock says it better
    first.time = {
      ...rest,
      ...(clock.at
        ? { at: clock.at }
        : at && (now || (at !== "now" && !clock.until))
          ? { at }
          : {}),
      ...(clock.optional && !groups[0]?.some(saysDay) ? { optional: true } : {}),
      ...(clock.until ? { until: clock.until } : {}),
    };
  }
  // "a museum, then lunch under €15": it is about the lunch. (Of three, nobody knows which.)
  const atEnd = groups.length > 1 && (price.index ?? 0) >= thenAt(spoken.text);
  const priced = atEnd ? groups.length - 1 : 0;
  // "playground near a restaurant under €15": the price is the neighbour's, and no query can say that
  const last = pieces(tokensOf(spoken.text.slice(0, price.index ?? 0)))
    .map((p) => has(p, "kind")?.find)
    .filter((f) => !!f)
    .at(-1);
  const theirs =
    !!last &&
    !last.every((f) => OUTSIDE.test(f)) &&
    !!stops[priced]?.nearby.some((n) => n.find.join() === last.join()) &&
    // (but "Restaurant neben einem Kino unter 15 €")
    (last.some((f) => FOODISH.has(f)) ||
      !stops[priced]?.find.length ||
      !stops[priced]?.find.every((f) => W.EATING.includes(f)));
  if (price.max !== undefined && (unsaid || theirs || (atEnd && groups.length > 2)))
    left.push(`${price.max}`);
  // (what a drink costs, nobody asked our facts yet)
  else if (
    price.max !== undefined &&
    (all.some((p) => p.words.length === 1 && POURED.test(p.words[0]?.text ?? "")) ||
      // ("Kaffee und Kuchen unter 5 €": the two together)
      (COFFEE_WITH.test(talk) &&
        (stops[priced]?.traits.some((t) => t.id === "cake") ||
          stops[priced]?.dish?.some((d) => /kuchen|cake|torte|taart/i.test(d)))))
  )
    left.push(`${price.max}`);
  else if (price.max !== undefined) {
    const first = stops[priced] as AskStop;
    const said = (groups[priced] ?? []).flatMap((p) => p.words.map((w) => w.text));
    const text = ` ${said.join(" ")} `;
    const named = W.PRICED.find(([, p]) =>
      p.split("|").some((w) => text.includes(` ${foldWords(w).join(" ")} `)),
    )?.[0];
    // ("under €10" after a museum is about that museum)
    const base = first.find.length || stops.length > 1 ? first.find : before;
    const of: AskPrice["of"] =
      named === "coffee" &&
      // ("Restaurant unter 15 € neben einem Café")
      !first.nearby.some((n) => n.find.includes("amenity=cafe")) &&
      first.traits.every((t) => t.id === "cake") &&
      // ("Café mit Kuchen unter 5 €": there the café is the place, and the cake costs that much)
      !(first.traits.length && first.find.join() === "amenity=cafe")
        ? "coffee"
        : named === "entry" || (base.length && !base.some((f) => W.EATING.includes(f)))
          ? "entry"
          : "main";
    // (nobody pays to get into a hotel or a shop: what is it that may cost that much?)
    if (of === "entry" && named !== "entry" && !base.some((f) => ENTRY.test(f)))
      left.push(`${price.max}`);
    else
      first.price = {
        ...{ max: price.max, of },
        ...price.money,
        ...(price.optional ? { optional: true } : {}),
      };
    if (!base.length) first.find = W.EATING;
  }
  // the day holds for the whole outing, wherever it is said: "breakfast, then a museum on Sunday"
  const said = groups.findIndex((g) => g.some(saysDay));
  const dated = stops[said]?.time;
  const own = said > 0 && dated ? isOwnDay(groups[said] ?? [], dated, stops[said - 1], words) : "";
  if (own === "unsure") left.push(rawOf((groups[said] ?? []).filter((p) => !!dayOf(p))));
  if (dated && said > 0 && !apart && !own)
    for (const s of stops.slice(0, said)) s.time = onDay(s.time, dated.day);
  // ("Am Samstag ins Museum und abends in eine Bar": that Saturday's evening)
  for (const [i, s] of stops.entries()) {
    const day = stops[i - 1]?.time?.day;
    if (day && !groups[i]?.some(saysDay)) s.time = onDay(s.time, day);
  }

  // ("and breakfast tomorrow?" after a museum isn't about that museum, "with breakfast" is)
  const breakfast = first.traits.some((t) => !t.not && /^(breakfast|brunch)$/.test(t.id));
  const fedThere = before.some((f) => FOODISH.has(f) || STAYS.test(f));
  const elsewhere =
    breakfast &&
    before.length > 0 &&
    !fedThere &&
    !ABOUT_IT.test(talk) &&
    !/(^| )(mit|with|met|avec|there|dort|daar)( |$)/.test(talk);
  // "vegan" after a café is about the café, what it says to look for is only our guess
  const named = kind || first.name || first.cuisine || first.dish || first.time?.kitchen;
  // "was kann man dort machen?" after a hotel wants no hotels, and what names nothing at all says
  // nothing about them
  const wished = first.traits.length + first.nearby.length > 0 || !!first.not;
  const about =
    wished ||
    !!(first.time || first.price || sort || than || back.back) ||
    comparing ||
    (!!where.is && where.is.kind !== "me" && !WHAT_IS.test(talk)) ||
    // ("und mit Kindern?", "where is one nearby?")
    WITH_IT.test(talk) ||
    /(^| )(ones?|eins|eines|welche)( |$)/.test(talk);
  const sleeps = before.some((f) => STAYS.test(f));
  const eatsOut = before.some((f) => FOODISH.has(f));
  const vain =
    DO_WHAT.test(talk) ||
    // (a restaurant that takes dogs is one to go to, a hotel isn't)
    ((!wished || !eatsOut) && GO_WHERE.test(talk)) ||
    (sleeps && first.traits.some((t) => t.id === "indoor")) ||
    (!!previous && !about && (!where.is || ASKS_WHAT.test(talk)));
  if (!named && vain && !left.length) left.push(question);
  // "with a view of the lake" looks for no lake, and "etwas mit Terrasse am See" neither
  // (but "a café with a view on Sunday")
  const seen = VIEW_OF.exec(talk);
  // ("a bar with a view of Ulm" may be anywhere)
  const viewed =
    where.is?.kind === "place" &&
    !!seen &&
    ` ${talk.slice(seen.index + seen[0].length)} `
      .replace(/^ (the|den|die|das|dem|de|het|la|le|les) /, " ")
      .startsWith(` ${foldWords(where.is.text).join(" ")} `);
  if (seen && kind && (viewed || first.find.every((f) => OUTSIDE.test(f))) && !left.length)
    left.push(question);
  else if (!previous && first.traits.some((t) => INDOORS.has(t.id)) && isPlaced(groups[0] ?? []))
    left.push(question);
  // "Restaurant, das nach zehn noch offen hat" is about the evening. A bakery isn't, and what has
  // lunch may not be
  const late = clock.still && clock.at && stops.find((s) => s.time?.at === clock.at);
  if (clock.still && late) {
    const kinds = late.find.length ? late.find : before;
    const traits = [
      ...late.traits,
      ...(late.find.length ? [] : (previous?.stops.at(-1)?.traits ?? [])),
    ];
    const dines =
      kinds.join() === W.EATING.join() || (kinds.length > 0 && kinds.every((f) => DINES.test(f)));
    if (!dines || LUNCH.test(talk) || traits.some((t) => DAYTIME.has(t.id))) {
      left.push(clock.still);
      const { at: _at, ...rest } = late.time ?? { day: "today" };
      late.time = rest;
    }
  }
  // ("Eisdiele", "vegan?", "Supermarkt", "glutenfrei?")
  const shop = first.traits.length > 0 && first.traits.every((t) => DIETS.has(t.id));
  const guessed =
    !named &&
    (before.some((f) => W.EATING.includes(f) || STAYS.test(f) || (shop && GROCERY.test(f))) ||
      // ("Bäckerei", "Fußball schauen")
      (cooks(before) && !first.traits.some((t) => t.id === "sportsTv" || t.id === "beerGarden")));
  // "Hotel", "mit Terrasse, danach ein Museum": the hotel's terrace, and no place to eat
  const [led = []] = groups;
  const lead = led.find((p) => !AND.test(p.words[0]?.text ?? ""));
  if (
    previous &&
    stops.length > 1 &&
    first.find.join() === W.EATING.join() &&
    !led.some((p) => has(p, "kind")) &&
    // ("Pizza, danach ins Kino", "Frühstück, dann ein Museum" may be another plan)
    (WITH.test(lead?.words[0]?.text ?? "") ||
      !led.some(
        (p) => has(p, "cuisine") || isDish(p, words) || MEALS.has(has(p, "trait")?.id as TraitId),
      ))
  )
    return handedBack(question, previous);
  if (previous && stops.length === 1 && isLater(all, words)) return handedBack(question, previous);
  const goesOn = !!previous && stops.length === 1 && (!first.find.length || more || guessed);
  // ("Museum in Ulm", "und ein Café in der Nähe?")
  if (
    where.is?.kind === "me" &&
    previous &&
    // ("then lunch nearby" is near the museum of before, wherever that is)
    (next || /^(place|route|reach)$/.test(previous.where.kind)) &&
    (kind || all.some((p) => isFare(p, words))) &&
    all.some((p) => has(p, "nearMe")) &&
    !all.some((p) => aboutMe(p) || has(p, "nearest"))
  ) {
    if (goesOn || next) delete where.is;
    // ("gibt es einen Spielplatz in der Nähe?". A bare "Café in der Nähe" may be a new question)
    else if (IS_THERE.test(talk)) where.is = previous.stops.at(-1)?.where ?? previous.where;
  }
  // ("where can I park there?" after "a restaurant in Ulm")
  const aim =
    where.is ??
    (goesOn ||
    next ||
    RIGHT_THERE.test(question) ||
    (SOMEWHERE.test(talk) && (kind || all.some((p) => isFare(p, words))))
      ? goesOn || next
        ? previous?.where
        : (previous?.stops.at(-1)?.where ?? previous?.where)
      : undefined);
  if (back.back && aim?.kind !== "reach") left.push(back.words ?? back.back);
  // ("where can we eat near there?" after a museum in Ulm: not anywhere in Ulm)
  // (but "first a museum, then lunch near there", "Café am Münster, gibt es dort in der Nähe …")
  const placed =
    stops.length > 1 || (where.is?.kind === "place" && question.includes(where.is.text));
  const nearIts = next || placed ? undefined : NEAR_THERE.exec(question)?.[0];
  if (nearIts && !left.some((said) => nearIts.includes(said) || said.includes(nearIts)))
    left.push(nearIts);
  if (previous && next) {
    const { than: _than, ...earlier } = previous;
    // ("und danach?")
    if (stops.some((s) => !s.find.length) || than)
      return bounded(question, { ...earlier, notUnderstood: [...new Set([...left, question])] }, [
        question,
      ]);
    const last = previous.stops.at(-1) as AskStop;
    const day = last.time && !all.some(saysDay) ? { day: last.time.day } : undefined;
    const more = stops.map((s) => ({
      ...s,
      ...(day ? { time: onDay(s.time, day.day) } : {}),
      ...(s.where || !last.where ? {} : { where: last.where }),
    }));
    if (where.is && more[0] && !more[0].where) more[0].where = where.is;
    const query: AskQuery = {
      ...earlier,
      stops: [...previous.stops, ...more],
      ...(sort ? { sort } : {}),
      ...(back.back && previous.where.kind === "reach" ? { back: back.back } : {}),
      notUnderstood: [...new Set([...previous.notUnderstood, ...left])],
    };
    return bounded(question, query, left);
  }
  if (goesOn && previous) {
    // ("dinner for two", "under 40 euros")
    if (price.max !== undefined && previous.together && !shared && !each)
      left.push(previous.together);
    const whole = { sort, than, back: back.back };
    return bounded(
      question,
      merge(
        previous,
        first,
        where.is,
        whole,
        left,
        all.some(saysDay),
        clock,
        isToo(all),
        elsewhere ||
          asksWhere(all, talk, before, words) ||
          all.some((p) => has(p, "kind")?.find.join() === W.EATING.join()),
        rawOf(all),
      ),
      left,
    );
  }
  if (stops.some((s) => !s.find.length)) return { left: left.length ? left : [question] };
  const query: AskQuery = {
    stops,
    where: aim ?? { kind: "map" },
    ...(sort ? { sort } : {}),
    ...(back.back && where.is?.kind === "reach" ? { back: back.back } : {}),
    notUnderstood: left,
  };
  return bounded(question, query, left);
}

/** A query may only be so big; what doesn't fit in counts as not understood, it isn't dropped. */
function bounded(question: string, asked: AskQuery, understood: string[]): RulesResult {
  // "the cheapest petrol station": what nobody knows a price of has no cheapest
  const { sort, ...unsorted } = asked;
  const vain = sort === "price" && !asked.stops.some((s) => s.price);
  const word = vain && pieces(tokensOf(question)).find((p) => has(p, "cheapest"));
  const more = vain ? [word ? rawOf([word]) : question] : [];
  const left = [...understood, ...more];
  const query = vain ? { ...unsorted, notUnderstood: [...asked.notUnderstood, ...more] } : asked;
  const { query: small, whole } = fitting(query);
  const rest = whole ? left : [...left, question];
  const notUnderstood = shorten(whole ? small.notUnderstood : [...small.notUnderstood, question]);
  const read = readQuery({ ...small, notUnderstood });
  return read ? { query: read, left: rest } : { left: [question] };
}

/** Words for what is in many places. */
const ANYWHERE =
  /^(das |dem |the |het |de |la |l )?(fluss|wasser|meer|ufer|bach|kanal|kuste|natur|grunen|wald|berg|river|riverside|water|waterfront|sea|seaside|shore|coast|canal|nature|forest|eau|riviere|mer|bord|cote|foret|zee|rivier|kust|gracht|natuur|bos|see|lake|lac|tag|stunde|stadt|city|town|stad|ville)$/;
/** "im Winter", "in den Ferien", "in the rain": when, and not where. */
const WHEN = folded(
  /^(der |den |dem |the |de |het |la |les |l |mein(e[mnrs]?)? |unser(e[mnrs]?)? |my |our )?(winter|sommer|fruhling|fruhjahr|herbst|\p{L}*ferien|urlaub|feiertage?n?|weihnachten|ostern|pfingsten|silvester|neujahr|advent|fasching|karneval|schnee|sonne|schatten|dunkeln?|dunkelheit|\p{L}*pause|summer|spring|autumn|fall|holidays?|vacation|christmas|easter|snow|sun|rain|dark|shade|zomer|lente|herfst|vakantie|kerst|pasen|regen|zon|donker|hiver|ete|printemps|automne|vacances|noel|paques|pluie|soleil|neige|noir|ombre|januar|februar|marz|april|mai|juni|juli|august|september|oktober|november|dezember|january|february|march|may|june|july|october|december|januari|februari|maart|mei|augustus|janvier|fevrier|mars|avril|juin|juillet|aout|septembre|octobre|novembre|decembre)$/u,
);
/** "im Norden", "in the north of Ulm": the engine knows no such part of a town. */
const TOWARDS =
  /^(der |the |het |le |l )?(norden|suden|osten|westen|north|south|east|west|noorden|zuiden|oosten|nord|sud|est|ouest)( (von|of|van|der|des|de|du|d) .*)?$/;
/**
 * "Essen am Kamin", "Hähnchen am Spieß", "Schnitzel in Rahmsoße", "breakfast in bed": how one eats
 * it, and not where. (But "am Rennsteig", and Mantel is a town.)
 */
const AT_TABLE = folded(
  /^(der |dem |de |het |the |my |our |mein(em)? |unser(em)? )?(kamin|spie(ß|ss)|st[üu]ck|tisch|fenster|b[üu]ffet|knochen|tresen|theke|haus|zimmer|bett|(holz|stein|lehm|back)?ofen|(kr[äa]uter|knoblauch)?butter|fire|fireplace|table|spit|bed|room|house|butter|haard|raam|tafel|kamer|huis|houtoven|boter|lit|chambre|feu( de bois)?|\p{L}*(so(ß|ss)e|sauce|saus|(?<!s)teig|panade|kruste)|\p{L}+mantel)$/u,
);
/** "at most 2 km away" */
const LIMIT = /^(most|least) /;
const isNowhere = (name: string) => {
  const words = foldWords(name).join(" ");
  return ANYWHERE.test(words) || WHEN.test(words) || LIMIT.test(words) || AT_TABLE.test(words);
};

/** What one can pay to get into. */
const ENTRY =
  /^(tourism=(museum|gallery|zoo|theme_park|aquarium|attraction|viewpoint)|historic=.*|leisure=(?!fitness_centre|dance|hackerspace).*|amenity=(cinema|theatre|arts_centre|planetarium|nightclub|public_bath|toilets|parking|music_venue|events_venue|concert_hall|sauna|place_of_worship)|natural=.*|sport=.*|building=.*|attraction=.*)$/;

/**
 * "wo man auch essen kann", "where we can eat", "zum Mittagessen": about the place before. But
 * "wo kann man essen?" asks for one.
 */
const ABOUT_IT =
  /^((und|and|en|et|auch|lieber) )*((wo (auch )?(man|ich|wir|es)|where (one|we|you|i|they|it)|that (serves?|sells?|has|have|offers?)|in (dem|der) (man|ich|wir|es)|waar (je|we|men|ik|ze|jij)|ou (on|je|nous|l on)|qui (sert|vend|a|propose)))( |$)/;
/** "for dinner at 8", "zum Mittagessen am Sonntag" */
const FOR_MEAL =
  /^((und|and|en|et|auch|lieber) )*(zum|fur|for|pour|voor|au)( an?| ein| le| un| de| het)? (lunch|dinner|mittagessen|abendessen|essen|dejeuner|diner|avondeten|eten)( |$)/;
/** Where the question before was about; "is there a bar" isn't. */
const RIGHT_THERE =
  /(?<!\p{L})(dort|daar|là[- ]?bas|sur place|(?<!(is|are|be|was) )there(?!['’]?s| is| are))(?!\p{L})/iu;

const NEAR_THERE =
  /(?<!\p{L})(?:(?:near|close to|around|next to) there|(?:dort|da)(?: ganz)? in der n[äa]he|in der n[äa]he (?:davon|von dort)|daar(?: vlak)? (?:in de buurt|bij)|in de buurt daarvan|(?:pr[èe]s|[àa] c[ôo]t[ée]) de (?:l[àa][- ]bas|là|la(?=\s*(?:[?!.,;]|$))))(?!\p{L})/iu;
/** "und wo gibt es Pizza?" */
const SOMEWHERE =
  /^((und|and|en|et|oder|or) )*(wo (gibt|kann|konnen|konnten?|koennten?|darf|soll|bekomm|krieg|find|ist|sind|essen|hat|haben|gehen|zu )|where (can|could|do|does|is|s|are|to|should|would|might|will|shall|for)|waar (kan|kun|is|vind|mag|zou|zijn|heb|gaan|lunch|eten|dineren|ontbijt)|ou (trouver|manger|prendre|acheter|peu|puis|pourr|pouvons|est ce|est|sont|dejeuner|diner|on (peut|pourrait)))/;
const HAS = /(^| )(hat|haben|has|have|heeft|hebben)( |$)/i;
const TO_DO =
  "machen|mache|unternehmen|sehen|anschauen|ansehen|angucken|besichtigen|besuchen|erleben|do|see|visit|explore|faire|voir|visiter|doen|zien|bezoeken|bekijken";
/** "was können wir danach machen?", "anything to do nearby?", "que voir à proximité ?" */
const DO_WHAT = folded(
  new RegExp(
    `^((und|and|en|et|gibt es|is there|are there|zijn er|is er) )*(was|etwas|what|anything|something|things|wat|iets|que|qu|quoi) (.* )?(${TO_DO})( |$)`,
  ),
);
/** "where can we go afterwards?", "wo gehen wir danach hin?" */
const GO_WHERE = folded(
  new RegExp(
    `^((und|and|en|et) )*(wo|wohin|where|waar|ou) (.* )?(${TO_DO}|go|shop|gehen|hin|hingehen|gaan|heen|naartoe|aller)( |$)`,
  ),
);
/** "what's nearby?", "gibt es dort was?" (but "what about Ulm?") */
const ASKS_WHAT = folded(
  /(^| )(was(?! ist mit)|what(?! about)|wat|anything|wo|where|waar|ou|que|qu|quoi)( |$)/,
);
/** Where one eats in the evening. */
const DINES = /^amenity=(restaurant|fast_food|food_court|biergarten)$/;
/** "was gibt es in Ulm?", "what's near the station?" asks for anything, "gibt es was in Ulm?" doesn't. */
const WHAT_IS = folded(
  /^((und|and|en|et) )*(was (gibt|ist(?! mit)|hat|kann|konnen)|what (s|is|are|can|could)|wat (is|kan|kunnen|zijn)|qu y|que) /,
);
const VIEW_OF = folded(
  /(^| )(view|views|\p{L}*blick|aussicht|vue|uitzicht) (of|on|over|onto|auf|uber|zum|sur|op) /u,
);
const LUNCH = folded(/(^| )(mittag\p{L}*|lunch\p{L}*|midi|(?<!petit )dejeuner|middageten)( |$)/u);
/** What no lake and no park has. */
const INDOORS = new Set<TraitId>([
  ...(["outdoorSeating", "wifi", "cozy", "view", "highchair", "kidsMenu", "lunchMenu"] as const),
]);
const DAYTIME = new Set<TraitId>(["breakfast", "brunch", "lunchMenu", "cake"]);
/** "is there a playground nearby?" */
const IS_THERE = folded(
  /^((und|and|en|et) )?(gibt|gibts|was|wo|welche[rs]?|ist|sind|kann|konnen|is|are|can|could|what|which|where|zijn|waar|wat|welke|kan|kunnen|y a|il y a|est ce qu|ou|que|quels?|quelles?|peut|puis) /,
);
/** "eine Pizzeria", "a steakhouse": a place by its name. */
const EATERY =
  /(pizzeria|trattoria|osteria|taverne?|creperie|brasserie|bistro|steak ?(haus|house)|imbiss|bude|grill|laden|sushi ?bar|restaurant)$/;
/** "ein Italiener" is a place, "eine Pizza" may be the café's, and "ein italienisches" is a café. */
const LIKE_IT = /(isch|deutsch|bayr|schwab)(e[rsmn]?)?$/;
const FROM_THERE = /^(french|thai|greek|german|swabian|\p{L}+(ian|ean|can|ese|ish))$/u;
/** Whether it is about another place than the café or the bakery before. */
function asksWhere(all: Piece[], talk: string, before: string[], lexicon: Lexicon): boolean {
  if (!before.some((f) => cooks([f])) || before.some((f) => STAYS.test(f))) return false;
  // ("wo kann ich draußen sitzen?" is about the café)
  const eats = (p: Piece) =>
    !!has(p, "cuisine") || isDish(p, lexicon) || MEALS.has(has(p, "trait")?.id as TraitId);
  if (SOMEWHERE.test(talk)) return !RIGHT_THERE.test(rawOf(all)) && all.some(eats);
  const isPlace = (p: Piece) => {
    const word = foldWords(rawOf([p])).join(" ");
    if (has(p, "cuisine") && EATERY.test(word)) return true;
    return !!has(p, "cuisine")?.values.some((c) => FROM_THERE.test(c)) && !LIKE_IT.test(word);
  };
  const at = all.findIndex(isPlace);
  let front = at - 1;
  while (saysLike(all[front])) front--;
  const article = all[front]?.words[0]?.text ?? "";
  // ("een Italiaanse" and "an Italian one" are cafés, too)
  const adjective = article === "een" && /(aans|isch|se)$/.test(rawOf([all[at] as Piece]));
  if (adjective || all[at + 1]?.words[0]?.text === "one") return false;
  return /^(ein(en?|em|er)?|an?|une?|een)$/.test(article);
}

/** "which ones are …", "are any of them …", "welke zijn …": about the places shown */
const ONES = folded(
  /^((und|and|en|et|oder|or|of|ou|aber|but|maar|mais) )?(welche[rs]? (davon |von (denen|ihnen) )?(ist|sind|haben|hat|macht|machen|bieten|bietet|verkauf\p{L}*|servier\p{L}*)|sind (da |dort )?(welche|einige)|(is|are|do|does) (any|one|some)( of (them|these|those))?( (serve|sell|make|offer|do|have))?|(which|any)( ones?| of (them|these|those))* (is|are|would be|do|does|serves?|sells?|makes?|offers?)|(is|are) there (an? |any )?(\p{L}+ ){0,2}ones?|any \p{L}+ ones?|(gibt es|gibts|ist) (da |dort )?(eine?[rs]?|was) (davon|darunter)|lesquel(le)?s (sont|servent|font|proposent)|(il )?y en a t il|welke (daarvan |van deze )?(is|zijn|serveren|verkopen|maken)|is er een( \p{L}+)? bij)( |$)/u,
);
const PREFER =
  "(am liebsten|moglichst|vorzugsweise|bevorzugt|idealerweise|ideally|preferably|if possible|(het )?liefst|bij voorkeur|de preference|idealement|si possible|wenn moglich|falls moglich|(ware?|waere?) (schon|schoen|nett|gut|toll|super|perfekt)|would be (nice|great|good|perfect|lovely)|zou (leuk|fijn|mooi) zijn|serait (bien|parfait|super))";
const PREFER_FIRST = new RegExp(`^((und|and|en|et|aber|but|maar|mais) )?${PREFER} `, "u");
const PREFER_LAST = new RegExp(` ${PREFER}$`, "u");
const WHOLE_WISH =
  / ((ware?|waere?) (schon|schoen|nett|gut|toll|super|perfekt)|would be (nice|great|good|perfect|lovely)|zou (leuk|fijn|mooi) zijn|serait (bien|parfait|super))$/u;
/** "ein italienisches", "an Italian one" */
const AN =
  /^((und|and|en|et) )?(gibt es |gibts |(is|are) there |is er |(il )?y a( t il)? )?(ein(en|e|er|es)?|an?|een|une?) /u;
/** "und einen Inder?", "and an Indian?" */
const AND_A = /^(und|and|en|et) (ein(en|e)?|an?|een|une?) /u;
/** The kitchens a dish comes from: none are known of "Tintenfisch", and salad may be anybody's. */
const homesOf = (food: string[]) =>
  food.flatMap((d) => W.HOMES.flatMap(([of, dish]) => (dish.test(d) ? of : [])));
const isAnywhere = (food: string[]) => food.some((d) => W.ANYWHERE.test(d));
const isFrom = (food: string[], cuisine: string[]) =>
  cuisine.some((c) => homesOf(food).includes(c) || food.some((d) => d.includes(fold(c))));
/** The question before without its dish, if the cuisine asked for now has nothing to do with it. */
function clashOf(
  all: Piece[],
  previous: AskQuery,
  lexicon: Lexicon,
): { without: AskQuery; narrower?: true } | undefined {
  const last = previous.stops.at(-1);
  if (!last) return undefined;
  const cuisines = all.flatMap((p) => has(p, "cuisine")?.values ?? []);
  const dishes = all.filter((p) => isDish(p, lexicon)).map((p) => rawOf([p]));
  // ("Pizza", "is there an Indian restaurant?")
  const narrow = all.some((p) => has(p, "kind")?.find.join() === "amenity=restaurant");
  const { dish, cuisine, ...others } = last;
  if (narrow && cuisines.length && !dish && last.find.join() === W.EATING.join())
    return {
      narrower: true,
      without: {
        ...previous,
        stops: [...previous.stops.slice(0, -1), { ...last, find: ["amenity=restaurant"] }],
      },
    };
  const rest = narrow ? { ...others, find: ["amenity=restaurant"] } : others;
  const without = { ...previous, stops: [...previous.stops.slice(0, -1), rest] };
  // ("Sushi", "gibt es was Asiatisches?" is for more than sushi)
  const wider = cuisines.includes("asian");
  // a dish and then a kitchen: both only if it surely has it. ("Couscous", "gibt es einen Italiener?")
  if (cuisines.length && !dishes.length && dish?.length) {
    const food = dish.map(fold);
    return isAnywhere(food) || (!wider && isFrom(food, cuisines)) ? undefined : { without };
  }
  // a kitchen and then a dish: both unless it is surely another's. ("Grieche", "gibt es Tintenfisch?")
  if (dishes.length && !cuisines.length && cuisine?.length) {
    const food = dishes.map(fold);
    return isAnywhere(food) || !homesOf(food).length || isFrom(food, cuisine)
      ? undefined
      : { without };
  }
  return undefined;
}
const NEXT_TO = folded(
  /^((und|and|en|et|aber|but|maar|mais) )?(mit|with|met|avec|near|neben|nahe?|next to|close to|beside|bei|beim|in der n[äa]he (von|vom)|in der n[äa]he(?= eine[sr] )|vlakbij|dicht ?bij|naast|bij|in de buurt van|pr[èe]s d|pr[èe]s de|proche d|proche de|[àa] c[ôo]t[ée] (d|de)) ((ein(e[mnrs]?)?|dem|der|an?|the|een|une?|du|de|l) )?/u,
);
/** "mit italienischem Restaurant", "in der Nähe eines Italieners": what is in or near a hotel. */
function isBeside(all: Piece[], talk: string, eats: boolean, lexicon: Lexicon): boolean {
  const front = NEXT_TO.exec(talk)?.[0];
  // ("Restaurant", "mit italienischer Küche", "bei einem Italiener": what it is)
  if (!front || (eats && /(^| )(mit|with|met|avec|bei|beim|bij) /.test(front))) return false;
  const near = !/(^| )(mit|with|met|avec) /.test(front);
  // (but "mit Kindern italienisch essen")
  let at = front.trim().split(" ").length;
  for (const [i, p] of all.entries()) {
    // ("d'un restaurant italien")
    const french = isMeal(has(p, "kind")?.find ?? []) && !!has(all[i + 1], "cuisine");
    if (at < 0) return false;
    // ("near a good Italian", "near a pizza place")
    if (at === 0 && p.words.every((w) => NICE.test(w.text))) continue;
    if (at === 0)
      return (!!has(p, "cuisine") || french || (near && isDish(p, lexicon))) && !p.words[0]?.comma;
    if (has(p, "cuisine") || has(p, "trait") || (p !== all[0] && p.words[0]?.comma)) return false;
    at -= p.words.length;
  }
  return false;
}
/** What can't be the thing that is cheap: "günstiger mit Terrasse", "günstiger draußen". */
const NO_THING =
  /^(mit|ohne|zum|zur|zu|im|in|am|an|auf|bei|beim|nach|bis|unter|und|oder|als|bitte|draussen|drinnen|essen|parken)$/;
/** Who pays together: with a price it is about all of them. */
const TOGETHER =
  /(?<!\p{L})(zu (zweit|dritt|viert|fünft)|zusammen|für (zwei|drei|vier)|for (two|three|four)|together|voor (twee|drie|vier)|met z['’]?n (tweeën|drieën|vieren)|samen|pour (deux|trois|quatre)|à (deux|trois|quatre)|ensemble|mit der (ganzen )?familie|with the (whole )?family|met het (hele )?gezin)(?!\p{L}|\s+(pas|uhr|uur|heures?|stunden?|hours?|uren|tage|nächte|days|nights|dagen|nachten|jours|nuits|minuten|minutes)(?!\p{L}))/iu;
/** "20 euros per person" */
const EACH =
  /(?<!\p{L})(pro (person|kopf|nase)|p\.\s?p\.|per (person|head)|a head|each|per persoon|par (personne|tête))(?!\p{L})/iu;
/** "gibt es einen Italiener?", "is there an Italian restaurant?" */
const ANY_ONE =
  /^((und|and|en|et) )?(gibt es|gibts|ist|(is|are) there|any|zijn er|is er|(il )?y a( t il)?) /u;
const isRestaurant = (find: string) => find === "amenity=restaurant";
/** Words that add nothing to "a Thai restaurant would be nice". */
const SAYS_LITTLE = folded(
  /^(ein(e[mnrs]?)?|an?|any|some|une?|een|das|the|was|etwas|something|iets|quelque|chose|des|la|les|l|d|gibt|gibts|es|is|are|ist|there|er|zijn|y|t|il|en|de|du|auch|also|too|ook|aussi|noch|denn|dabei|darunter|essen|eat|food|eten|manger|to|zu|places?|ones?|restaurants?|ware?|waere|sch[öo]n|schoen|nett|gut|toll|super|perfekt|would|be|nice|great|good|perfect|lovely|zou|leuk|fijn|mooi|serait|bien|parfait|und|and|et|oder|or|of|ou|aber|but|maar|mais|mit|with|met|avec|bitte|please|if|possible|wenn|falls|m[öo]glich)$/u,
);
/** false: it begins like the second half of a talk ("und …", "what about …"). */
function startsAnew(all: Piece[]): boolean {
  const words = all.flatMap((p) => p.words.map((t) => t.text));
  return ![1, 2, 3].some((n) => GO_ON.has(words.slice(0, n).join(" ")));
}

/** "Terrasse, abends eine Bar", "quiet and tonight a cinema": what is wished first isn't the bar's. */
function isLater(all: Piece[], lexicon: Lexicon): boolean {
  const kindAt = all.findIndex((p) => has(p, "kind"));
  const isWhen = (p?: Piece) => !!p && (!!has(p, "part") || !!has(p, "day"));
  let at = kindAt;
  while (at > 0 && !all[at]?.words[0]?.comma) {
    const word = all[at - 1]?.words[0]?.text ?? "";
    if (!isWhen(all[at - 1]) && !ARTICLE.test(word) && !BEGINS.test(word)) break;
    at--;
  }
  const front = all.slice(0, Math.max(at, 0));
  const comma = !!all[at]?.words[0]?.comma;
  // ("mit Hund, morgen ein Museum": who comes along does so there)
  const along = (p: Piece) =>
    comma &&
    WITH.test(front[0]?.words[0]?.text ?? "") &&
    /^(dogs|wheelchair)$/.test(has(p, "trait")?.id ?? "");
  return (
    all.slice(Math.max(at, 0), kindAt).some(isWhen) &&
    (comma || AND.test(front.at(-1)?.words.at(-1)?.text ?? "")) &&
    front.some((p) => !!has(p, "trait") && !along(p)) &&
    !front.some((p) => has(p, "cuisine") || isDish(p, lexicon))
  );
}

const AFTERWARDS = folded(
  /^((und|and|en|et) )?((danach|anschlie(ß|ss)end|hinterher|afterwards?|after that|daarna|ensuite|apres( ca)?)) (?!(doch|lieber|eben|statt|rather|instead|liever|toch|plutot) )/u,
);
const THEN_SOMETHING = folded(
  /^((und|and|en|et) )?(dann|then|dan|puis)( noch)? (was|etwas|irgendwo\p{L}*|something|somewhere|iets|ergens|quelque (chose|part)) (?!(doch|lieber|eben|statt|rather|instead|liever|toch|plutot) )/u,
);
const THEN_WITH =
  /(was|etwas|irgendwo\p{L}*|something|somewhere|iets|ergens|chose|part) (mit|with|met|avec) /u;
const THEN_WHERE = /(irgendwo\p{L}*|somewhere|ergens|quelque part) /u;
/** "und danach ins Kino": another stop. But "dann lieber ein Café" is another wish. */
function isNext(all: Piece[], last: AskStop | undefined, lexicon: Lexicon): boolean {
  const at = all.findIndex((p) => !GO_ON.has(p.words.map((w) => w.text).join(" ")));
  if (!has(all[at], "then")) return false;
  // ("und dann noch vegan", "dann mit Terrasse": nowhere to go to)
  const somewhere = (p: Piece) => {
    const trait = has(p, "trait")?.id;
    return trait ? MEALS.has(trait) : speaks(p) && !has(p, "then");
  };
  // ("und danach was Veganes": somewhere else, wherever that is)
  const talk = all.flatMap((p) => p.words.map((w) => w.text)).join(" ");
  if (AFTERWARDS.test(talk)) return true;
  // ("Kino", "dann was Veganes". After a restaurant it is another wish)
  // (but "dann was trinken", "dann irgendwo Kaffee und Kuchen" say where to go)
  const meal = all.some((p) => MEALS.has(has(p, "trait")?.id as TraitId));
  const goes =
    all.some((p, i) => has(p, "kind") && !goesWith(all, i)) || (meal && !THEN_WITH.test(talk));
  if (THEN_SOMETHING.test(talk) && !goes) {
    const before = last?.find ?? [];
    const fare = all.some((p) => has(p, "cuisine") || isDish(p, lexicon));
    if (cooks(before)) {
      // ("Bar", "dann irgendwo Pizza" goes elsewhere, and so does "Frühstück", "dann was Asiatisches")
      const ate = last?.traits.some((t) => MEALS.has(t.id));
      const elsewhere = THEN_WHERE.test(talk) && !before.some(isRestaurant);
      return fare && !THEN_WITH.test(talk) && (!!ate || elsewhere);
    }
    // ("Hotel", "dann was Veganes" isn't the hotel, "dann was mit Parkplatz" is)
    const eats = (trait?: TraitId) =>
      !!trait && (DIETS.has(trait) || (trait === "outdoorSeating" && !THEN_WITH.test(talk)));
    const eaten = meal || fare || all.some((p) => eats(has(p, "trait")?.id));
    return eaten || !before.some((f) => STAYS.test(f));
  }
  if (all.some((p) => has(p, "trait")) && !all.some(somewhere)) return false;
  return !all.some((p) =>
    /^(doch|lieber|eben|halt|statt\w*|rather|instead|liever|toch|plutot)$/.test(
      p.words[0]?.text ?? "",
    ),
  );
}

/** "oder eine Bar", "auch Bars": besides what was looked for. But "oder lieber eine Bar". */
function isToo(all: Piece[]): boolean {
  const [one, two] = all.flatMap((p) => p.words.map((w) => w.text));
  // "où se garer ?", also without its accent
  if (all[0]?.words[0]?.raw.toLowerCase() === "où") return false;
  if (one === "ou" && /^(se|sont|est|trouver|manger|dormir|boire|puis|peut)$/.test(two ?? ""))
    return false;
  const too = /^(oder|or|of|ou|auch|also|ook|aussi)$/;
  if (/^(und|and|en|et)$/.test(one ?? "")) return /^(auch|also|ook|aussi)$/.test(two ?? "");
  return too.test(one ?? "") && !/^(doch|lieber|rather|liever|plutot)$/.test(two ?? "");
}

/**
 * "mit Terrasse am See", "dog friendly near a playground": where it is, and no lake with a terrace.
 * (But "mit Hund in den Park".)
 */
function isPlaced(all: Piece[]): boolean {
  const kindAt = all.findIndex((p) => has(p, "kind"));
  const at = all.findLastIndex(
    (p, i) =>
      i < kindAt &&
      (has(p, "beside") || has(p, "loc") || ON.test(p.words.map((w) => w.text).join(" "))),
  );
  if (at < 1) return false;
  const traits = all.slice(0, at).map((p) => has(p, "trait")?.id as TraitId | undefined);
  const between = all.slice(at + 1, kindAt);
  return (
    traits.some((id) => !!id) &&
    !traits.some((id) => id && EATEN.has(id)) &&
    !all
      .slice(0, at)
      .some((p) => has(p, "cuisine") || has(p, "dish") || has(p, "not") || has(p, "then")) &&
    !all.some((p, i) => i > kindAt && (has(p, "kind") || has(p, "cuisine"))) &&
    between.every((p) => !speaks(p)) &&
    !(has(all[at], "loc") && /^(den|die|das)$/.test(between[0]?.words[0]?.text ?? "")) &&
    (!!has(all[at], "beside") || !!has(all[kindAt], "kind")?.find.every((f) => OUTSIDE.test(f)))
  );
}

/** "ohne Hunde", "mit Spielplatz": nobody begins with that. (But "mit Kindern ins Museum".) */
function addsOn(pieces: Piece[]): boolean {
  if (isToo(pieces) || isPlaced(pieces)) return true;
  // "am liebsten am See", "something by the lake": the small words in front say nothing
  const begins = pieces.findIndex(
    (p) =>
      ["not", "beside", "loc"].some((is) => has(p, is as "loc")) ||
      speaks(p) ||
      ON.test(p.words.map((w) => w.text).join(" ")),
  );
  const all = pieces.slice(Math.max(0, begins));
  if (has(all[0], "not")) return true;
  // ("mit Frühstück und Parkplatz")
  const what = all.some((p, i) => (has(p, "kind") && !goesWith(all, i)) || has(p, "cuisine"));
  if (!what && WITH.test(all[0]?.words[0]?.text ?? "")) return true;
  const next = all.slice(1).find((q) => !ARTICLE.test(q.words[0]?.text ?? ""));
  if (!has(next, "kind")) return false;
  if (has(all[0], "beside")) return true;
  // "Ich möchte an den See", "in den Zoo": they go there. (But "ich möchte etwas am See".)
  const before = pieces.slice(0, Math.max(0, begins)).flatMap((p) => p.words.map((w) => w.text));
  const goes =
    !/^(am|an der|an dem|by|by the|at|at the|aan)$/.test(
      all[0]?.words.map((w) => w.text).join(" ") ?? "",
    ) &&
    before.some((w) => /^(go|going|take|bring|gehen|fahren|gaan|aller)$/.test(w)) &&
    !before.some((w) => /^(etwas|was|something|one|eins|eine[ns]?|iets|chose|place|gern)$/.test(w));
  const into = /^(an|in|auf)$/.test(all[0]?.words.map((w) => w.text).join(" ") ?? "");
  if (goes || (into && /^(den|die|das)$/.test(all[1]?.words[0]?.text ?? ""))) return false;
  const on = ON.test(all[0]?.words.map((w) => w.text).join(" ") ?? "");
  // "am See", "im Park", but "am See ein Hotel"
  const [front] = all as [Piece];
  const more = all.some(
    (p) => p !== next && (has(p, "kind") || has(p, "cuisine") || has(p, "dish") || has(p, "warm")),
  );
  const eats = all.some((p) => EATEN.has(has(p, "trait")?.id as TraitId));
  return (on || !!has(front, "loc")) && !more && !eats && !(bareLoc(front) && isTown(next, all[2]));
}

/** On another day "a café that's open" isn't about this minute. */
function onDay({ at, ...rest }: Partial<AskTime> = {}, day: AskTime["day"]): AskTime {
  return { ...rest, ...(at && (at !== "now" || day === "today") ? { at } : {}), day };
}
/** "near me", "hier in der Nähe": "nearby" may be about the place before. */
const aboutMe = (p: Piece) =>
  !!has(p, "nearMe") &&
  /(^| )(mir|mich|meiner|uns|unserer|me|us|mij|ons|moi|nous|hier|here|ici)( |$)/.test(
    fold(rawOf([p])),
  );
const saysDay = (p: Piece) => !!has(p, "day") || !!has(p, "now") || !!has(p, "part")?.today;

/**
 * The earlier time with the new one: "und um 20 Uhr?" keeps the day, not when it was to end.
 * `same`: nothing new is looked for.
 */
function mergeTime(old: AskTime | undefined, more: AskTime, day: boolean, same: boolean): AskTime {
  if (!old) return more;
  if (day && more.day !== old.day) {
    // ("tonight at 8", "and tomorrow?": at eight; "and a museum tomorrow?" isn't)
    if (!same || more.at || more.until || old.at === "now") return more;
    return { ...old, ...more };
  }
  // ("dinner today at 8", "and a museum today?": that isn't about eight o'clock)
  if (day && !same) return more;
  // ("and is it open?" about Friday is about Friday)
  if (!day && more.at === "now") return { ...old, ...(more.kitchen ? { kitchen: true } : {}) };
  const { until, ...rest } = old;
  return {
    ...rest,
    ...(until && !more.at ? { until } : {}),
    ...more,
    ...(day ? {} : { day: old.day }),
  };
}

/** Whether what is asked for besides can be said in one query: kinds, cuisines or dishes alone. */
function isEither(old: AskStop, more: AskStop, same: boolean): boolean {
  if (more.name) return false;
  const asks = [same ? [] : "find", more.cuisine ? "cuisine" : [], more.dish ? "dish" : []].flat();
  if (!asks.length) return true;
  const was = old.dish ? "dish" : old.cuisine ? "cuisine" : "find";
  return asks.join() === was && !old.name && !(old.dish && old.cuisine);
}

const MORNING = new Set<TraitId>(["breakfast", "brunch"]);
/** What was wished of one house, and says nothing about the people who ask. */
const OF_THE_HOUSE = new Set<TraitId>(["parking", "wifi"]);
const LATER_MEAL =
  /(^| )(mittagessen|abendessen|abendbrot|lunch|dinner|supper|dejeuner|diner|souper|avondeten|middageten)( |$)/;

/** Where one goes in the evening. */
const EVENING =
  /^(amenity=(cinema|theatre|nightclub|casino|music_venue|concert_hall|events_venue)|leisure=(bowling_alley|dance|escape_game))$/;
const WITH_IT = /^((und|and|en|et) )?(mit|with|met|avec) /;
const INSTEAD = /(^| )(lieber|rather|instead|liever|plutot|statt\w*)( |$)/;

/** The earlier query with what the new words change. */
function merge(
  previous: AskQuery,
  more: AskStop,
  where: AskWhere | undefined,
  { sort, than, back }: Pick<AskQuery, "sort" | "than"> & { back: string | undefined },
  left: string[],
  day: boolean,
  clock: TakenClock,
  /** "oder eine Bar" adds to what is looked for. */
  too: boolean,
  /** "and dinner?" says that it is about eating. */
  eating: boolean,
  words: string,
): AskQuery {
  // (what was cheaper or closer then is in the earlier answer)
  const { than: _then, back: was, ...before } = previous;
  const at = previous.stops.length - 1;
  const old = previous.stops[at] as AskStop;
  const said = fold(words);
  const meal = more.traits.some((t) => MEALS.has(t.id));
  const named = !!more.dish || !!more.cuisine;
  const hour = old.time?.at === "now" ? undefined : old.time?.at;
  // ("a restaurant tonight at 8", "and tomorrow outside?", "and Italian tomorrow?". But nobody
  // has the pizza at nine because the breakfast was)
  const alone =
    !meal &&
    !(named && hour && hour < "11:00") &&
    (!more.find.length ||
      (!eating && more.find.join() === W.EATING.join() && old.find.every((f) => FOODISH.has(f))));
  // "dinner tonight", "and breakfast?": not at seven in the evening
  const early =
    more.traits.some((t) => !t.not && MORNING.has(t.id)) && !/(^| )(mit|with|met|avec) /.test(said);
  const late = !!hour && hour >= "12:00";
  // ("and dinner?" after a cinema is something new, "vegan" after a café isn't)
  const same =
    !more.find.length || (more.find.join() === W.EATING.join() && (!eating || isMeal(old.find)));
  // what was wished of a restaurant, nobody wishes of a cinema
  const apart = !same && !too && cooks(old.find) !== cooks(more.find);
  const rather = INSTEAD.test(said);
  // ("Restaurant heute Abend", "und ein Hotel": that isn't about its hours)
  const stays = more.find.length > 0 && more.find.every((f) => STAYS.test(f));
  // "breakfast at nine", "and a bar?", "and where can I get sushi?": somewhere else, and then
  // neither the meal nor the hour is about it. (But "lieber ein Café" is still for breakfast.)
  // ("ein Café mit WLAN?" after a café is the same wish with one more)
  const again = old.find.join() !== W.EATING.join() && more.find.every((f) => old.find.includes(f));
  const kindNew = !same && !again && more.find.join() !== W.EATING.join();
  const moved = !too && !rather && !early && (kindNew ? !WITH_IT.test(said) : named && eating);
  // ("dinner tonight", "and a bar?" or "and a cinema?" are the same evening's)
  const evening = (hour ?? old.time?.until ?? "") >= "17:00";
  const tonight = evening && more.find.every((f) => EVENING.test(f) || cooks([f]));
  const free =
    !rather &&
    !stays &&
    !tonight &&
    (apart
      ? !!(hour ?? old.time?.until)
      : moved && !!hour && (kindNew ? cooks(more.find) : hour < "11:00"));
  const earlier = old.time && ((early && late) || free) ? { day: old.time.day } : old.time;
  let time = more.time
    ? mergeTime(earlier, more.time, day, alone)
    : earlier === old.time
      ? undefined
      : earlier;
  // "heute bis 10 Uhr" after an evening at eight: nobody means until the next morning
  if (more.time?.until && !more.time.at && time?.at && time.at !== "now")
    if (wrongEnd(time.at, clock)) {
      const { until, optional: _too, ...rest } = more.time;
      left.push(clock.said.find((s) => s.as === "until")?.text ?? until);
      time = mergeTime(earlier, rest, day, alone);
    }
  const aim = where ?? previous.where;
  // "oder Rewe" after Aldi, "oder ein Burger" after an Italian: a query can't say either of them
  const either = !too || isEither(old, more, same);
  // (nor is there an Italian cinema)
  const eats = !more.cuisine && !more.dish;
  // ("Schnitzel", "mit Pommes" or "und Pommes": both. But "und was ist mit Pommes?")
  const side =
    old.dish &&
    more.dish &&
    /^(und|and|en|et|mit|with|met|avec) (?!was |what |lieber |rather |liever |plutot )/.test(
      fold(words),
    );
  if (!either || side || (same && !eats && !cooks(old.find))) left.push(words);
  const {
    not: _not,
    cuisine: _cuisine,
    dish: _dish,
    name: _name,
    price: _price,
    traits: _traits,
    ...rest
  } = stays && !old.find.some((f) => STAYS.test(f)) ? { ...old, time: undefined } : old;
  // ("lieber eine Bar" after an Italian, "lieber Burger": not an Italian one)
  const other =
    apart ||
    (!same && !too && !isMeal(more.find)) ||
    ((!eats || !same) && rather) ||
    // ("Italiener", "und wo gibt es Sushi?")
    (named && SOMEWHERE.test(foldWords(words).join(" ")));
  // "breakfast tomorrow", "and dinner?", "and pizza tonight?": the other meal, and not both in one
  // place. ("and pancakes?" may be the breakfast's, and sushi tomorrow the lunch's)
  const lunch = old.traits.some((t) => t.id === "lunchMenu");
  const then = more.time?.at === "now" ? undefined : more.time?.at;
  const another = then
    ? then >= (lunch ? "15:00" : "11:00")
    : !lunch && named && !!more.time && !!old.time && more.time.day !== old.time.day;
  const later =
    !early &&
    !too &&
    !WITH_IT.test(said) &&
    (moved ||
      (eating && LATER_MEAL.test(said) && isMeal(old.find)) ||
      (another && (named || meal || more.find.length > 0)));
  // ("Hotel mit Parkplatz", "und ein Restaurant in der Nähe?": the car is at the hotel by then)
  const traits = apart
    ? old.traits.filter((t) => !FOOD_TRAITS.has(t.id) && (rather || !OF_THE_HOUSE.has(t.id)))
    : old.traits.filter((t) => !later || !MEALS.has(t.id) || (t.id === "cake" && !moved));
  const not = notToo(takenBack(old.not, more), more.not);
  const cuisine = old.cuisine?.filter((c) => !more.not?.cuisine?.includes(c));
  const stop: AskStop = {
    ...rest,
    ...(cuisine?.length && !other ? { cuisine } : {}),
    ...(old.dish && !other ? { dish: old.dish } : {}),
    // ("Restaurant unter 15 Euro", "und ein Eis?": the ice cream costs something else)
    ...(old.price &&
    !apart &&
    (rather || too || !kindNew || (isMeal(old.find) && isMeal(more.find))) &&
    // ("Kaffee unter 3 Euro", "und ein Restaurant?", "and dinner?")
    (too ||
      (isSnack(old.find) === isSnack(kindNew ? more.find : old.find) &&
        !(later && isSnack(old.find))))
      ? { price: old.price }
      : {}),
    // ("lieber ein Café" after Rewe is no Rewe)
    ...(old.name && (same || too) && !more.not?.names?.includes(old.name)
      ? { name: old.name }
      : {}),
    ...(same ? {} : { find: too ? [...new Set([...old.find, ...more.find])] : more.find }),
    ...(more.cuisine
      ? { cuisine: [...new Set([...(too ? (cuisine ?? []) : []), ...more.cuisine])] }
      : {}),
    ...(more.dish ? { dish: [...new Set([...(too ? (old.dish ?? []) : []), ...more.dish])] } : {}),
    ...(more.price ? { price: more.price } : {}),
    ...(time ? { time } : {}),
    ...(more.name ? { name: more.name, find: more.find } : {}),
    ...(Object.keys(not).length ? { not } : {}),
    traits: [
      ...traits.filter(
        // ("Freibad", "lieber drinnen?")
        (t) =>
          !more.traits.some(
            (m) =>
              m.id === t.id ||
              (m.id === "outdoor" && t.id === "indoor" && !too) ||
              (m.id === "indoor" && (t.id === "outdoor" || (rather && t.id === "outdoorSeating"))),
          ),
      ),
      ...more.traits,
    ],
    nearby: [...old.nearby, ...more.nearby],
  };
  // "and on Sunday?" moves the whole outing, if it was on one day
  const moves =
    day && time && previous.stops.every((s) => s.time && s.time.day === old.time?.day)
      ? time.day
      : undefined;
  return {
    ...before,
    stops: previous.stops.map((s, i) =>
      i === at ? stop : moves && s.time ? { ...s, time: { ...s.time, day: moves } } : s,
    ),
    where: aim,
    ...(sort ? { sort } : {}),
    // "closer to the station" is near the station, not nearer than a place was to here
    ...(than === "closer" && where ? { sort: "distance" } : than ? { than } : {}),
    // (a day out elsewhere has another end)
    ...(aim.kind === "reach" && (back ?? was) ? { back: back ?? was } : {}),
    // ("Zoo mit Rutsche", "und ein Café?": the slide was the zoo's)
    notUnderstood: [...new Set([...(apart ? [] : previous.notUnderstood), ...left])],
  };
}

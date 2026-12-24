import type {
  AskNearby,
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
import PRESETS from "./presets.json" with { type: "json" };
import { takeBack, takeReach } from "./reach.ts";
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

const LEXICON = new Map<string, Meaning[]>();
let longest = 1;
function learn(phrases: string, meaning: Meaning) {
  for (const phrase of phrases.split("|")) {
    const words = foldWords(phrase);
    longest = Math.max(longest, words.length);
    const key = words.join(" ");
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
const GO_ON = new Set(W.GO_ON.split("|").map((p) => foldWords(p).join(" ")));

/** German, Dutch and French endings: "vegane", "ruhiges", "barrierefreien". */
const ENDINGS = ["en", "er", "es", "em", "e", "s", "n"];
function meaningsOf(words: string[]): Meaning[] | undefined {
  const key = words.join(" ");
  const known = LEXICON.get(key);
  if (known) return known;
  const last = words.at(-1) as string;
  for (const end of ENDINGS)
    if (last.length > end.length + 3 && last.endsWith(end)) {
      const stem = LEXICON.get([...words.slice(0, -1), last.slice(0, -end.length)].join(" "));
      // (a "Burger" is no castle, "Burg")
      if (stem && !(/^e[rsm]$/.test(end) && stem.every((m) => m.is === "kind"))) return stem;
    }
  return undefined;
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
}

const CURRENCY = "(?:€|euros?|eur)";
const AMOUNT = "(\\d{1,3}(?:[.,]\\d{1,2})?)";
const UP_TO =
  "(?:unter|bis zu|bis|max(?:imal|\\.)?|höchstens|weniger als|under|below|less than|up to|at most|for less than|onder(?: de)?|minder dan|hooguit|tot|moins de|jusqu'à|maximum)";
const PRICE = new RegExp(
  `${UP_TO}\\s*(?:€\\s*)?${AMOUNT}\\s*${CURRENCY}|${UP_TO}\\s*€\\s*${AMOUNT}|(?:für|for|voor|pour)?\\s*${AMOUNT}\\s*${CURRENCY}`,
  "iu",
);
const CLOCK =
  /(?<![\d.,€])([01]?\d|2[0-4])(?:[:.h]([0-5]\d))?\s*(uhr|h\b|o'?clock|uur|heures?|am\b|pm\b|a\.m\.|p\.m\.)|(?<![\d.,€])([01]?\d|2[0-4]):([0-5]\d)/giu;
const UNTIL = /(bis|until|till|tot|jusqu'à|jusque)\s*$/i;
const FILLER = /(um|ab|nach|gegen|at|after|from|om|na|vanaf|à|après|vers|so um|noch um)\s*$/i;

/** "heute Abend um 8": which eight it is, the evening says. */
const BARE =
  /(?<!\p{L})(um|gegen|ab|bis|at|around|until|om|rond|tot|à|vers)\s+(1[0-2]|[1-9])(?![\d:.,]*\d)(?!\s*(?:€|eur|\p{L}*personen|people|leute|kinder|min|km|m\b))/iu;
const LATE = /abend|nacht|evening|night|avond|soir|nuit/i;
const NIGHT = /nacht|night(?<!tonight)|nuit/i;
const EARLY = /morgens|früh|vormittag|morning|ochtend|matin/i;

/** An evening's eight is 20:00, its twelve midnight; the small hours stay what they are. */
const lateHour = (h: number, night: boolean) =>
  h === 12 ? 0 : h < 12 && h >= (night ? 8 : 5) ? h + 12 : h;

const EVENING = "(?:abends?|evening|tonight|avonds?|vanavond|soirs?|nachts?|night|nuit)(?!\\p{L})";
/** Up to so many words between the evening and its clock, none of them the start of something else. */
const between = (n: number) =>
  `(?:\\s+(?!(?:und|and|en|et|dann|then|daarna|puis|danach)\\s)[\\p{L}'’]+){0,${n}}\\s*`;
const EVENING_BEFORE = new RegExp(`(?<!\\p{L})(${EVENING})${between(4)}$`, "iu");
const EVENING_AFTER = new RegExp(`^${between(3)}(?<!\\p{L})(${EVENING})`, "iu");
const MORNING_AFTER =
  /^\s*(?:am |in the |du |'?s )?(?:morgen|früh|vormittag|morning|ochtend|matin)/i;

const IDEALLY = W.IDEALLY.replaceAll(" ", "\\P{L}+");
const IDEALLY_BEFORE = new RegExp(`(?<!\\p{L})(?:${IDEALLY})(?:\\P{L}+\\p{L}+){0,2}\\P{L}*$`, "iu");
const IDEALLY_AFTER = new RegExp(`^\\P{L}*(?:${IDEALLY})(?!\\p{L})\\P{L}*$`, "iu");
/** "ideally under €15", "unter 15 Euro, wenn möglich" (at the end: else it is about what follows). */
const ideally = (before: string, after: string) =>
  IDEALLY_BEFORE.test(before) || IDEALLY_AFTER.test(after) ? { optional: true } : {};

function takePrice(text: string): { rest: string; max?: number; optional?: boolean } {
  const m = PRICE.exec(text);
  const amount = m?.[1] ?? m?.[2] ?? m?.[3];
  if (!m || !amount) return { rest: text };
  return {
    rest: text.replace(m[0], " "),
    max: Number(amount.replace(",", ".")),
    ...ideally(text.slice(0, m.index), text.slice(m.index + m[0].length)),
  };
}

interface TakenClock {
  rest: string;
  at?: string;
  until?: string;
  /** A second hour, for something else. */
  more?: string[];
  optional?: boolean;
}
/** "7:00 to 9:30" */
const TO = /^\s*(?:to|und|and|en|et|à|-|–)\s*$/i;

function takeClock(text: string): TakenClock {
  const out: TakenClock = { rest: text };
  const bare = BARE.exec(text);
  if (bare && !text.match(CLOCK) && (LATE.test(text) || EARLY.test(text))) {
    const h = LATE.test(text) ? lateHour(Number(bare[2]), NIGHT.test(text)) : Number(bare[2]);
    const clock = `${String(h % 24).padStart(2, "0")}:00`;
    return {
      rest: text.replace(bare[0], " "),
      [UNTIL.test(bare[1] ?? "") ? "until" : "at"]: clock,
      ...ideally(text.slice(0, bare.index), text.slice(bare.index + bare[0].length)),
    };
  }
  /** "tonight from 8:00 to 9:30": the second one is as late as the first. */
  let evening: number | undefined;
  let end = 0;
  for (const m of text.matchAll(CLOCK)) {
    let h = Number(m[1] ?? m[4]);
    const unit = (m[3] ?? "").toLowerCase().replace(/\./g, "");
    if (unit === "pm" && h < 12) h += 12;
    if (unit === "am" && h === 12) h = 0;
    const before = text.slice(0, m.index);
    const lead = UNTIL.exec(before) ?? FILLER.exec(before);
    const after = text.slice(m.index + m[0].length);
    const span = evening !== undefined && /^\P{L}*(?:\p{L}+\P{L}*)?$/u.test(before.slice(evening));
    const late = (EVENING_BEFORE.exec(before.slice(0, lead?.index)) ??
      EVENING_AFTER.exec(after))?.[1];
    if (!/^[ap]m$/.test(unit) && !MORNING_AFTER.test(after) && (late || span)) {
      h = lateHour(h, NIGHT.test(late ?? ""));
      evening = m.index + m[0].length;
    }
    const clock = `${String(h % 24).padStart(2, "0")}:${m[2] ?? m[5] ?? "00"}`;
    if (UNTIL.test(before) || (out.at && TO.test(before.slice(end)))) out.until = clock;
    else if (out.at) out.more = [...(out.more ?? []), m[0].trim()];
    else out.at = clock;
    Object.assign(out, ideally(before, after));
    end = m.index + m[0].length;
    out.rest = out.rest.replace(`${lead?.[0] ?? ""}${m[0]}`, " ");
  }
  return out;
}

const tokensOf = (text: string): Token[] =>
  // "d'Ulm", "children's" and "Neu-Ulm" are two words, written together again in a name
  [...text.matchAll(/([-'’](?=[\p{L}\p{N}]))?([\p{L}\p{N}]+)/gu)]
    .map(({ 1: joint, 2: raw = "", index }, i) => ({
      raw,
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
    .filter((w) => /(tag|day|dag|abend)$/.test(w))
    .join("|")})(morgen|fruh|vormittag|mittag|nachmittag|abend|nacht|ochtend|middag|avond)$`,
);
/** "Sonntagmorgen" is two words, and its morning isn't "tomorrow". */
function unglue(t: Token): Token[] {
  const m = GLUED.exec(t.text);
  if (!m) return [t];
  const part = m[2] === "morgen" ? "morgens" : m[2];
  return [m[1], part].map((w) => ({
    raw: w as string,
    text: w as string,
    capital: false,
    joint: " ",
  }));
}

interface Piece {
  words: Token[];
  meanings: Meaning[];
}

const AT = /^(am|an|der|im|vom|zum)$/;
/** The longest known phrase first, from left to right. */
function pieces(tokens: Token[]): Piece[] {
  const out: Piece[] = [];
  for (let i = 0; i < tokens.length; ) {
    let n = Math.min(longest, tokens.length - i);
    let found: Meaning[] | undefined;
    for (; n > 0; n--) {
      found = meaningsOf(tokens.slice(i, i + n).map((t) => t.text));
      if (found) break;
    }
    // "am See", "an der Oder": not the English "see" and not "or"
    const first = tokens[i] as Token;
    // ("am Starnberger See", "am Großen Plöner See")
    const at = tokens.slice(0, i).findLast((t) => !(t.capital && /e[rn]$/i.test(t.raw)));
    if (first.capital && /^(see|oder)$/.test(first.text) && AT.test(at?.text ?? ""))
      [found, n] = [undefined, 1];
    const size = Math.max(1, n);
    out.push({ words: tokens.slice(i, i + size), meanings: found ?? [] });
    i += size;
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
    "gate|river|harbour|gare|ville|vieille|vieux|centraal|centrum|oude|stad|noord|zuid|oost|" +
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
    if (speaks(q) || has(q, "ideally") || has(q, "between")) return j;
    const word = q.words[0] as Token;
    const after = parts[j + 1];
    const small =
      // ("Marne La Vallée", but "Lyon. La terrasse")
      (has(q, "stop") && !(OPENS_NAME.test(word.raw) && after && isName(after))) ||
      has(q, "loc") ||
      has(q, "beside") ||
      VIA.has(word.text);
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

const ARTICLE =
  /^(a|an|any|the|another|ein(e[rnms]?)?|der|die|das|den|zu|zum|noch|weitere[rs]?|so|too|een|de|het|une?|le|la|les|des|du)$/;
/** Their opposite isn't what "no …" asks for: "no reservation" means one needs none. */
const NEVER_NOT = new Set<TraitId>([
  "reservation",
  "free",
  "wheelchair",
  "wheelchairToilet",
  "indoor",
]);
const AND = /^(und|and|en|et|oder|or|of|ou)$/;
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
) {
  const stop: AskStop = { find: [], traits: [], nearby: [] };
  const time: Partial<AskTime> = {};
  let open = false;
  let sort: AskQuery["sort"];
  let than: AskQuery["than"];
  /** Some of the time is a must. */
  let firm = false;
  /** Marks the wish read last as one that isn't a must. */
  let ease: (() => void) | undefined;
  /** What the traits go to: the place itself, or the one close by. */
  let target: Pick<AskStop, "find" | "traits"> = stop;
  let optional = false;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i] as Piece;
    const next = parts[i + 1];
    const kindNext = (() => {
      // "near a café": articles in between
      for (let j = i + 1; j < parts.length && j <= i + 3; j++) {
        const q = parts[j] as Piece;
        if (has(q, "kind")) return j;
        if (!has(q, "stop")) return undefined;
      }
      return undefined;
    })();
    const word = p.words.map((t) => t.text).join(" ");
    // "not a chain", "but no pizzeria"
    if (has(p, "not")) {
      let j = i + 1;
      while (j < parts.length && j <= i + 3 && ARTICLE.test(parts[j]?.words[0]?.text ?? "")) j++;
      const q = parts[j];
      const [trait, kind, cuisine] = [has(q, "trait"), has(q, "kind"), has(q, "cuisine")];
      const brand = brandAt(parts, j, lexicon);
      const not = stop.not ?? {};
      if (trait && !NEVER_NOT.has(trait.id) && !target.traits.some((t) => t.id === trait.id))
        target.traits.push({ id: trait.id, not: true, ...(optional ? { optional } : {}) });
      else if (cuisine) stop.not = { ...not, cuisine: [...(not.cuisine ?? []), ...cuisine.values] };
      else if (kind && !trait) stop.not = { ...not, find: [...(not.find ?? []), ...kind.find] };
      else if (brand) stop.not = { ...not, names: [...(not.names ?? []), brand.name] };
      else {
        left.push(rawOf([p]));
        continue;
      }
      i = brand && !trait && !cuisine && !kind ? j + brand.size - 1 : j;
      continue;
    }
    if (has(p, "closer") && goesOn) {
      than = "closer";
      continue;
    }
    if (has(p, "cheaper") && goesOn) {
      than = "cheaper";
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
    // ("Burger King", though "burger" means something too)
    const chain = p.words[0]?.capital && !stop.name ? brandAt(parts, i, lexicon) : undefined;
    if (chain && chain.size > 1) {
      stop.name = chain.name;
      if (!stop.find.length || stop.find.some((f) => chain.find.includes(f)))
        stop.find = chain.find;
      i += chain.size - 1;
      continue;
    }
    // two things close to each other: "playground near a café", "Café mit Spielplatz"
    if ((stop.find.length || goesOn) && has(p, "beside") && kindNext !== undefined) {
      const kind = has(parts[kindNext], "kind") as { find: string[] };
      const nearby: AskNearby = { find: kind.find, traits: [], withinM: 300 };
      stop.nearby.push(nearby);
      target = nearby;
      i = kindNext;
      // "… in der Nähe" right behind it belongs to it
      if (has(parts[i + 1], "nearMe")) i++;
      continue;
    }
    if (has(p, "route")) {
      const name = parts.slice(i + 1, i + 1 + nameLength(parts.slice(i + 1)));
      if (!name.length) left.push(word);
      // "in Ulm auf dem Weg nach …": both can't be looked at
      if (where.is?.kind === "place") left.push(where.is.text);
      where.is = { kind: "route", to: rawOf(name) };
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
      if (ease && (!next || AND.test(next.words[0]?.text ?? ""))) ease();
      else optional = true;
      continue;
    }
    const trait = has(p, "trait");
    const kind = has(p, "kind");
    // "mit Klo in der Nähe": not in it but close by
    if (trait?.id === "toilets" && stop.find.length && has(next, "nearMe")) {
      stop.nearby.push({ find: ["amenity=toilets"], traits: [], withinM: 300 });
      i++;
      continue;
    }
    // "Kaffee und Kuchen" after a place was named is what it should have
    if (kind && !stop.find.length) {
      stop.find = kind.find;
      continue;
    }
    if (trait) {
      // (a dog is brought along, not taken away: "meinen Hund mitnehmen")
      const dog = trait.id === "takeaway" && target.traits.some((t) => t.id === "dogs");
      if (!dog && !target.traits.some((t) => t.id === trait.id)) {
        const wish: AskTrait = { id: trait.id, ...(optional ? { optional } : {}) };
        target.traits.push(wish);
        ease = () => {
          wish.optional = true;
        };
      }
      continue;
    }
    if (kind) {
      // "Bäcker oder Café", "playground near a café or a bakery"
      const said = parts.slice(0, i).findLast((q) => !/^(ein|a|an|une?|een)/.test(rawOf([q])));
      if (/^(oder|or|of|ou)$/.test(said?.words[0]?.text ?? ""))
        target.find = [...new Set([...target.find, ...kind.find])];
      // "essen beim Italiener", "ein Ausflug ins Museum": the second one says it better
      else if (VAGUE.has(stop.find.join())) stop.find = kind.find;
      else if (kind.find.some((f) => stop.find.includes(f))) continue;
      else if (!VAGUE.has(kind.find.join())) left.push(word);
      continue;
    }
    const cuisine = has(p, "cuisine");
    if (cuisine) {
      stop.cuisine = cuisine.values;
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
      if (time.day && day.day === "tomorrow") time.at ??= "09:00";
      else time.day = day.day;
      continue;
    }
    const part = has(p, "part");
    if (part) {
      time.at ??= part.at;
      if (part.today) time.day = "today";
      open = true;
      continue;
    }
    if (has(p, "warm")) {
      time.kitchen = true;
      continue;
    }
    if (has(p, "now")) {
      time.day = "today";
      time.at = "now";
      continue;
    }
    if (has(p, "nearest")) {
      sort = "distance";
      where.is ??= { kind: "me" };
      continue;
    }
    if (has(p, "cheapest")) {
      sort = "price";
      continue;
    }
    // "in Ulm", "am Münster": a name follows (known words are none, "in the evening")
    // ("à" is one, the English "a" isn't)
    const bare = /^(in|near|nahe|bei|around|à|rond|bij|dans|vlakbij)$/i.test(rawOf([p]));
    if (
      has(p, "loc") &&
      p.words[0]?.raw !== "a" &&
      next &&
      (!speaks(next) || (bare && isTown(next, parts[i + 2])))
    ) {
      // "in der Friedrichsau", but "in Den Haag"
      const rest = parts.slice(i + 1);
      const articles = Math.max(
        0,
        rest.findIndex(
          (q) => !has(q, "stop") || q.words[0]?.capital || /['’]/.test(q.words[0]?.joint ?? ""),
        ),
      );
      const from = rest.slice(articles);
      // (a dish's word in a place's name, "Alte Fischerei", has a capital in front of it)
      const name = lexicon.isDish(from[0]?.words[0]?.text ?? "")
        ? []
        : from.slice(0, nameLength(from));
      // (not "in 10 Minuten", but "in 89073 Ulm")
      const known = name.every((n) => n.meanings.length) && !(bare && isTown(name[0], name[1]));
      if (!known && /^(['’]?\p{L}|\d{4,5} \p{L})/u.test(rawOf(name))) {
        // "am See | in Konstanz": there are many
        if (name[0]?.words[0]?.raw === "See" && (!name[1] || has(name[1], "loc"))) {
          left.push("See");
          i += articles + 1;
          continue;
        }
        // one place only: what else is named wasn't understood
        if (where.is && where.is.kind !== "me") left.push(rawOf(name));
        else where.is = { kind: "place", text: rawOf(name) };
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
      i += brand.size - 1;
      continue;
    }
    // "Zahnarzt Augsburg", "cinema hasselt", "bioscoop den haag": people leave out the "in"
    const article = has(p, "stop") && next && !next.meanings.length;
    const town =
      !where.is || where.is.kind === "me" ? townAt(parts, i, lexicon, article ? 2 : 1) : 0;
    if (town && (article || (!p.meanings.length && !lexicon.isDish(word)))) {
      where.is = { kind: "place", text: rawOf(parts.slice(i, i + town)) };
      i += town - 1;
      continue;
    }
    if (has(p, "stop") || has(p, "loc") || has(p, "beside") || has(p, "then")) continue;
    if (!p.meanings.length && lexicon.isDish(word)) {
      stop.dish = [...(stop.dish ?? []), rawOf([p])];
      continue;
    }
    left.push(rawOf([p]));
  }
  // "Sonntag" alone says when, "offen" alone says now
  if (time.day || time.at || time.kitchen || open)
    stop.time = {
      day: time.day ?? "today",
      ...(time.at ? { at: time.at } : !time.day ? { at: "now" } : {}),
      ...(time.kitchen ? { kitchen: true } : {}),
      ...(firm ? {} : { optional: true }),
    };
  const aboutFood =
    stop.cuisine || stop.dish || time.kitchen || stop.traits.some((t) => FOOD_TRAITS.has(t.id));
  if (!stop.find.length && aboutFood) stop.find = W.EATING;
  // "rollstuhlgerechte Toilette" and nothing else: the toilet is what is looked for
  const toilet = stop.traits.findIndex((t) => t.id === "wheelchairToilet");
  if (!stop.find.length && toilet >= 0) {
    stop.find = ["amenity=toilets"];
    stop.traits[toilet] = { id: "wheelchair" };
  }
  return { stop, sort, than };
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
    const more = parts.some((q) => has(q, "kind") || has(q, "trait"));
    if (size === 1 && !capital && more) continue;
    return { ...brand, size };
  }
  return undefined;
}

const VAGUE = new Set([W.EATING.join(), W.TRIP[0]]);
const isFood = (stop: AskStop) => stop.find.some((f) => W.EATING.includes(f));

export function parseRules(question: string, previous?: AskQuery, lexicon?: Lexicon): RulesResult {
  const words = lexicon ?? { isDish: () => false };
  const left: string[] = [];
  const price = takePrice(question.slice(0, 500));
  const back = takeBack(price.rest);
  const way = takeReach(back.rest);
  const clock = takeClock(way.rest);
  left.push(...(clock.more ?? []));
  const all = pieces(tokensOf(clock.rest));
  // one stop after the other: "Frühstück, dann Museum"
  const groups: Piece[][] = [[]];
  for (const p of all) {
    if (has(p, "then") && (groups.at(-1) as Piece[]).some(speaks)) groups.push([]);
    else (groups.at(-1) as Piece[]).push(p);
  }
  const where: { is?: AskWhere } = {};
  let sort: AskQuery["sort"];
  let than: AskQuery["than"];
  // "a day out by train": how far, nobody said
  if (way.mode && !way.minutes && all.some((p) => has(p, "trip"))) way.minutes = 120;
  const reach: { from?: string } | undefined = way.minutes ? {} : undefined;
  // (a talk goes on without an "and" too: "something closer")
  const comparing = all.some((p) => has(p, "closer") || has(p, "cheaper"));
  const more = !!previous && (comparing || !startsAnew(all));
  /** The places of later stops: each holds until the next one. */
  const later: AskWhere[] = [];
  const stops = groups.map((g, i) => {
    const own: { is?: AskWhere } = {};
    const read = readStop(g, words, own, left, more, reach);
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
  if (back.back && where.is?.kind !== "reach") left.push(back.words ?? back.back);
  const [first] = stops as [AskStop, ...AskStop[]];
  if (clock.at || clock.until) {
    const { at, ...rest } = first.time ?? { day: "today" as const };
    // "Sonntag früh um 8": the clock says it better
    first.time = {
      ...rest,
      ...(clock.at ? { at: clock.at } : at && at !== "now" && !clock.until ? { at } : {}),
      ...(clock.optional && !first.time?.day ? { optional: true } : {}),
      ...(clock.until ? { until: clock.until } : {}),
    };
  }
  if (price.max !== undefined) {
    const text = ` ${foldWords(clock.rest).join(" ")} `;
    const named = W.PRICED.find(([, p]) =>
      p.split("|").some((w) => text.includes(` ${foldWords(w).join(" ")} `)),
    )?.[0];
    const of: AskPrice["of"] =
      named === "coffee" && first.traits.every((t) => t.id === "cake")
        ? "coffee"
        : named === "entry" || (first.find.length && !isFood(first))
          ? "entry"
          : "main";
    first.price = { max: price.max, of, ...(price.optional ? { optional: true } : {}) };
    if (!first.find.length) first.find = W.EATING;
  }
  // the day holds for the whole outing
  for (const s of stops.slice(1)) if (!s.time && first.time) s.time = { day: first.time.day };

  const goesOn = !!previous && stops.length === 1 && (!first.find.length || more);
  if (goesOn && previous)
    return bounded(question, merge(previous, first, where.is, { sort, than }, left), left);
  if (stops.some((s) => !s.find.length)) return { left: left.length ? left : [question] };
  const query: AskQuery = {
    stops,
    where: where.is ?? { kind: "map" },
    ...(sort ? { sort } : {}),
    ...(back.back && where.is?.kind === "reach" ? { back: back.back } : {}),
    notUnderstood: left,
  };
  return bounded(question, query, left);
}

/** A query may only be so big; what doesn't fit in counts as not understood, it isn't dropped. */
function bounded(question: string, query: AskQuery, left: string[]): RulesResult {
  const { query: small, whole } = fitting(query);
  const rest = whole ? left : [...left, question];
  const notUnderstood = shorten(whole ? small.notUnderstood : [...small.notUnderstood, question]);
  const read = readQuery({ ...small, notUnderstood });
  return read ? { query: read, left: rest } : { left: [question] };
}

/** false: it begins like the second half of a talk ("und …", "what about …"). */
function startsAnew(all: Piece[]): boolean {
  const words = all.flatMap((p) => p.words.map((t) => t.text));
  return ![1, 2, 3].some((n) => GO_ON.has(words.slice(0, n).join(" ")));
}

/** The earlier query with what the new words change. */
function merge(
  previous: AskQuery,
  more: AskStop,
  where: AskWhere | undefined,
  { sort, than }: Pick<AskQuery, "sort" | "than">,
  left: string[],
): AskQuery {
  // (what was cheaper or closer then is in the earlier answer)
  const { than: _then, ...before } = previous;
  const at = previous.stops.length - 1;
  const old = previous.stops[at] as AskStop;
  const same = !more.find.length || more.find.join() === W.EATING.join();
  const stop: AskStop = {
    ...old,
    ...(same ? {} : { find: more.find }),
    ...(more.cuisine ? { cuisine: more.cuisine } : {}),
    ...(more.dish ? { dish: more.dish } : {}),
    ...(more.price ? { price: more.price } : {}),
    ...(more.time
      ? { time: { ...(more.time.day === old.time?.day ? old.time : {}), ...more.time } }
      : {}),
    ...(more.name ? { name: more.name, find: more.find } : {}),
    ...(more.not ? { not: { ...old.not, ...more.not } } : {}),
    traits: [...old.traits.filter((t) => !more.traits.some((m) => m.id === t.id)), ...more.traits],
    nearby: [...old.nearby, ...more.nearby],
  };
  return {
    ...before,
    stops: previous.stops.map((s, i) => (i === at ? stop : s)),
    where: where ?? previous.where,
    ...(sort ? { sort } : {}),
    ...(than ? { than } : {}),
    notUnderstood: [...new Set([...previous.notUnderstood, ...left])],
  };
}

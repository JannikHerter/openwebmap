import type { CategoryId } from "../state.tsx";
import { CATEGORY_TERMS } from "../ui/categories.ts";

/**
 * Query understanding: "pizza near me", "Apotheke mit Notdienst", "vegan restaurant open now",
 * "café met terras in Utrecht" → a nearby category, filters on its places' OSM tags and where
 * to look. Everything else falls back to the normal search. Rule-based, in the browser: the
 * word lists below in English, German, Dutch and French, no model and no request
 * (docs/research/2026-12-natural-language-search.md). Pure, unit-tested; the Android app's
 * core/model/QueryIntent.kt follows it word for word.
 */

/** Filters on a place's OSM tags (the search index has them in `extra`). */
export type FilterId =
  | "open"
  | "allDay"
  | "vegan"
  | "vegetarian"
  | "glutenFree"
  | "outdoor"
  | "wheelchair"
  | "takeaway"
  | "delivery"
  | "wifi"
  | "cards";

/** Words we understand but OpenStreetMap has no data for: said so instead of ignored silently. */
export type NoteId = "price" | "rating" | "duty";

export type CuisineId =
  | "pizza"
  | "italian"
  | "chinese"
  | "japanese"
  | "sushi"
  | "indian"
  | "thai"
  | "vietnamese"
  | "turkish"
  | "kebab"
  | "greek"
  | "mexican"
  | "burger"
  | "asian"
  | "french"
  | "spanish"
  | "german"
  | "korean"
  | "lebanese"
  | "seafood"
  | "steak_house";

export interface QueryIntent {
  /** Usually one; "Bäckerei oder Café" asks for two. */
  categories: CategoryId[];
  cuisine?: CuisineId;
  filters: FilterId[];
  /** "near me", "in der Nähe": around the user rather than the map. */
  nearMe: boolean;
  /** "nearest", "nächste": the list nearest first, not notable places first. */
  nearest?: true;
  /** "in Köln", "bij het Vondelpark": a place to look around, as typed. */
  location?: string;
  notes: NoteId[];
}

export interface ParsedQuery {
  /** Only when the whole query was understood and names a category. */
  intent?: QueryIntent;
  /**
   * What to send to the name search: the words naming the thing ("pizza" for "pizza near me"),
   * or without an intent the query without a trailing "near me" / "open now" ("Ikea in der
   * Nähe" → "Ikea").
   */
  searchText: string;
}

/** OSM `cuisine` values of each cuisine, and how places serving it tend to be named. */
export const CUISINES: Record<CuisineId, { values: string[]; names: string[] }> = {
  pizza: { values: ["pizza"], names: ["pizza", "pizzeria"] },
  italian: {
    values: ["italian", "pizza", "italian_pizza"],
    names: ["pizzeria", "trattoria", "osteria", "ristorante"],
  },
  chinese: { values: ["chinese", "cantonese", "sichuan"], names: ["china"] },
  japanese: { values: ["japanese", "sushi", "ramen"], names: ["sushi", "ramen"] },
  sushi: { values: ["sushi"], names: ["sushi"] },
  indian: { values: ["indian"], names: ["india"] },
  thai: { values: ["thai"], names: ["thai"] },
  vietnamese: { values: ["vietnamese"], names: ["vietnam"] },
  turkish: { values: ["turkish", "kebab"], names: [] },
  kebab: {
    values: ["kebab", "doner", "shawarma"],
    names: ["kebab", "kebap", "döner", "doner", "shoarma"],
  },
  greek: { values: ["greek"], names: ["gyros", "taverna"] },
  mexican: {
    values: ["mexican", "tex-mex", "burrito", "tacos"],
    names: ["taco", "tacos", "burrito"],
  },
  burger: { values: ["burger"], names: ["burger"] },
  asian: {
    values: ["asian", "chinese", "japanese", "thai", "vietnamese", "korean", "sushi"],
    names: ["asia", "wok"],
  },
  french: { values: ["french"], names: ["brasserie"] },
  spanish: { values: ["spanish", "tapas"], names: ["tapas", "bodega"] },
  german: { values: ["german", "regional"], names: [] },
  korean: { values: ["korean"], names: [] },
  lebanese: { values: ["lebanese"], names: [] },
  seafood: { values: ["seafood", "fish", "fish_and_chips"], names: ["fisch", "vis"] },
  steak_house: { values: ["steak_house"], names: ["steak"] },
};

type Meaning =
  | { kind: "category"; id: CategoryId }
  | { kind: "cuisine"; id: CuisineId }
  | { kind: "filter"; id: FilterId; note?: NoteId }
  | { kind: "near"; nearest?: true }
  /** A preposition before a place ("in", "bei", "près de"); `near`: alone it means near me. */
  | { kind: "loc"; near?: boolean }
  | { kind: "note"; id: NoteId }
  | { kind: "stop" };

const FILTER_WORDS: Record<FilterId, string[]> = {
  open: [
    "open",
    "open now",
    "now open",
    "opened",
    "currently open",
    "still open",
    "geoffnet",
    "jetzt geoffnet",
    "gerade geoffnet",
    "aktuell geoffnet",
    "noch geoffnet",
    "offen",
    "jetzt offen",
    "noch offen",
    "hat offen",
    "hat jetzt offen",
    "hat geoffnet",
    "nu open",
    "open nu",
    "geopend",
    "nu geopend",
    "nog open",
    "ouvert",
    "ouverte",
    "ouverts",
    "ouvertes",
    "ouvert maintenant",
    "actuellement ouvert",
    "encore ouvert",
  ],
  allDay: [
    "24/7",
    "24h",
    "24 hours",
    "open 24 hours",
    "24 stunden",
    "rund um die uhr",
    "24 uur",
    "24h/24",
    "24h sur 24",
    "24 heures sur 24",
    "open 24/7",
    "open 24h",
    "ouvert 24h/24",
    "ouverte 24h/24",
    "ouvert 24h",
    "ouverte 24h",
  ],
  vegan: ["vegan", "veganistisch", "veganistische", "vegetalien", "vegetalienne", "vegane"],
  vegetarian: [
    "vegetarian",
    "veggie",
    "vegetarisch",
    "vegetarische",
    "vegetarier",
    "vegetarien",
    "vegetarienne",
  ],
  glutenFree: ["gluten free", "glutenfree", "glutenfrei", "glutenvrij", "sans gluten"],
  outdoor: [
    "terrace",
    "terraces",
    "patio",
    "outdoor seating",
    "outside seating",
    "seating outside",
    "outdoor",
    "terrasse",
    "terrassen",
    "draussen",
    "draussen sitzen",
    "aussenplatze",
    "aussenbereich",
    "im freien",
    "terras",
    "terrasje",
    "buiten zitten",
    "en terrasse",
    "terrasses",
    "en plein air",
  ],
  wheelchair: [
    "wheelchair",
    "wheelchair accessible",
    "wheelchair access",
    "step free access",
    "accessible",
    "step free",
    "barrier free",
    "rollstuhl",
    "rollstuhlgerecht",
    "rollstuhlgerechte",
    "rollstuhlfreundlich",
    "barrierefrei",
    "barrierefreie",
    "barrierefreies",
    "rolstoel",
    "rolstoeltoegankelijk",
    "rolstoeltoegankelijke",
    "toegankelijk",
    "toegankelijke",
    "drempelvrij",
    "fauteuil roulant",
    "pmr",
    "accessible en fauteuil",
  ],
  takeaway: [
    "takeaway",
    "take away",
    "takeout",
    "take out",
    "to go",
    "zum mitnehmen",
    "mitnehmen",
    "afhaal",
    "afhalen",
    "meenemen",
    "a emporter",
    "emporter",
  ],
  delivery: [
    "delivery",
    "delivers",
    "lieferung",
    "liefert",
    "lieferdienst",
    "lieferservice",
    "bringdienst",
    "bezorging",
    "bezorgen",
    "bezorgt",
    "livraison",
  ],
  wifi: ["wifi", "wi fi", "wlan", "wireless", "free wifi", "gratis wifi", "kostenloses wlan"],
  cards: [
    "card payment",
    "credit card",
    "credit cards",
    "contactless",
    "kartenzahlung",
    "ec karte",
    "kreditkarte",
    "pinnen",
    "pinnen mogelijk",
    "creditcard",
    "contactloos",
    "carte bancaire",
    "carte bleue",
    "sans contact",
  ],
};

/** German, Dutch and French adjectives end in -e, -es, -en, -er …: stems match those. */
const FILTER_STEMS: Array<[string, FilterId]> = [
  ["vegan", "vegan"],
  ["vegetari", "vegetarian"],
  ["glutenfrei", "glutenFree"],
  ["glutenvrij", "glutenFree"],
  ["rollstuhlgerecht", "wheelchair"],
  ["barrierefrei", "wheelchair"],
];

const CUISINE_WORDS: Record<CuisineId, string[]> = {
  pizza: ["pizza", "pizzas", "pizzen", "pizzeria", "pizzerias", "pizzeria's", "pizzerien"],
  italian: ["italian", "italien", "italienne", "italiens", "italiaans", "italiaanse"],
  chinese: ["chinese", "chinees", "chinois", "chinoise", "china restaurant", "chinarestaurant"],
  japanese: ["japanese", "japans", "japanse", "japonais", "japonaise"],
  sushi: ["sushi"],
  indian: ["indian", "indisch", "indiaas", "indiase", "indien", "indienne"],
  thai: ["thai", "thais", "thaise", "thailandais", "thailandaise"],
  vietnamese: ["vietnamese", "vietnamees", "vietnamien", "vietnamienne"],
  turkish: ["turkish", "turks", "turkse", "turc", "turque"],
  kebab: [
    "kebab",
    "kebabs",
    "kebap",
    "doner",
    "doener",
    "doner kebab",
    "durum",
    "shoarma",
    "shawarma",
  ],
  greek: ["greek", "grieks", "griekse", "grec", "grecque", "gyros"],
  mexican: ["mexican", "mexicaans", "mexicaanse", "mexicain", "mexicaine", "tacos", "burrito"],
  burger: ["burger", "burgers", "hamburger", "hamburgers"],
  asian: ["asian", "aziatisch", "aziatische", "asiatique", "asia"],
  french: ["french", "frans", "franse", "francais", "francaise"],
  spanish: ["spanish", "spaans", "spaanse", "espagnol", "espagnole", "tapas"],
  german: ["german", "duits", "duitse", "allemand", "allemande"],
  korean: ["korean", "koreaans", "koreaanse", "coreen", "coreenne"],
  lebanese: ["lebanese", "libanees", "libanese", "libanais", "libanaise"],
  seafood: ["seafood", "fish restaurant", "fischrestaurant", "visrestaurant", "fruits de mer"],
  steak_house: ["steakhouse", "steak house", "steakhaus", "steak"],
};

const CUISINE_STEMS: Array<[string, CuisineId]> = [
  ["italienisch", "italian"],
  ["chinesisch", "chinese"],
  ["japanisch", "japanese"],
  ["indisch", "indian"],
  ["thailandisch", "thai"],
  ["vietnamesisch", "vietnamese"],
  ["turkisch", "turkish"],
  ["griechisch", "greek"],
  ["mexikanisch", "mexican"],
  ["asiatisch", "asian"],
  ["franzosisch", "french"],
  ["spanisch", "spanish"],
  ["koreanisch", "korean"],
  ["libanesisch", "lebanese"],
];

/** Near me, and nearest first. */
const NEAREST_WORDS = [
  "nearest",
  "closest",
  "nachste",
  "nachster",
  "nachstes",
  "nachsten",
  "nachstgelegene",
  "dichtstbijzijnde",
  "le plus proche",
  "la plus proche",
  "les plus proches",
];

const NEAR_WORDS = [
  "near me",
  "nearby",
  "near here",
  "around me",
  "around here",
  "close by",
  "close to me",
  "in the area",
  "here",
  "in der nahe",
  "in meiner nahe",
  "ganz in der nahe",
  "hier in der nahe",
  "in der umgebung",
  "um mich herum",
  "hier",
  "in de buurt",
  "bij mij in de buurt",
  "hier in de buurt",
  "in mijn buurt",
  "a proximite",
  "pres de moi",
  "pres d'ici",
  "autour de moi",
  "ici",
  "dans le coin",
];

/** Before a place: "pizza in Köln", "Apotheke bei Kölner Dom", "café près de la gare". */
const LOC_WORDS = [
  // not "am", "im", "an", "zum", "at", "au" …: "Hotel am Dom", "Café im Park" are names
  "in",
  "near",
  "around",
  "close to",
  "next to",
  "bei",
  "nahe",
  "nahe bei",
  "in der nahe von",
  "in der nahe vom",
  "rund um",
  "bij",
  "nabij",
  "rondom",
  "in de buurt van",
  "vlakbij",
  "dichtbij",
  "a",
  "dans",
  "pres de",
  "pres du",
  "pres des",
  "a proximite de",
  "a proximite du",
  "autour de",
  "autour du",
  "a cote de",
  "a cote du",
];
/** Alone (at the end) these mean "near me": "pizza near", "Apotheke nahe", "terras dichtbij". */
const LOC_ALSO_NEAR = new Set(["near", "nahe", "vlakbij", "dichtbij", "around"]);

const NOTE_WORDS: Record<NoteId, string[]> = {
  price: [
    "cheap",
    "inexpensive",
    "affordable",
    "budget",
    "low cost",
    "expensive",
    "fancy",
    "upscale",
    "billig",
    "billige",
    "billiges",
    "gunstig",
    "gunstige",
    "gunstiges",
    "preiswert",
    "preiswerte",
    "teuer",
    "goedkoop",
    "goedkope",
    "voordelig",
    "duur",
    "dure",
    "pas cher",
    "pas chere",
    "bon marche",
    "cher",
    "chere",
  ],
  rating: [
    "best",
    "top",
    "top rated",
    "highly rated",
    "beste",
    "bester",
    "bestes",
    "besten",
    "meilleur",
    "meilleure",
    "meilleurs",
    "meilleures",
  ],
  duty: [],
};

/** Emergency duty (Notdienst): only open pharmacies can be shown, rosters aren't open data. */
const DUTY_WORDS = [
  "notdienst",
  "mit notdienst",
  "im notdienst",
  "notdienstapotheke",
  "notapotheke",
  "dienstbereit",
  // not "emergency", "on call": a hospital, a doctor, rather than a pharmacy
  "on duty",
  "van dienst",
  "dienstdoende",
  "wachtdienst",
  "de garde",
];

const STOP_WORDS = [
  // English
  "a",
  "an",
  "the",
  "some",
  "any",
  "with",
  "for",
  "find",
  "show",
  "me",
  "where",
  "is",
  "are",
  "there",
  "place",
  "places",
  "spot",
  "good",
  "nice",
  "or",
  "and",
  "that",
  "which",
  "now",
  // German
  "ein",
  "eine",
  "einen",
  "einer",
  "der",
  "die",
  "das",
  "den",
  "dem",
  "mit",
  "fur",
  "wo",
  "gibt",
  "es",
  "ist",
  "finde",
  "zeige",
  "suche",
  "mir",
  "gut",
  "gute",
  "guter",
  "gutes",
  "guten",
  "lecker",
  "leckere",
  "leckeres",
  "oder",
  "und",
  "jetzt",
  "gerade",
  // Dutch
  "een",
  "de",
  "het",
  "met",
  "voor",
  "waar",
  "zoek",
  "vind",
  "goed",
  "goede",
  "lekker",
  "lekkere",
  "of",
  "nu",
  // French
  "un",
  "une",
  "des",
  "le",
  "la",
  "les",
  "l",
  "du",
  "avec",
  "pour",
  "ou",
  "trouver",
  "cherche",
  "bon",
  "bonne",
  "bons",
  "bonnes",
  "et",
  "maintenant",
];

/** Normalized phrase (words joined by one space) → meaning; longer phrases win. */
const PHRASES = new Map<string, Meaning>();
const STEMS: Array<[string, Meaning]> = [
  ...FILTER_STEMS.map(([s, id]): [string, Meaning] => [s, { kind: "filter", id }]),
  ...CUISINE_STEMS.map(([s, id]): [string, Meaning] => [s, { kind: "cuisine", id }]),
];

// the first meaning wins: specific lists before the generic ones
const add = (words: string[], m: Meaning) => {
  for (const w of words) {
    const key = normalize(w);
    if (!PHRASES.has(key)) PHRASES.set(key, m);
  }
};

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[-–]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

add(DUTY_WORDS, { kind: "filter", id: "open", note: "duty" });
add(NEAREST_WORDS, { kind: "near", nearest: true });
add(NEAR_WORDS, { kind: "near" });
for (const [id, words] of Object.entries(FILTER_WORDS) as Array<[FilterId, string[]]>)
  add(words, { kind: "filter", id });
for (const [id, words] of Object.entries(CUISINE_WORDS) as Array<[CuisineId, string[]]>)
  add(words, { kind: "cuisine", id });
for (const [id, words] of Object.entries(CATEGORY_TERMS) as Array<[CategoryId, string[]]>)
  add(words, { kind: "category", id });
for (const [id, words] of Object.entries(NOTE_WORDS) as Array<[NoteId, string[]]>)
  add(words, { kind: "note", id });
for (const w of LOC_WORDS) add([w], { kind: "loc", near: LOC_ALSO_NEAR.has(w) });
add(STOP_WORDS, { kind: "stop" });
/** Words of the longest phrase ("bij mij in de buurt"). */
const MAX_WORDS = Math.max(...[...PHRASES.keys()].map((k) => k.split(" ").length));

interface Token {
  /** Normalized, without punctuation around it. */
  norm: string;
  /** As typed, in lower case. */
  raw: string;
  start: number;
  end: number;
}

/** Words of the query with their place in it, so parts of it can be cut out as typed. */
function tokenize(query: string): Token[] {
  const out: Token[] = [];
  for (const m of query.matchAll(/[^\s,;!?()–-]+/g)) {
    const norm = normalize(m[0]).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (norm)
      out.push({ norm, raw: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
  }
  return out;
}

interface Item {
  from: number;
  to: number;
  meaning?: Meaning;
}

const STOP: Meaning = { kind: "stop" };

/** Longest known phrase at each position, left to right; unknown words get no meaning. */
function scan(tokens: Token[]): Item[] {
  const items: Item[] = [];
  let i = 0;
  outer: while (i < tokens.length) {
    for (let len = Math.min(MAX_WORDS, tokens.length - i); len >= 1; len--) {
      const key = tokens
        .slice(i, i + len)
        .map((t) => t.norm)
        .join(" ");
      // the French "à" is a place's preposition ("pizza à Lyon"), the English "a" an article
      // ("café with a view"): the same once normalized
      const meaning = key === "a" && tokens[i]?.raw !== "à" ? STOP : PHRASES.get(key);
      if (meaning) {
        items.push({ from: i, to: i + len, meaning });
        i += len;
        continue outer;
      }
    }
    const word = tokens[i]?.norm ?? "";
    const stem = STEMS.find(([s]) => word.startsWith(s));
    items.push(stem ? { from: i, to: i + 1, meaning: stem[1] } : { from: i, to: i + 1 });
    i++;
  }
  return items;
}

/**
 * While typing: the last word(s) begun ("pizza near m", "café geöf", "tanks") count as the
 * phrase they begin. From 3 letters, and 5 for a category word (with 4 the town of Metz was a
 * butcher).
 */
function complete(tokens: Token[], items: Item[]): Item[] {
  const last = items[items.length - 1];
  if (!last || last.meaning) return items;
  for (let n = Math.min(3, tokens.length); n >= 1; n--) {
    const from = tokens.length - n;
    // only words not already part of a phrase before the unknown one
    const firstItem = items.findIndex((it) => it.from === from);
    if (firstItem < 0) continue;
    // after "in", "bei" … it is a place being typed ("laadpaal bij het station")
    if (items.slice(0, firstItem).some((it) => it.meaning?.kind === "loc")) break;
    const tail = tokens
      .slice(from)
      .map((t) => t.norm)
      .join(" ");
    if (tail.length < 3) continue;
    for (const [key, meaning] of PHRASES) {
      if (key.length <= tail.length || !key.startsWith(tail)) continue;
      if (meaning.kind === "stop" || meaning.kind === "loc") continue;
      if ((meaning.kind === "category" || meaning.kind === "cuisine") && tail.length < 5) continue;
      return [...items.slice(0, firstItem), { from, to: tokens.length, meaning }];
    }
  }
  return items;
}

const DIET: ReadonlySet<FilterId> = new Set(["vegan", "vegetarian", "glutenFree"]);

const related = (a: CuisineId, b: CuisineId) =>
  a === b || CUISINES[a].values.includes(b) || CUISINES[b].values.includes(a);

/** Understands a search query; see `QueryIntent`. Pure. */
export function parseQuery(query: string): ParsedQuery {
  const tokens = tokenize(query);
  const items = complete(tokens, scan(tokens));
  const text = (a: number, b: number) =>
    a < b ? query.slice(tokens[a]?.start ?? 0, tokens[b - 1]?.end ?? 0).trim() : "";
  const capitalized = (it: Item) => /^\p{Lu}/u.test(query.slice(tokens[it.from]?.start ?? 0));
  const isThing = (m: Meaning | undefined) => m?.kind === "category" || m?.kind === "cuisine";

  const categories: CategoryId[] = [];
  const filters: FilterId[] = [];
  const notes: NoteId[] = [];
  let cuisine: CuisineId | undefined;
  let nearMe = false;
  let nearest = false;
  let location: string | undefined;
  let unknown = false;
  const naming: string[] = [];

  // "vegan" alone means vegan places to eat; a cuisine is a restaurant's; "Notdienst" a pharmacy's
  const implied = (): CategoryId | undefined =>
    cuisine || filters.some((f) => DIET.has(f))
      ? "restaurant"
      : notes.includes("duty")
        ? "pharmacy"
        : undefined;

  const apply = (it: Item) => {
    const m = it.meaning;
    if (!m) return;
    if (m.kind === "category") {
      if (!categories.includes(m.id)) categories.push(m.id);
      naming.push(text(it.from, it.to));
    } else if (m.kind === "cuisine") {
      // "pizza or kebab": two cuisines can't be asked for at once, a name search instead (but
      // "italian pizza": one is a kind of the other)
      if (cuisine && !related(cuisine, m.id)) unknown = true;
      // "pizza or Italian": the wider of the two
      if (!cuisine || CUISINES[m.id].values.includes(cuisine)) cuisine = m.id;
      naming.push(text(it.from, it.to));
    } else if (m.kind === "filter") {
      if (!filters.includes(m.id)) filters.push(m.id);
      if (m.note && !notes.includes(m.note)) notes.push(m.note);
    } else if (m.kind === "note") {
      if (!notes.includes(m.id)) notes.push(m.id);
    } else if (m.kind === "near") {
      nearMe = true;
      if (m.nearest) nearest = true;
    }
  };

  for (let k = 0; k < items.length; k++) {
    const it = items[k] as Item;
    const m = it.meaning;
    if (!m) {
      unknown = true;
      continue;
    }
    if (m.kind !== "loc") {
      apply(it);
      continue;
    }
    const after = items.slice(k + 1);
    let first = 0;
    while (after[first]?.meaning?.kind === "stop" && !capitalized(after[first] as Item)) first++;
    // a word we know, written as a name right after the preposition, is one ("in Essen", "in Best")
    const named = (i: number) => {
      const m = after[i]?.meaning;
      return !m || (i === first && capitalized(after[i] as Item) && m.kind !== "near");
    };
    const thing = categories.length > 0 || implied() !== undefined;
    if (!after.some((_, i) => named(i)) || !thing) {
      // nothing unknown follows ("pizza near", "café met terras"), or nothing asked for yet
      // ("in Köln …"): no place given
      if (m.near && !after.length) nearMe = true;
      continue;
    }
    // "in Köln", "in der Altstadt geöffnet": the place up to the last unknown word, the
    // modifiers after it still count; a category word after it is the name's ("near Van Gogh
    // Museum"), and so is an article written as a name ("in Den Haag", not "bij het station")
    let last = after.length - 1;
    while (!named(last)) last--;
    while (isThing(after[last + 1]?.meaning)) last++;
    const head = after[first] as Item;
    const tail = after[last] as Item;
    location = text(head.from, tail.to);
    for (const a of after.slice(last + 1)) apply(a);
    break;
  }

  const fallback = implied();
  if (!categories.length && fallback) categories.push(fallback);
  // "sushi bar", "pizza bar": a restaurant (bars and pubs are tagged as such, not by cuisine)
  if (cuisine && categories.length === 1 && categories[0] === "bar") categories[0] = "restaurant";

  if (!unknown && categories.length) {
    const intent: QueryIntent = { categories, filters, nearMe, notes };
    if (cuisine) intent.cuisine = cuisine;
    if (location) intent.location = location;
    if (nearest) intent.nearest = true;
    return { intent, searchText: naming.join(" ") || query.trim() };
  }
  return { searchText: withoutTrailingModifiers(query, tokens, items) };
}

/** "Ikea in der Nähe" → "Ikea", "Starbucks open now" → "Starbucks": the rest is a name. */
function withoutTrailingModifiers(query: string, tokens: Token[], items: Item[]): string {
  let end = items.length;
  const trailing = (m: Meaning | undefined) =>
    m?.kind === "near" ||
    (m?.kind === "loc" && m.near) ||
    (m?.kind === "filter" && (m.id === "open" || m.id === "allDay") && !m.note);
  while (end > 0 && trailing(items[end - 1]?.meaning)) end--;
  // "jetzt geöffnet": the stop word before it too, but keep at least one word
  while (end > 1 && items[end - 1]?.meaning?.kind === "stop" && end < items.length) end--;
  const last = items[end - 1];
  if (!last || end === items.length) return query.trim();
  return query.slice(0, tokens[last.to - 1]?.end ?? query.length).trim();
}

const YES = ["yes", "only"];

/**
 * Each filter as alternatives of [OSM key, accepted values] (an OSM `;` list matches if one of
 * its values does). The same test runs in the geocoder (`osm_extra`) and on what comes back.
 */
const FILTER_TAGS: Record<Exclude<FilterId, "open">, Array<[string, string[]]>> = {
  allDay: [["opening_hours", ["24/7"]]],
  vegan: [
    ["diet:vegan", YES],
    ["cuisine", ["vegan"]],
  ],
  vegetarian: [
    ["diet:vegetarian", YES],
    ["diet:vegan", YES],
    ["cuisine", ["vegetarian", "vegan"]],
  ],
  glutenFree: [["diet:gluten_free", YES]],
  // where the seats are says yes too ("terrace", "sidewalk" …; nearbyRank.ts takes all but "no")
  outdoor: [
    [
      "outdoor_seating",
      [
        "yes",
        "terrace",
        "garden",
        "sidewalk",
        "pedestrian_zone",
        "veranda",
        "patio",
        "street",
        "roof",
      ],
    ],
  ],
  wheelchair: [["wheelchair", ["yes", "designated"]]],
  takeaway: [["takeaway", YES]],
  delivery: [["delivery", YES]],
  wifi: [["internet_access", ["wlan", "yes", "wifi"]]],
  cards: [
    ["payment:credit_cards", ["yes"]],
    ["payment:debit_cards", ["yes"]],
    ["payment:contactless", ["yes"]],
  ],
};

const tagAlternatives = (
  intent: Pick<QueryIntent, "cuisine" | "filters">,
): Array<Array<[string, string[]]>> => [
  ...(intent.cuisine ? [[["cuisine", CUISINES[intent.cuisine].values] as [string, string[]]]] : []),
  ...intent.filters.flatMap((f) => (f === "open" ? [] : [FILTER_TAGS[f]])),
];

/** The geocoder's `osm_extra` parameters for the intent ("cuisine:pizza", …). */
export function extraParams(intent: Pick<QueryIntent, "cuisine" | "filters">): string[] {
  return tagAlternatives(intent).map((alts) =>
    alts.map(([key, values]) => `${key}:${values.join(",")}`).join("|"),
  );
}

const passes = (tags: Record<string, string>, alts: Array<[string, string[]]>) =>
  alts.some(([key, values]) => listHas(tags[key], values));

const listHas = (value: string | undefined, wanted: string[]) =>
  !!value &&
  value
    .split(";")
    .map((v) => v.trim().toLowerCase())
    .some((v) => wanted.includes(v));

/** Whether a place's OSM tags satisfy one filter. "open" is checked by the caller (needs the time). */
export function matchesFilter(tags: Record<string, string>, filter: FilterId): boolean {
  // the whole value: "24/7; Dec 25 off" is not always open
  if (filter === "allDay") return tags.opening_hours?.trim() === "24/7";
  return filter === "open" || passes(tags, FILTER_TAGS[filter]);
}

/**
 * Whether a place serves the cuisine: by its `cuisine` tag, or by a word of its name, as written
 * with umlauts ("Bürgerhof" is no burger place). Tagged with another cuisine, the whole word
 * ("Pizza Licata" tagged italian, not "Gasthaus Fischer" tagged german); untagged, a word may
 * begin with it ("Pizzahaus"), except one of three letters ("vis", not "Visconti").
 */
export function matchesCuisine(
  name: string,
  tags: Record<string, string> | undefined,
  cuisine: CuisineId,
): boolean {
  const def = CUISINES[cuisine];
  if (listHas(tags?.cuisine, def.values)) return true;
  const whole = !!tags?.cuisine;
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return def.names.some((n) =>
    words.some((w) => (whole || n.length < 4 ? w === n : w.startsWith(n))),
  );
}

/** Whether a found place passes the intent's cuisine and tag filters (not "open"). */
export function matchesIntent(
  place: { name: string; tags?: Record<string, string> | undefined },
  intent: Pick<QueryIntent, "cuisine" | "filters">,
): boolean {
  if (intent.cuisine && !matchesCuisine(place.name, place.tags, intent.cuisine)) return false;
  const tags = place.tags ?? {};
  return intent.filters.every((f) => matchesFilter(tags, f));
}

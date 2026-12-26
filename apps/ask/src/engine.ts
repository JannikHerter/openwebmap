import type {
  AskAnswer,
  AskAnswerRequest,
  AskCheck,
  AskEvidence,
  AskLook,
  AskNearby,
  AskPlace,
  AskPrice,
  AskReach,
  AskStop,
  AskStopAnswer,
  AskTime,
  AskTrait,
  TraitId,
} from "@openwebmap/shared/ask";
import { CURRENCIES, currencyOf } from "@openwebmap/shared/ask";
import { distanceLonLatM } from "@openwebmap/shared/geo";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { currencyAt, moneysOn } from "./area.ts";
import { denying } from "./extract/denied.ts";
import { fold } from "./extract/match.ts";
import { isMeal, isSnack, mains } from "./extract/menu.ts";
import { NEGATED } from "./extract/traits.ts";
import { type Dish, namesPerson, type Place, quote, type Source } from "./facts.ts";
import { EDGE_M, kindsOf, NAMESAKES } from "./places.ts";
import { type Box, type Known, type Row, type Spot, SQUARE, type Store } from "./store.ts";
import { isOutdoorPool, type TagFact, traitFromTags } from "./tags.ts";
import { type After, closedForNow, type Holidays, isWorkday, openThen, spansOf } from "./time.ts";
import { TRAFFIC } from "./traffic-noise.ts";

/**
 * Answers a query from the store, and only from it: every wish is checked for every place, and
 * a check without a stored fact is `unknown`. No model, no guessing.
 */

export interface Clock {
  now: Date;
  holidays: (lon: number, lat: number) => Holidays;
  /** The stop before, on the same day: this one comes later. */
  after?: After;
  /** "Home by seven": what opens later that day is no use. */
  back?: string;
  /** Sorted by price: the proof is the cheapest that fits, and not the dearest. */
  cheapest?: boolean;
}

type Verdict = AskCheck["verdict"];
type Detail = NonNullable<AskCheck["detail"]>;
/** What one source says about one wish. */
interface Says {
  verdict: Verdict;
  evidence?: AskEvidence;
  detail?: Detail;
  likely?: AskCheck["likely"];
}

const DAY_MS = 86_400_000;
/** Hours and prices change: not shown when nobody read them again for so long. */
const FRESH_DAYS = 90;
const fresh = (seen: string, now: Date) => now.getTime() - Date.parse(seen) < FRESH_DAYS * DAY_MS;

const fromSite = (s: Source): AskEvidence => ({
  source: "website",
  url: s.url,
  ...(s.quote ? { quote: s.quote } : {}),
  date: s.seen,
});

const OSM_TYPES: Record<string, string> = { n: "node", w: "way", r: "relation" };
export function fromTag(place: Place, tag: string): AskEvidence {
  const type = OSM_TYPES[place.id[0] ?? ""];
  if (!type) return { source: "overture", quote: tag };
  const key = tag.slice(0, tag.indexOf("="));
  const date = place.tags[`check_date:${key}`] ?? place.tags.check_date ?? place.tags.survey_date;
  return {
    source: "osm",
    url: `https://www.openstreetmap.org/${type}/${place.id.slice(1)}`,
    quote: tag.slice(0, 200),
    ...(date && /^\d{4}(-\d\d){0,2}$/.test(date) ? { date } : {}),
  };
}

/**
 * Two sources that agree count once, the place's own words first. If they contradict each other
 * nobody knows, and we say what the place itself says.
 */
function weigh(site: Says | undefined, tags: Says | undefined): Says {
  if (!site || (site.verdict === "unknown" && tags && tags.verdict !== "unknown"))
    return tags ?? { verdict: "unknown" };
  if (tags?.verdict === site.verdict && site.likely && !tags.likely) return tags;
  if (!tags || tags.verdict === "unknown" || tags.verdict === site.verdict) return site;
  return { ...site, verdict: "unknown" };
}

/** A mistake here can make somebody ill or breaks a rule they live by: only a mapper's word. */
const ONLY_ASK: ReadonlySet<TraitId> = new Set(["glutenFree", "halal"]);

const tagSays = (place: Place, f: TagFact | undefined): Says | undefined =>
  f && {
    verdict: f.value === undefined ? "unknown" : f.value ? "yes" : "no",
    evidence: fromTag(place, f.tag),
    ...(f.usually ? { likely: "free" as const } : {}),
  };

const priced = (d: Dish): Detail => ({ dish: d.name, price: d.price });

/** OSM's own proof is the map around the place, so the object is linked and not a tag. */
function byTraffic(place: Known): Says {
  const [by, m] = (place.tags[TRAFFIC] ?? "").split(" ");
  const { quote: _, ...own } = fromTag(place, "");
  // (Overture knows the hotel, but the roads around it are OSM's)
  const evidence: AskEvidence = own.source === "osm" ? own : { source: "osm" };
  if (by === "clear") return { verdict: "yes", likely: "noTraffic", evidence };
  if (by !== "road" && by !== "rail") return { verdict: "unknown" };
  return { verdict: "no", evidence, detail: { traffic: { by, distanceM: Number(m) } } };
}

export function checkTrait(place: Known, id: TraitId, now: Date): Says {
  const fact = place.facts.find((f) => f.type === "trait" && f.trait === id);
  let site: Says | undefined;
  if (fact?.type === "trait") {
    const verdict = ONLY_ASK.has(id) && fact.value ? "unknown" : fact.value ? "yes" : "no";
    site = { verdict, evidence: fromSite(fact) };
  }
  // a dish on the menu says it better than a word on the page
  if ((id === "vegan" || id === "vegetarian") && site?.verdict !== "no") {
    const dish = mains(place.dishes).find((d) => (id === "vegan" ? d.vegan : d.vegetarian));
    if (dish && fresh(dish.seen, now))
      site = { verdict: "yes", evidence: fromSite(dish), detail: priced(dish) };
  }
  const tags = tagSays(place, traitFromTags(id, place.tags));
  // OSM names the brand of nearly every big chain; a local one shows by its many shops
  if (id === "independent" && !site && !tags) {
    const { name } = place.tags;
    if (!name || place.id.startsWith("o") || place.tags[NAMESAKES]) return { verdict: "unknown" };
    return { verdict: "yes", likely: "noBrand", evidence: fromTag(place, `name=${name}`) };
  }
  if (id === "quiet" && !site) return byTraffic(place);
  // (what is usually so doesn't contradict the place itself)
  return weigh(site, site && tags?.likely ? undefined : tags);
}

/** Who has breakfast on Saturday has to be open before the evening. */
const morningOf = ({ traits }: AskStop) =>
  traits.some((t) => (t.id === "breakfast" || t.id === "brunch") && !t.not && !t.optional)
    ? "open"
    : undefined;

function checkOpen(
  place: Known,
  time: AskTime,
  clock: Clock,
  kitchen: boolean,
  morning?: "open" | "day",
): Says {
  const read = (value: string, evidence: AskEvidence): Says => {
    const then = openThen(
      value,
      time,
      clock.now,
      place,
      clock.holidays(place.lon, place.lat),
      clock.after,
      morning,
      clock.back,
    );
    return {
      verdict: then.verdict,
      evidence,
      ...(then.openEnd ? { likely: "openEnd" as const } : {}),
      ...(then.hours ? { detail: { hours: then.hours } } : {}),
    };
  };
  const type = kitchen ? "kitchen" : "hours";
  const key = kitchen ? "opening_hours:kitchen" : "opening_hours";
  const fact = place.facts.find((f) => f.type === type);
  const site =
    fact && (fact.type === "hours" || fact.type === "kitchen") && fresh(fact.seen, clock.now)
      ? read(fact.value, fromSite(fact))
      : undefined;
  const tag = place.tags[key];
  const said = weigh(site, tag ? read(tag, fromTag(place, `${key}=${tag}`)) : undefined);
  // (who opens in the evening is open that day: whether there is breakfast nobody knows)
  if (morning === "open" && said.verdict === "no") {
    const { verdict } = checkOpen(place, time, clock, kitchen, "day");
    if (verdict !== "no") return { ...said, verdict: "unknown" };
  }
  // a playground has no hours because it is always there
  const always = said.evidence || kitchen ? undefined : ALWAYS_THERE(place.tags);
  if (always) return { verdict: "yes", likely: "always", evidence: fromTag(place, always) };
  if (!kitchen || said.evidence) return said;
  const open = checkOpen(place, time, clock, false, morning);
  // a closed place has a closed kitchen, and a snack bar is open to sell food
  if (open.verdict === "no") return open;
  if (open.verdict === "yes" && place.tags.amenity === "fast_food")
    return { ...open, likely: "kitchen" };
  return { verdict: "unknown" };
}

/** The last stop before this one that has an hour, on the same day. */
function stopBefore(stops: AskStop[], i: number): After | undefined {
  const day = stops[i]?.time?.day;
  const timed = stops.slice(0, i).findLast((s) => s.time?.at ?? s.time?.until)?.time;
  if (!timed || timed.day !== day) return undefined;
  return timed.until ? { ends: timed.until } : timed.at ? { begins: timed.at } : undefined;
}

const OUTSIDE =
  /^(leisure=(playground|park|picnic_table|fitness_station|dog_park|nature_reserve|garden)|amenity=(bench|bbq|drinking_water|fountain|atm|post_box|parking|bicycle_parking)|tourism=(viewpoint|artwork|picnic_site)|historic=(memorial|monument|ruins|city_gate|citywalls))$/;
const ALWAYS_THERE = (tags: Record<string, string>) =>
  // (a garden with a fence and no name is somebody's)
  tags.indoor === "yes" || (tags.leisure === "garden" && !tags.name && tags.access !== "yes")
    ? undefined
    : kindsOf({ ...tags, atm: "" }).find((k) => OUTSIDE.test(k));

const words = (s: string) => ` ${fold(s).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
/** German glues words together: "Käsespätzle" is one of the "Spätzle". Short words stand alone. */
const speaks = (text: string, word: string) => {
  const w = words(word).trim();
  if (!w) return false;
  if (w.length <= 4) return new RegExp(` ${w}(s|en|n|e)? `).test(text);
  // ("Caramen" is no ramen: what is glued in front is a word)
  for (let at = text.indexOf(w); at >= 0; at = text.indexOf(w, at + 1))
    if (text[at - 1] === " " || !text.slice(Math.max(0, at - 3), at).includes(" ")) return true;
  return false;
};
/**
 * What only looks like a dish: without its dots ("Bürgerstube"), or because it belongs to a town
 * or a castle ("Freiburger"). There are too many of those for a list: only a burger made of food
 * is one.
 */
const LOOKALIKE =
  /\p{L}*(bürger|küche)\p{L}*|(?<!\p{L})(?!(ham|cheese|käse|chicken|hähnchen|pollo|beef|rinds?|rinder|lamm|wild|hirsch|fisch|fish|lachs|bacon|chili|bbq|veggie|vegan|gemüse|pilz|champignon|trüffel|zwiebel|avocado|garnelen|steak|kartoffel|süßkartoffel|ziegenkäse|entrecote|wagyu|angus|beyond|black|halloumi|falafel|tofu|linsen|bohnen|schnitzel|maultaschen|spätzle|smash|doppel|double|mini|kinder|kids|jumbo|mega|big|haus)burgers?(?!\p{L}))\p{L}+burgers?(?!\p{L})/giu;
/** Something else that has the dish in its name: "Pizzabrot", "Steakhouse Fries", "Mango-Curry-Dip". */
const MADE_WITH =
  /espresso[- ]martini|(?<!\p{L})(pizza[- ]?|(curry|burger|kebab|döner|steak|salat|suppen|nudel)-?)(wurst|brot|brötchen|so(ß|ss)e|sauce|gewürz|teig|dressing|mayo|ketchup)\p{L}*|(?<!\p{L})steak ?(house)?[- ]?(pommes|fries)(?!\p{L})|(?<!\p{L})curry([- ]\p{L}+)?[- ](wurst|sausage|butter|dip|dressing|so(ß|ss)e|sauce|mayo|ketchup)\p{L}*/giu;
/** Something else whose name only ends in the dish: "Seelachs" is no "Lachs", "Leberkäse" no "Käse". */
const NAMESAKE =
  /seelachs|(?<!\p{L})v[- ]lachs|(wal|gold)fisch(?!\p{L})|golden fish|(leber|fleisch)k[äa]se?|(flamm|pfann|reibe|zwiebel|kartoffel|eier|speck|lauch|spinat|krabben|pizza)kuchen|(dampf|schupf)nudel|(aard|sinaas|granaat)appel|pineapple|fior di latte|(?<=\p{L}{3}["“”„»«' ]+)\p{L}+[- ]style(?!\p{L}|\s*bowl)|\p{L}+[- ]style(?=\s+(?!bowl)\p{L})|linsenwaffeln?|\p{L}+(alternative|ersatz)(?!\p{L})/giu;
/**
 * Curry the spice: "Tofu mit Ananas, Mandeln und Curry", "mit indischem Curry, Ei", "Sweet & Curry". (But "Rind mit
 * rotem Thai-Curry" is one, and so is "Biryani und Curry".)
 */
const SPICE =
  /(?<=(?<!\p{L})(mit|with|aus|from|avec|met)\s[^.;:|/]{0,120}(?<!reis|rice|(?<!\p{L})(riz|rijst|roti|naan))\s(und|and|et|en|&)\s+)curry(?![-\p{L}])|(?<=(?<!(?<!\p{L})(roti|naan|reis)\s)(?<!\p{L})mit\s+(indischem\s+)?)curry(?=\s*([,)]|mariniert|$))|(?<=sweet\s*(&|and|und|n)\s*)curry|(?<!\p{L})curry[- ]?(ecken|karotten|m[öo]hren|tomaten?|zwiebeln?|bl[äa]ttern?|chutney|schaum|[öo]l|pulver|powder|mandeln|n[üu]sse|popcorn|creme|honig|vinaigrette)(?!\p{L})/giu;
/** Nor are "Maultaschen" what a "Maultaschensuppe" is. */
const IN_A_SOUP = /(?<!\p{L})(maultaschen|nudel|kn[öo]del|sp[äa]tzle)-?(?=suppe)/giu;
/** No coffee is in a "Matcha Latte", but matcha is. */
const LATTE = /(matcha|chai|golden|goldene|kurkuma)[- ]latte/giu;
/** Nor is there a muffin in a "Muffin Latte". */
const FLAVOUR =
  /\p{L}*(muffin|cookie|brownie|donut|cheesecake|lebkuchen|gingerbread|spekulatius|speculoos)s?[- ](?=latte|cappuccino|frapp|shake|milkshake|macchiato|coffee|kaffee|eis(?!\p{L}))/giu;
/** Nor is one in a "Fischplatte", a "Salatteller" or in "Rucolablätter". */
const PLATTER = /(platten?|platters?|tellern?)(?!\p{L})|bl[äa]tter/giu;
/**
 * "Flädlesuppe | Kräuterpfannkuchen", "broth with crêpe strips": a soup, and no pancakes. (But they
 * are some in "Crêpes et soupe du jour".)
 */
const BROTH = /suppe(?!n)|br[üu]he|fl[äa]dle|consomm|bouillon|broth|soup(?!s)|soep(?!en)/iu;
const PANCAKES = /\p{L}*(pfannkuchen|cr[êe]pes?|pancakes?|pannenkoek(en)?)(?!\p{L}*suppe)\p{L}*/giu;
function noStrips(text: string): string {
  const soup = text.search(BROTH);
  if (soup < 0) return text;
  return text.replace(PANCAKES, (all, _w, _n, at: number) =>
    (at > soup && !/;|(?<!\p{L})(und|and|et|en|or|oder|ou|of)\s+$/iu.test(text.slice(soup, at))) ||
    /^[- ]?(streifen|strips|reepjes)/iu.test(text.slice(at + all.length)) ||
    /streifen$/iu.test(all)
      ? " "
      : all,
  );
}
const plainly = (text: string) =>
  text
    .replace(MADE_WITH, " ")
    .replace(SPICE, " ")
    .replace(NAMESAKE, " ")
    .replace(LATTE, "$1 ")
    .replace(PLATTER, " ")
    .replace(IN_A_SOUP, " ")
    .replace(FLAVOUR, " ");
/** Whether a text names the dish. */
function serves(text: string, dish: string): boolean {
  const whole = remember(WHOLE, dish, () => plainly(dish) !== dish);
  const [food, plain] = remember(FOOD, text, () => {
    const food = noStrips(text).replace(LOOKALIKE, " ");
    return [words(food), words(plainly(food))] as const;
  });
  return speaks(whole ? food : plain, dish);
}
/** The same few menus are read again for every stop and every dish of a request. */
const FOOD = new Map<string, readonly [string, string]>();
const WHOLE = new Map<string, boolean>();
function remember<T>(known: Map<string, T>, key: string, read: () => T): T {
  const old = known.get(key);
  if (old !== undefined) return old;
  if (known.size >= 20_000) known.clear();
  const value = read();
  known.set(key, value);
  return value;
}
const hasDish = (d: Dish, dish: string[]) => dish.some((w) => serves(`${d.name} ${d.text}`, w));
/**
 * What a line is, without what comes with it: "Burger mit Salat, Tomate" is a burger. ("25 - Red
 * Curry" has its number on the menu in front.)
 */
const headOf = (name: string) =>
  name
    .replace(/^[\d.]+\p{L}?\s[-–/]\s/u, "")
    .split(/\s(?:mit|with|met|avec|dazu)\s|\s[-–/]\s|(?<=\p{L}{3}),\s/iu)[0] ?? name;

/** "Extra Soße — Thai-Curry, Erdnuss" comes with a dish, but "Extra scharfes Curry" is one. */
const ADD_ON =
  /^\W*(extra[- ]?(portion|beilage|so(ß|ss)e|sauce|dip|topping|zutat|belag|dressing|brot|dönerbrot|drehspie)|zusätzliche? (beilage|so(ß|ss)e|dip|zutat|portion)|aufpreis|toppings?(?!\p{L}))/iu;

/** Called that, rather than served with it; not the children's portion if there is another. */
function withDish(menu: Dish[], dish: string[]): Dish[] {
  const all = menu.filter((d) => hasDish(d, dish) && !ADD_ON.test(d.name));
  const named = all.filter((d) => dish.some((w) => serves(d.name, w)));
  const heads = named.filter((d) => dish.some((w) => serves(headOf(d.name), w)));
  const list = [heads, named, all].find((l) => l.length) ?? all;
  const grown = list.filter((d) => d.course !== "kids" && d.course !== "side");
  return grown.length ? grown : list;
}

/**
 * What is in a dish may stand below its name: whoever reads the proof has to find the word. But
 * a line without a quote has none for a reason (`shown`), and nor has one that names somebody.
 */
export function quoteOf({ quote: own, text }: Dish, dish: string[]): string {
  if (!own || dish.some((w) => serves(own, w)) || namesPerson(text)) return own;
  const word = [...text.matchAll(/[\p{L}\p{N}]+/gu)].find((m) => dish.some((w) => serves(m[0], w)));
  return word ? quote(text, word.index, word.index + word[0].length) : own;
}

function isNoon(time: AskStop["time"], now: Date): boolean | undefined {
  const at = time?.at === "now" ? now.toTimeString().slice(0, 5) : time?.at;
  return at ? at >= "11:00" && at <= "14:30" : undefined;
}

/**
 * Whether what is on the lunch menu is served then: on workdays at noon. `undefined`: the question
 * says too little.
 */
function isLunchtime(place: Known, { time, traits }: AskStop, clock: Clock): boolean | undefined {
  const { now } = clock;
  if (time) {
    const holidays = clock.holidays(place.lon, place.lat);
    if (!spansOf(time, now).every(({ from }) => isWorkday(from, place, holidays))) return false;
    const noon = isNoon(time, now);
    if (noon !== undefined) return noon;
    if (time.until && time.until > "15:00") return false;
  }
  return traits.some((t) => t.id === "lunchMenu" && !t.not) || undefined;
}
const isLunch = (d: Dish) => d.course === "lunch" || AT_NOON.test(d.name);

/** The evening's menu isn't there at noon, on no day. */
const isEarly = (place: Known, stop: AskStop, clock: Clock) =>
  isLunchtime(place, stop, clock) ||
  (isNoon(stop.time, clock.now) ?? stop.traits.some((t) => t.id === "lunchMenu" && !t.not));

/**
 * What a name promises: "Fischhaus", "Pizzarausch", but not "Gasthaus Fischer", "Zur Forelle",
 * "Linsenmayer" or "im Fischerviertel".
 */
const SELLS =
  "s|n|e|en|es|(er|r)?ia|(er)?ei|haus|house|hutte|stube|stuble|laden|imbiss|express|service|lieferservice|lieferdienst|rausch|liebhaber|bar|braterei|me|backerei|bude|box|blitz|grill|kuche|kitchen|restaurant|lokal|manufaktur|bistro|cafe|eck|ecke|station|welt|world|king|factory|lounge|shop|werk|werkstatt|zeit|meister|mobil|truck|theke|kiosk|gerichte?n?|spezialitaten|variationen|teller|platten?|salate?|suppen?|kreationen|rie|huis|boerderij|wirt|paradies|taxi|halle|heart|ista|palast|corner|point|hut|company|club|ya";
/** "Zur Forelle", "Goldene Forelle", "Landgasthof Lamm": inns are called after them, and their
 * descriptions repeat the name. */
const ON_THE_SIGN =
  /^(forellen?|lachs|salmon|oysters?|austern?|hirsch|lamm|enten?|g[äa]nse?|gans|krebse?|hechte?|ochsen?|hasen?|reh|karpfen|hahn|huhn|fasan|aal|schwan|trout|duck|lamb|deer|goose|swan|truite|canard|agneau|cerf|eend|hert|forel)$/iu;
/** "Hamburger Stube", but not "Best Hamburger Ulm" or "Hamburger Union". */
const FROM_HAMBURG =
  /(?<!\p{L})(?<!([Bb]e(st|ste|sten|ster)|[Tt]he|[Yy]our|[Oo]ur) )H(amburger|AMBURGER)(?=[ -]\p{Lu})(?![ -]([Hh]aus|HAUS|[Hh]ouse|HOUSE|Union|UNION|Bar|BAR|Grill|GRILL|Company|Restaurant|Manufaktur|Laden|Imbiss|Station|Factory|Bude|Menü|Variationen|Spezialitäten|Pizza|Pommes|Döner|Kebab|Kebap|Currywurst|Schnitzel|Pasta|Sushi|Steaks?)(?!\p{L}))/gu;
/** "Ehemals Pizza Roma", but not "L'Ancienne Crêperie" */
const NO_MORE =
  /(?<!\p{L})(ehemal(s|ig\p{L}*)|fr[üu]here?[rsn]?|vormals|former(ly)?|voormalig\p{L}*|voorheen|previously|vroeger)(?!\p{L}).*$|^war .*$/iu;
/** "Was a burger place", but not "Alles, was das Herz begehrt: Pizza" */
const HAS_BEEN =
  /(?<!\p{L})(was (once |formerly |previously )?an? |used to be |war (fr[üu]her |mal |einmal |einst )*eine? |[ée]tait une? |ancien(ne)? |anciennement ).*$/iu;
/** "Burger King nebenan" */
const NEXT_DOOR = /(?<!\p{L})(nebenan|next door|hiernaast|daneben)(?!\p{L})/iu;
/** "Neben der Pizzeria Roma", "keine Kartenzahlung": a description may speak of what isn't there. */
const ELSEWHERE =
  /(?<!\p{L})(neben|gegen[üu]ber|nahe|bei der|hinter|oberhalb|unterhalb|(links|rechts) (von|neben|vom)|(an)?statt|instead of|in plaats van|au lieu d[eu]|alternative (zu|to|à|voor)|next to|opposite|near|behind|above|(left|right) of|naast|tegenover|à c[ôo]t[ée]|en face|pr[èe]s|kein(e[nmrs]?)?|ohne|no|without|geen|zonder|pas de|sans)(?!\p{L}).*$/iu;
function promises(key: string, tag: string, dish: string): boolean {
  // ("Peking Ente" is no inn)
  if (ON_THE_SIGN.test(dish.trim()) && !/peking|beijing/iu.test(tag)) return false;
  const w = words(dish).trim();
  const said =
    key === "description"
      ? tag
          .split(/(?<=[.!?;])\s+/)
          .map((s) => s.replace(ELSEWHERE, "").replace(NO_MORE, "").replace(HAS_BEEN, ""))
          .filter((s) => !NEGATED.test(s) && !NEXT_DOOR.test(s))
          .join(" | ")
      : tag.replace(NO_MORE, "");
  // ("Hamburger Hof", and a pizzeria has pizza)
  const text = said
    .replace(FROM_HAMBURG, " ")
    .replace(key === "name" ? /(?<!\p{L})pizz(eri|ab[äa]ck)\p{L}+/giu : /(?!)/u, "$& pizza");
  return (
    serves(text, dish) &&
    new RegExp(
      `(?<! (zu[rm]|zu[rm] \\p{L}+en|golden(e|er|es|en)|a[mn]|gasthaus|gasthof|hotel|pension)) ((ham)?${w}(n?(${SELLS}))?|\\p{L}{3,}${w}(s|n|e|en)?) `,
      "u",
    ).test(words(text))
  );
}

const isDoner = (word: string) => /^d(ö|oe?)ner$/iu.test(word);

/** "/mittagstisch/", "/wochenkarte.pdf": the page has other dishes every day or week. */
const CHANGES =
  /mittag|lunch|midi(?![a-z])|wochen|tages(karte|men|gericht|angebot|essen)|weekly|daily|speiseplan|[-_/]kw[-_ ]?\d/i;
/** Whether a dish is for another time than the question's. */
function elsewhen(place: Known, stop: AskStop, clock: Clock): (d: Dish) => boolean {
  // ("Ravioli am Samstagabend": what there is for lunch says nothing about that)
  const late = isLunchtime(place, stop, clock) === false;
  // (nor the evening's about noon)
  const early = isEarly(place, stop, clock);
  // (nor Monday's lunch about a Tuesday: whose day a dish is, we don't know)
  const some = (d: Dish) => !!stop.time && (d.course === "special" || ON_DAYS.test(d.name));
  return (d) => (late && isLunch(d)) || (early && d.course === "dinner") || some(d);
}
/** "Blumenkohl Steak", "Sellerieschnitzel": whoever wants a steak means none of vegetables. */
const MEATLESS =
  /(?:blumenkohl|sellerie|kohlrabi|k[üu]rbis|aubergine\p{L}*|zucchini|gem[üu]se|pilz|soja|tofu|seitan|vegan\p{L}*|vegetari\p{L}*|veggie|cauliflower|celeriac|vegetable|mushroom|portobello|bloemkool|knolselderij|groente|chou-fleur|c[ée]leri)[\s-]*(?:steak|schnitzel)/iu;
const STEAK = /(?:steak|schnitzel)s?$/iu;
const isMeatless = (d: Dish, { dish = [], traits }: AskStop) =>
  MEATLESS.test(d.name) &&
  dish.some((w) => STEAK.test(w)) &&
  !dish.some((w) => MEATLESS.test(w)) &&
  !traits.some((t) => t.id === "vegan" || t.id === "vegetarian");
/** Never a no: a dish that isn't on the menu we read may be on another one. */
function checkDish(place: Known, dish: string[], stop: AskStop, clock: Clock): Says {
  const { now } = clock;
  const known = place.dishes.filter((d) => fresh(d.seen, now) && !isMeatless(d, stop));
  const other = elsewhen(place, stop, clock);
  const menu = known.filter((d) => !other(d));
  const only = withDish(known, dish).filter(other);
  const found = withDish(menu, dish)[0];
  if (found) {
    const proof = { ...found, quote: quoteOf(found, dish) };
    return { verdict: "yes", evidence: fromSite(proof), detail: priced(found) };
  }
  const mention = place.facts.find(
    (f) =>
      f.type === "mention" &&
      !only.some((d) => d.url === f.url) &&
      !(stop.time && CHANGES.test(f.url.replace(/^\w+:\/\/[^/]*/, ""))) &&
      // (of "Mango-Curry-Dip" the page's word alone is "curry")
      dish.some((w) => serves(f.value, w) && (serves(f.quote, w) || !speaks(words(f.quote), w))),
  );
  if (mention) return { verdict: "yes", evidence: fromSite(mention) };
  for (const key of ["cuisine", "name", "description"]) {
    const value = place.tags[key];
    // (a kebab shop has döner, whatever its menu calls it)
    const doner = key === "cuisine" && /kebab/.test(value ?? "") && dish.some(isDoner);
    if (
      value &&
      (doner || dish.some((w) => (key === "cuisine" ? serves(value, w) : promises(key, value, w))))
    )
      return { verdict: "yes", evidence: fromTag(place, `${key}=${value}`) };
  }
  return { verdict: "unknown" };
}

const BETWEEN = /^(gibt|es|auch|gerne|ist|sind|is|are|also|available|as|ook|aussi)$/i;
/** "Pizza glutenfrei", "mit glutenfreiem Boden", but "nicht glutenfrei", "mit glutenfreiem Bier" */
const isGlutenFree = (quote: string) => {
  const line = withoutNoGlutenFree(quote.replace(GLUTEN_FREE, "glutenfree"));
  return line.includes("glutenfree") && !FREE_DRINK.test(line) && !FREE_BESIDES.test(line);
};
const withoutNoGlutenFree = denying("glutenfree");
/** "mit Bier glutenfrei" */
const FREE_DRINK =
  /(?<!\p{L})(mit|with|met|avec|und|and|en|et)\s+(\p{L}*bier|beer|bi[èe]re|dessert|nachtisch|eis|kuchen|cake)\s+glutenfree/iu;
const DOUGH =
  "\\p{L}*(teig|b[öo]den|brot|br[öo]tchen|buns?|nudeln|pasta|base|crust|dough|bread|noodles|bodem|deeg|brood|p[âa]te|pain)(?!\\p{L})";
const TO_HAVE =
  "(?:auch|auf|on|op|sur|m[öo]glich|erh[äa]ltlich|verf[üu]gbar|bestellbar|lieferbar|available|possible|mogelijk|verkrijgbaar|disponible|und|oder|and|or|en|of|et|ou|vegan\\p{L}*|vegetar\\p{L}*|la[ck]tos\\p{L}*)(?!\\p{L})";
/** Something else is: "mit glutenfreiem Bier", "& glutenfreies Dessert", "avec bière sans gluten" */
const FREE_BESIDES = new RegExp(
  `(?:(?<!\\p{L})(?:mit|with|avec|met|und|and|et|en|dazu|plus)|[+&])\\s*(?:\\p{L}+\\s+)?glutenfree\\p{L}*\\s+(?!${DOUGH}|${TO_HAVE})\\p{L}|(?:(?<!\\p{L})(?:avec|et)|[+&])\\s+(?!${DOUGH})\\p{L}+\\s+glutenfree`,
  "iu",
);
/** "auch vegan möglich", "vegan, vegetarisch oder klassisch": about the dish before it. */
const ONLY_DIET =
  /^\s*((auch|also|ook|aussi) )?(vegan|vegetar|veggie)\p{L}*([\s,/&]+(auch|auf|on|op|sur|möglich|erhältlich|verfügbar|bestellbar|lieferbar|wunsch|anfrage|request|demande|aanvraag|verkrijgbaar|disponible|und|oder|and|or|en|of|et|ou|available|possible|mogelijk|scharf|spicy|(variant|version|versie|option|optie|vegan|vegetar|veggie|glutenfre|laktosefre|lactosevrij|klassisch|classic)\p{L}*))*[\s.!*]*$/iu;
const DIET = {
  vegan: /^(v[ée]gan|v[ée]g[ée]talien)/i,
  vegetarian: /^(vegan|vegetar|veggie)/i,
  glutenFree: /^gluten(fre|vrij)/i,
  halal: /^[hḥ]alal/i,
};
type Diet = keyof typeof DIET;
/** The diets that have to be true of the same dish; where a place cooks nothing else, all are. */
const dietsOf = ({ traits }: AskStop, place: Place): Diet[] => {
  const diets = traits.flatMap(({ id, not, optional }) =>
    id in DIET && !not && !optional && !isAllOf(place, id as Diet) ? [id as Diet] : [],
  );
  // (what is vegan is vegetarian)
  return diets.includes("vegan") ? diets.filter((id) => id !== "vegetarian") : diets;
};
/** Kinds of cooking that are a dish as well: a halal burger place without a halal burger is none. */
const FOODS: Record<string, string[]> = {
  burger: ["burger"],
  pizza: ["pizza"],
  kebab: ["döner", "kebab", "kebap"],
  sushi: ["sushi"],
  ramen: ["ramen"],
  falafel: ["falafel"],
  pasta: ["pasta"],
  curry: ["curry"],
  sandwich: ["sandwich"],
};
/** With a diet, such a cuisine is asked for as a dish. ("A vegan Italian" isn't only about pizza.) */
function eaten(stop: AskStop, place: Place): AskStop {
  const { cuisine = [], dish } = stop;
  const foods = cuisine.flatMap((c) => (Object.hasOwn(FOODS, c) ? [FOODS[c] as string[]] : []));
  if (dish?.length || !foods.length || foods.length < cuisine.length) return stop;
  return dietsOf(stop, place).length ? { ...stop, dish: foods.flat() } : stop;
}
const isAllOf = ({ tags }: Place, id: Diet) =>
  tags[`diet:${id === "glutenFree" ? "gluten_free" : id}`] === "only";
/** (no menu line says of itself that it is halal in a way we could read) */
const isFor = (d: Dish, id: Diet) =>
  id === "glutenFree" ? isGlutenFree(d.quote) : id !== "halal" && d[id];
const GLUTEN_FREE = /(?<!\p{L})(gluten[- ]?free|sans[- ]gluten|gluten[- ]?frei|gluten[- ]?vrij)/giu;
/** "Veganes Frühstück", "vegetarian lunch menu": its lines on the menu, and what it is called. */
const MEALS: Array<[TraitId[], (d: Dish) => boolean, RegExp, string]> = [
  [
    ["breakfast", "brunch"],
    (d) => d.course === "breakfast" || /fr[üu]hst[üu]ck|breakfast|brunch|ontbijt/i.test(d.name),
    /fr[üu]hst[üu]ck|breakfast|brunch|ontbijt|petit[- ]d[ée]jeuner/i,
    "(?:\\p{L}*(?:fr[üu]hst[üu]ck|brunch)\\p{L}*|breakfast|ontbijt\\p{L}*|petit[- ]d[ée]jeuner)",
  ],
  [
    ["lunchMenu"],
    (d) => isLunch(d),
    /mittag|lunch|midi/i,
    "(?:\\p{L}*mittag(?:stisch|smen[üu]|skarte|sangebot|sbuffet|essen)\\p{L}*|lunch\\p{L}*)",
  ],
  [
    ["kidsMenu"],
    (d) => d.course === "kids",
    /^(kinder(gericht|men[üu]|karte|teller|essen)|kids|children|enfants?)/i,
    "(?:kinder(?:men[üu]|karte|gerichte?)\\p{L}*|kids['’]? menu)",
  ],
];
/**
 * "Veganer Döner", "vegan cake": a vegan bowl next to a döner with meat is none. One line has to
 * say both, unless there is nothing else at that place.
 */
function inOne(check: AskCheck, place: Known, stop: AskStop, clock: Clock): AskCheck {
  const { dish, traits } = stop;
  const { wish } = check;
  if (wish.type !== "trait" || check.verdict === "no" || wish.not) return check;
  if (!(wish.id in DIET)) return check;
  const cake = traits.some((t) => t.id === "cake" && !t.not && !t.optional);
  // ("veganes Frühstück" is no vegan burger beside a breakfast)
  const meals =
    dish?.length || cake || !traits.some((t) => t.id === wish.id && t.ofMeal)
      ? []
      : MEALS.filter(([ids]) => traits.some((t) => ids.includes(t.id) && !t.not && !t.optional));
  // (a vegan porridge makes no vegan restaurant, but a vegan breakfast. Of gluten-free food a
  // website's word is no proof, and nothing is where the sources disagree.)
  const open =
    !!meals.length &&
    !ONLY_ASK.has(wish.id) &&
    tagSays(place, traitFromTags(wish.id, place.tags))?.verdict !== "no" &&
    // ("keine veganen Gerichte")
    !place.facts.some((f) => f.type === "trait" && f.trait === wish.id && !f.value);
  const named = !!dish?.length || cake || !!meals.length;
  // ("something vegan and gluten-free": the vegan falafel beside a gluten-free pizza is not that)
  const joint = !named && dietsOf(stop, place).length > 1;
  if ((check.verdict !== "yes" && !open) || !(named || joint) || isAllOf(place, wish.id as Diet))
    return check;
  const isIt = (text: string) =>
    dish?.length
      ? dish.some((w) => serves(text, w))
      : cake
        ? isCake(text)
        : joint || meals.some(([, , called]) => called.test(text));
  // ("vegan and gluten-free pizza" is one pizza)
  const diets = [...new Set([wish.id as Diet, ...dietsOf(stop, place)])];
  const other = elsewhen(place, stop, clock);
  // (it has to be called that: a soup with a salad on the side is no vegan salad)
  const called = (joint ? mains(place.dishes) : place.dishes).filter(
    (d) =>
      fresh(d.seen, clock.now) &&
      !other(d) &&
      diets.every((id) => isFor(d, id)) &&
      (meals.length
        ? meals.some(([, served]) => served(d)) && !isOnTheSide(d.name)
        : isIt(dish?.some((w) => SIDES.test(w)) ? headOf(d.name) : d.name) && isIt(d.quote)),
  );
  const line = dish?.length ? withDish(called, dish)[0] : called[0];
  if (line) return { wish, verdict: "yes", evidence: fromSite(line), detail: priced(line) };
  // "Wir haben auch veganen Kuchen", "Burger auch vegetarisch": the two words side by side, and
  // not in a list
  const quotes = [check.detail?.dish ? undefined : check.evidence];
  // (the breakfast's own sentence may say it: "Unser Frühstück ist vegan")
  for (const [ids] of meals)
    for (const f of place.facts)
      if (f.type === "trait" && ids.includes(f.trait) && f.value && fresh(f.seen, clock.now))
        quotes.push(fromSite(f));
  const found = quotes.find((e) => {
    const quote = joint ? undefined : e?.quote;
    return (
      !!quote &&
      diets.every(
        (id) => saysBoth(quote, id, isIt) || meals.some(([, , , said]) => ofMeal(quote, id, said)),
      )
    );
  });
  if (found) return { ...check, verdict: "yes", evidence: found };
  // (that the place has halal food is worth knowing: ask there whether the döner is)
  const { evidence } = check;
  const worth = ONLY_ASK.has(wish.id) && evidence && !check.detail;
  return { wish, verdict: "unknown", ...(worth ? { evidence } : {}) };
}
/** "Beilagensalat vegan", "Portion veganer Aufstrich": no meal of its own. */
const ON_THE_SIDE =
  /beilage|(?<!\p{L})(portion|extra|dazu|side|zusatz|supplement|topping|dip|so(ß|ss)e|sauce|dressing)(?!\p{L})|aufstrich|spread/iu;
/** "Vegane Butter", "Hafermilch vegan" */
const SPREADS =
  /(butter|margarine|marmelade|konfit[üu]re|honig|milch|milk|melk|(?<!\p{L})(jam|honey|lait))$/iu;
/** "Latte Macchiato vegan", "Orangensaft frisch gepresst" */
const DRINKS =
  /(kaffee|(?<!p)latte|saft|tee|limonade|smoothie|shake|kakao|drink|shot|(?<!\p{L})(latte macchiato|flat white|cappuccino|espresso|coffee|koffie|caf[ée]|tea|thee|th[ée]|chai|matcha|juice|sap|jus|lemonade|cocoa|(hei(ß|ss)e|hot|warme|white|wei(ß|ss)e) (schokolade|chocolate|chocolademelk)|chocolat chaud))(?!\p{L})/iu;
/** "Toast Marmelade vegan", "Granola Joghurt Honig" */
const PLATES =
  /br[öo]t|toast|croissant|semmel|brezel|bagel|waffel|waffle|porridge|m[üu]sli|granola|pancake|bread|fr[üu]hst[üu]ck(?!s?-?(tee|kaffee|drink|smoothie|shake))|breakfast(?! (tea|coffee))|bowl|pudding|jog?h?urt(?!-?drink)|yog?h?urt(?!-?drink)|quark|omelett?|rührei|(?<!\p{L})(bun|brood|pain|tartine|ontbijt|eggs?)/iu;
const PLAIN_BREAD =
  /^\s*(vegan\p{L}*\s+)?(br[öo]tchen|brot|semmeln?|bread( rolls?)?|brood(jes?)?|pain)(\s+vegan\p{L}*)?\s*$/iu;
/** (what comes "with" it doesn't count: "Frühstücksteller vegan mit Aufstrichen") */
const isOnTheSide = (name: string) => {
  const [dish = ""] = name.split(/\s(?:mit|with|met|avec|inkl|incl)(?!\p{L})/iu);
  if (ON_THE_SIDE.test(dish) || PLAIN_BREAD.test(name)) return true;
  if (PLATES.test(dish)) return false;
  const isSpread = (part: string) => {
    const words = part
      .split(/[^\p{L}]+/u)
      .filter((w) => w && !/^(vegan|v[ée]g[ée]t|veggie)/iu.test(w));
    return words.length < 3 && SPREADS.test(words.at(-1) ?? "");
  };
  // ("Hafer- oder Sojamilch, Kaffee vegan". What follows a drink is what's in it.)
  const parts = dish
    .replace(/\p{L}+-\s+(?:und|oder|and|or|en|of|et|ou)\s+/giu, "")
    .split(/,|\+|&|\s(?:und|oder|and|or|en|of|et|ou)\s/iu)
    .filter((part) => /\p{L}/u.test(part));
  // ("… mit Tofu vegan" has nothing in front)
  const [first] = parts;
  return (
    !!first && (DRINKS.test(first) || parts.every((part) => DRINKS.test(part) || isSpread(part)))
  );
};
const DIETS_SAID = "(?:vegan|v[ée]g[ée]talien|vegetari|v[ée]g[ée]tarien|veggie|gluten)\\p{L}*";
/** No comma and no "and" in front of the diet, but between two adjectives: "frische, vegane". */
const UP_TO = `(?:(?!(?:und|and|en|et|sowie|oder|or|nicht|kein\\p{L}*|not|no|pas|geen|niet|ohne|without|selten|nie|niemals|kaum|bald|rarely|never|seldom|hardly|soon|zelden|nooit|rarement|jamais)(?!\\p{L}))(?:[\\p{L}'’-]+|(?!(?:immer|hier|aber|unser|euer),)\\p{L}+e[nrs]?,) |${DIETS_SAID},? (?:(?:und|and|en|et|oder|or) )?){0,10}?`;
/**
 * "Unser Mittagstisch bietet vegane Gerichte", "Frühstücksbuffet mit einer Auswahl an veganen
 * Produkten", "vegan options for breakfast", but not "neben Frühstück auch vegane Burger".
 */
const ofMeal = (quote: string, diet: keyof typeof DIET, meal: string) => {
  const said = quote.replace(GLUTEN_FREE, "glutenfree");
  const its = DIET[diet].source.replace("^", "");
  const m = new RegExp(
    `(?<!(?:neben|außer|nach|vor|besides|beside|after|before|naast|outre|apr[èe]s|avant|statt|und|and|en|et) (?:\\p{L}+ )?)(?<!\\p{L})${meal} (?:(?:mit|with|met|avec|bietet|bieten|gibt|haben|hat|servieren|serviert|wir|offers?|includes?|has|we|there|biedt|bevat|propose|comprend|ist|is|est|sind|are) )${UP_TO}(?<!\\p{L})${its}|(?<!\\p{L})${its}\\p{L}* ${UP_TO}(?:for|at|zum|beim|bij|voor|au|pour le) ${meal}`,
    "iu",
  ).exec(said);
  // ("Frühstück mit Käse, vegane Burger")
  if (!m || /\p{Lu}[\p{L}-]*,/u.test(m[0])) return false;
  // ("Unser Frühstück mit veganer Butter", "vegane Butter zum Frühstück")
  const last = new RegExp(`${its}$`, "iu").exec(m[0])?.index ?? 0;
  const next = /^\p{L}+\s+(\p{L}+)/u.exec(said.slice(m.index + last))?.[1];
  return !next || !isOnTheSide(next);
};
const BESIDES =
  /(?<!\p{L})(?:[Nn]eben|[Aa]ußer|[Bb]esides|[Nn]aast|[Oo]utre|[Nn]ach|[Vv]or|[Aa]fter|[Bb]efore|[Aa]pr[èe]s|[Aa]vant) (?!(?:\p{L}+ )?(?:[Vv][eé]g|[Gg]luten))(?:\p{Ll}\p{L}* )*\p{L}+/gu;
function saysBoth(quote: string, diet: keyof typeof DIET, isIt: (text: string) => boolean) {
  const plain = quote
    .replace(GLUTEN_FREE, "glutenfree")
    // ("Pizza (vegan möglich)", "Burger – auch vegan", but "Burger (vegane Mayo)" and
    // "Pasta - Vegetarisch - Burger")
    .replace(/\s\(([^()]*)\)/gu, (all, inside) => (ONLY_DIET.test(inside) ? ` ${inside}` : all))
    .replace(/^([^–|,;-]+|\S+)\s[–-]\s([^–]+)$/u, (all, dish, rest) =>
      ONLY_DIET.test(rest) ? `${dish} ${rest}` : all,
    )
    // ("Neben Burger gibt es auch vegane Gerichte", but "neben veganem Döner")
    .replace(BESIDES, " ")
    // ("Pizza-Pasta-Vegan-Burger")
    .replace(/\p{L}+(-\p{L}+){3,}/gu, (list) => list.replaceAll("-", ", "));
  return plain.split(/[^\p{L}\s–-]+|\s[–-]+\s/u).some((part) => {
    const said = part.split(/[^\p{L}]+/u).filter((w) => w && !BETWEEN.test(w));
    return said.some(
      (w, i) => DIET[diet].test(w) && [said[i - 1], said[i + 1]].some((x) => !!x && isIt(x)),
    );
  });
}

/** What "a coffee" is, the plain cup first. */
const COFFEE = [
  /(^|\P{L})(tasse )?(kaffee|coffee|koffie|caf[eé]( cr[eè]me?a?)?|americano|filterkaffee)(?!\p{L})/iu,
  /cappuccino/i,
  /espresso|crema/i,
];
const CAKE = /kuchen|torte(?!ll)|cake|taart|gebak(?!k)|g[âa]teau/iu;
/** "Flammkuchen", "Pancakes": they are called cakes, and are none. */
const SAVOURY =
  /(flamm|pfann|reibe|zwiebel|kartoffel|eier|speck|lauch|spinat|gem[üu]se|fisch|krabben|pizza)kuchen|(pan|hot|fish|crab|rice)[- ]?cakes?|(hartige|groente)[- ]?taart/giu;
const isCake = (name: string) => CAKE.test(name.replace(SAVOURY, " "));
/** What the price is about, if something other than a main dish is wished for. */
const SORTS: Array<[TraitId[], (d: Dish) => boolean]> = [
  [["breakfast", "brunch"], (d) => d.course === "breakfast" && d.price >= 3],
  [["kidsMenu"], (d) => d.course === "kids"],
  [["cake"], (d) => isCake(d.name)],
];
/** So many (or so large a share) have to fit the budget: one soup doesn't make a place cheap. */
const ENOUGH = 3;

const SIDES =
  /^(salat|salad|sla$|pommes|frites|fries|reis$|rice|rijst|riz$|brot$|bread|pain$|curr(y|ys|ies)$)|\p{L}(salate?|salade|salad)$/iu;
/** A price for some days only. */
const ON_DAYS =
  /(?<!\p{L})(mon|diens|donners|frei|sams|sonn)tags?(?!\p{L})|(?<!\p{L})mittwochs?(?!\p{L})|(?<!\p{L})(mon|tues|wednes|thurs|fri|satur|sun)days?(?!\p{L})|(?<!\p{L})(maan|dins|woens|donder|vrij|zater|zon)dag|(?<!\p{L})(lun|mar|mercre|jeu|vendre|same)di(?!\p{L})|dimanche|^(mo|di|mi|do|fr|sa|so)\.?\s*[-–&+]/iu;
const AT_NOON = /^(mittag|lunch|menu du midi|formule midi)/iu;
const AS_SIDE =
  /(?<!\p{L})(als|as a|comme) (beilage|side|bijgerecht|accompagnement)|^(reis|pommes|brot|rice|fries) ?\//iu;

function checkPrice(place: Known, price: AskPrice, stop: AskStop, clock: Clock): Says {
  const { now } = clock;
  if (price.of === "entry") {
    const free = tagSays(place, traitFromTags("free", place.tags));
    if (free?.likely) return free;
    if (free?.verdict === "yes") return { ...free, detail: { price: 0 } };
    const [, charge, unit] =
      /^(\d+(?:[.,]\d{1,2})?)\s?(€|£|Kč|zł|[A-Za-z]{3})?$/.exec(place.tags.charge ?? "") ?? [];
    if (!charge) return { verdict: "unknown" };
    const paidIn = unit
      ? (CURRENCIES.find((c) => c === unit.toUpperCase()) ?? moneysOn(unit)[0])
      : currencyAt(place.lon, place.lat);
    // nobody here knows what a crown is worth today
    if (!paidIn || paidIn !== price.currency) return { verdict: "unknown" };
    const paid = Number(charge.replace(",", "."));
    return {
      verdict: paid <= price.max ? "yes" : "no",
      evidence: fromTag(place, `charge=${place.tags.charge}`),
      detail: { price: paid, currency: paidIn },
    };
  }
  const paidIn = currencyAt(place.lon, place.lat);
  if (!paidIn || paidIn !== price.currency) return { verdict: "unknown" };
  // ("DONNERSTAG . Schnitzel 12,90 €" is no price for a Sunday)
  // (and what lunch costs is a price for lunch only)
  const noon = isLunchtime(place, stop, clock) === true;
  const early = isEarly(place, stop, clock);
  const known = place.dishes.filter((d) => fresh(d.seen, now) && !isMeatless(d, stop));
  const holds = (d: Dish) =>
    d.course !== "special" &&
    !ON_DAYS.test(d.name) &&
    !(early && d.course === "dinner") &&
    (noon || !isLunch(d));
  const held = known.filter(holds);
  const menu = held.map((d) =>
    d.course === "lunch" || d.course === "dinner" ? { ...d, course: "main" as const } : d,
  );
  // ("Menü 2 9,40 €" at noon is one, whatever it is)
  const lunches = new Set(menu.filter((_, i) => isLunch(held[i] as Dish)));
  if (price.of === "coffee") {
    const cups = menu.filter((d) => d.course === "coffee" && d.price >= 1 && d.price < 12);
    // ("cappuccino under €4": a plain coffee's price says nothing about that)
    const asked = stop.dish?.filter((w) => !COFFEE[0]?.test(w)) ?? [];
    const kinds = asked.length ? [asked] : COFFEE;
    const is = (d: Dish, kind: RegExp | string[]) =>
      Array.isArray(kind) ? kind.some((w) => serves(d.name, w)) : kind.test(d.name);
    const cup = kinds
      .map((kind) => cups.filter((d) => is(d, kind)).sort((a, b) => a.price - b.price)[0])
      .find(Boolean);
    if (!cup) return { verdict: "unknown" };
    return {
      verdict: cup.price <= price.max ? "yes" : "no",
      evidence: fromSite(cup),
      detail: priced(cup),
    };
  }
  // the price of what was asked for: a vegan dish, a burger
  let list = mains(menu).filter((d) => (lunches.has(d) ? !isSnack(d) : isMeal(d)));
  let named = false;
  const only = (keep: (d: Dish) => boolean, from: Dish[]) => {
    const some = from.filter(keep);
    if (some.length) {
      list = some;
      named = true;
    }
  };
  const dish = stop.dish;
  if (dish?.length) {
    // (what children pay isn't the price for everyone)
    // (nor is what another line costs, or a burger with some salad: the proof has to name the dish)
    const some = withDish(menu, dish).filter(
      (d) =>
        d.course !== "kids" &&
        // ("Beilagen: Kässpätzle 3,00 €")
        (d.course !== "side" || d.price >= 7 || dish.some((w) => SIDES.test(w))) &&
        !AS_SIDE.test(d.name) &&
        dish.some((w) => serves(SIDES.test(w) ? headOf(d.name) : `${d.name} ${d.quote}`, w)),
    );
    if (!some.length) return { verdict: "unknown" };
    only((d) => some.includes(d), menu);
  }
  const wants = (id: TraitId) => stop.traits.some((t) => t.id === id && !t.optional && !t.not);
  if (!dish?.length) {
    // "breakfast under €10": a main dish says nothing about that, nor does an egg for €2
    const sort = SORTS.find(([ids]) => ids.some(wants))?.[1];
    if (sort) {
      list = menu.filter(sort);
      if (!list.length) return { verdict: "unknown" };
    }
  }
  const diets = dietsOf(stop, place);
  if (diets.length) {
    // the chicken's price says nothing to somebody who eats vegan
    const suits = (d: Dish) => diets.every((id) => isFor(d, id));
    if (!list.some(suits)) return { verdict: "unknown" };
    only(suits, list);
  }
  if (!list.length || (!named && list.length < ENOUGH)) return { verdict: "unknown" };
  const cheap = list.filter((d) => d.price <= price.max);
  // (what is cheap enough on some day only: no yes, and no no)
  const some = known.some(
    (d) => !holds(d) && d.price <= price.max && d.price >= 5 && (!dish?.length || hasDish(d, dish)),
  );
  // (nor what we don't know for a meal, or a pizza in a part that isn't called main courses)
  const other =
    !named &&
    (mains(menu).some((d) => d.price <= price.max) ||
      menu.some((d) => d.course === "other" && d.price <= price.max && d.price >= 5 && isMeal(d)));
  if (!cheap.length && (some || other)) return { verdict: "unknown" };
  const verdict: Verdict = !cheap.length
    ? "no"
    : named || cheap.length >= ENOUGH || cheap.length >= list.length / 4
      ? "yes"
      : "unknown";
  // the example: the dearest that still fits is what people mean, not the side salad
  const dearest = !!cheap.length && !clock.cheapest;
  const example = [...(cheap.length ? cheap : list)].sort((a, b) =>
    dearest ? b.price - a.price : a.price - b.price,
  )[0] as Dish;
  return { verdict, evidence: fromSite(example), detail: priced(example) };
}

/** How places without a `cuisine` tag tend to be named. */
const CUISINE_NAMES = new Map<string, RegExp>(
  Object.entries({
    pizza: /pizz/i,
    italian: /pizz|trattoria|osteria|ristorante/i,
    chinese: /\bchina/i,
    // (not "Sacramento")
    japanese: /sushi|\bramen/i,
    sushi: /sushi/i,
    // (a "Curry" often is a sausage)
    indian: /\bindia|tandoori|masala/i,
    thai: /\bthai/i,
    vietnamese: /vietnam|\bpho\b/i,
    kebab: /kebab|kebap|d[öo]ner/i,
    // (a "Taverna" may be Italian, and a Dutch "Bodega" is a bar)
    greek: /gyros|souvlaki|\bgriech|\bgreek/i,
    mexican: /\btacos?\b|burrito|mexi/i,
    // (not "Freiburger" or "Bürger", nor what belongs to Hamburg)
    burger: /(?<!\p{L})burger/iu,
    asian: /\basia|\bwok\b/i,
    spanish: /tapas/i,
    ice_cream: /\beis(diele|caf|salon|\b)|gelat/i,
  }),
);

const table = (lines: string[]) =>
  new Map(
    lines.map((line) => {
      const [name = "", ...others] = line.split(" ");
      return [name, new Set(others)] as const;
    }),
  );
/** What surely belongs to a kitchen: ramen is Japanese, and Asian. */
const PART_OF = table([
  "asian chinese japanese sushi ramen udon thai vietnamese pho korean indonesian malaysian cambodian taiwanese filipino mongolian wok dim_sum",
  "chinese dim_sum cantonese sichuan",
  "japanese sushi ramen udon teppanyaki okonomiyaki",
  "vietnamese pho",
  "turkish doner lahmacun pide",
  "spanish tapas",
  "german swabian bavarian franconian currywurst",
  "fish seafood",
]);
/** What may be one, or not: many an Italian is a pizzeria, and "mediterranean" is anything. */
const PERHAPS = table([
  "asian indian nepalese pakistani tibetan sri_lankan oriental noodle curry poke bubble_tea turkish lebanese arab persian syrian kebab falafel middle_eastern",
  "chinese noodle wok oriental",
  "japanese noodle bento poke curry",
  "thai noodle wok curry",
  "vietnamese noodle wok",
  "korean noodle barbecue chicken",
  "indian curry nepalese pakistani sri_lankan oriental",
  "italian pizza pasta mediterranean",
  "pizza pasta mediterranean kebab doner",
  "turkish kebab falafel oriental middle_eastern mediterranean balkan",
  "kebab doner falafel arab lebanese syrian persian oriental middle_eastern",
  "lebanese arab oriental middle_eastern mediterranean falafel",
  "greek gyros souvlaki balkan mediterranean",
  "spanish mediterranean",
  "tapas mediterranean portuguese",
  "french mediterranean crepe breton brasserie bistro fondue",
  "crepe breton pancake waffle",
  "mexican tex-mex tacos burrito latin_american",
  "burger american chicken sandwich barbecue diner",
  "steak_house american argentinian barbecue burger brazilian",
  "fish mediterranean portuguese fish_and_chips",
  "seafood mediterranean portuguese",
  "friture belgian burger chips",
  "german austrian schnitzel alsatian",
]);
const ANY_CUISINE =
  /^(international|fusion|regional|local|traditional|european|fast_food|snack|grill|buffet|diverse|various|mixed|world|yes)$/;
/** They only sound like that kitchen. */
const OTHERS = /^(french_(tacos|fries|toast)|italian_ice|turkish_coffee|non_.*)$/;
const joined = (all: Map<string, Set<string>>, a: string, b: string) =>
  !!all.get(a)?.has(b) || !!all.get(b)?.has(a);

function checkCuisine(place: Place, cuisine: string[]): Says {
  const has = (place.tags.cuisine ?? "").split(/[;,]/).map((c) => c.trim().toLowerCase());
  const is = (c: string, w: string) =>
    c === w ||
    (!OTHERS.test(c) && (c.startsWith(`${w}_`) || c.endsWith(`_${w}`))) ||
    !!PART_OF.get(w)?.has(c);
  if (has.some((c) => cuisine.some((w) => is(c, w))))
    return { verdict: "yes", evidence: fromTag(place, `cuisine=${place.tags.cuisine}`) };
  if (cuisine.some((c) => CUISINE_NAMES.get(c)?.test(place.tags.name ?? "")))
    return { verdict: "yes", evidence: fromTag(place, `name=${place.tags.name}`) };
  // ("asian" may be Chinese, or not)
  const may = (c: string) =>
    ANY_CUISINE.test(c) || cuisine.some((w) => joined(PART_OF, c, w) || joined(PERHAPS, c, w));
  if (!place.tags.cuisine || has.some(may)) return { verdict: "unknown" };
  return { verdict: "no", evidence: fromTag(place, `cuisine=${place.tags.cuisine}`) };
}

/** "not another pizzeria": only a place that names its cuisine is surely something else. */
function checkNoCuisine(place: Place, cuisine: string[]): Says {
  const is = checkCuisine(place, cuisine);
  return is.verdict === "unknown" ? is : { ...is, verdict: is.verdict === "yes" ? "no" : "yes" };
}

/** "no dogs": what usually is so is no proof of the opposite. */
function opposite(says: Says): Says {
  if (says.likely) return { verdict: "unknown" };
  return says.verdict === "unknown"
    ? says
    : { ...says, verdict: says.verdict === "yes" ? "no" : "yes" };
}

/** How far a place is from fitting: a no is worse than two unknowns, wishes "if possible" little. */
const cost = (checks: AskCheck[]) =>
  checks.reduce((sum, c) => {
    const weight = isOptional(c) ? 0.1 : 1;
    return (
      sum +
      weight *
        (c.verdict === "yes" ? (c.likely === "kitchen" ? 0.15 : 0) : c.verdict === "no" ? 2.5 : 1)
    );
  }, 0);

function isOptional({ wish }: AskCheck): boolean {
  switch (wish.type) {
    case "trait":
      return !!wish.optional;
    case "nearby":
      return !!wish.nearby.optional;
    case "price":
      return !!wish.price.optional;
    case "open":
    case "kitchen":
      return !!wish.time.optional;
    default:
      return false;
  }
}

const box = (lon: number, lat: number, m: number): Box => {
  const dLat = m / 111_000;
  const dLon = dLat / Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
};

/** Where one goes for a coffee, if the question names no kind of place. */
const FOR_COFFEE = ["amenity=cafe", "amenity=fast_food", "shop=bakery"];
const SERVING = ["restaurant", "bar", "pub", "biergarten", "food_court"].map((v) => `amenity=${v}`);
/** "Coffee under €4": a bar's price is an answer too. A kind that was named stays that kind. */
const kindsFor = ({ find, price }: AskStop): string[] =>
  price?.of === "coffee" && FOR_COFFEE.every((f) => find.includes(f))
    ? [...new Set([...find, ...SERVING])]
    : find;

/** A place has it too if it is right beside it: the beer garden's playground is an object of its own. */
const BESIDE: Partial<Record<TraitId, { indoors: AskNearby; outdoors: AskNearby }>> = {
  playArea: {
    indoors: { find: ["leisure=playground"], traits: [], withinM: 30 },
    // (measured from the middle of a big one)
    outdoors: { find: ["leisure=playground"], traits: [], withinM: 80 },
  },
};

/** So many times the way is worth a look if nothing fits nearer. */
const FURTHER = 3;
/**
 * All the work one request can ask for, however many stops and places to look at it has: distances
 * between neighbours, and places read. Everybody waits for it (one thread), about two seconds.
 */
const MOST: Work = { measured: 700_000, read: 40_000 };
interface Work {
  measured: number;
  read: number;
}
/**
 * The same for finding the places, shared by the stops: how many are read, how many parts of a
 * way or an outline they are held against, and how many of the nearest are looked at.
 */
const SHARE: Share = { spots: 200_000, parts: 5_000_000, places: 10_000 };
/** And how many lines of menus are held against a dish, shared by the stops. */
const MENU_LINES = 1_200_000;
/** Looking up one kind in one square is as much work as so many distances. */
const A_LOOK = 20;
interface Share {
  spots: number;
  parts: number;
  places: number;
}

/** A place close by, seen for itself: the same for everything it is close to. */
interface Neighbour {
  says: Says;
  cost: number;
}

/** What one request has looked up already: places share their neighbours, and rings their places. */
export class Lookups {
  private readonly store: Store;
  private readonly left: Work;
  private readonly squares = new Map<string, Spot[]>();
  private readonly edges = new Map<number, Array<{ lon: number; lat: number }>>();
  private readonly rows = new Map<number, Row>();
  private readonly places = new Map<number, Known>();
  private readonly offs = new Map<Where, Map<number, number>>();
  private readonly neighbours = new Map<AskNearby, Map<number, Neighbour>>();
  private readonly checked = new Map<AskStop, Map<number, AskCheck[]>>();

  constructor(store: Store, most: Partial<Work> = {}) {
    this.store = store;
    this.left = { ...MOST, ...most };
  }

  private row = ({ row }: Spot): Row =>
    once(this.rows, row, () => {
      this.left.read--;
      return this.store.read(row);
    });

  known = (p: Row): Known => once(this.places, p.row, () => this.store.known(p));

  checks = (stop: AskStop, p: Row, check: () => AskCheck[]): AskCheck[] =>
    once(
      once(this.checked, stop, () => new Map()),
      p.row,
      check,
    );

  neighboursOf = (wish: AskNearby): Map<number, Neighbour> =>
    once(this.neighbours, wish, () => new Map());

  /** The places in reach with how far they are, the nearest first; `share` is what it may cost. */
  *within(
    kinds: string[],
    where: Where,
    nearer: number,
    share: Share,
  ): Generator<{ p: Row; off: number }> {
    const offs = once(this.offs, where, () => new Map());
    const near: Array<Spot & { off: number }> = [];
    const from = where.from;
    const spots = this.store.spots(kinds, where.boxes, { work: share, ...(from ? { from } : {}) });
    for (const spot of spots) {
      if (share.parts <= where.parts) break;
      const off = once(offs, spot.row, () => where.distance(spot.lon, spot.lat) ?? -1);
      // (as the client was told it: "52 m" isn't closer than 52 m)
      if (off >= 0 && Math.round(off) < nearer) near.push({ ...spot, off });
    }
    share.parts -= where.parts;
    where.parts = 0;
    near.sort((a, b) => a.off - b.off);
    for (const spot of near.slice(0, share.places)) yield { p: this.row(spot), off: spot.off };
  }

  /**
   * The places of these kinds around another one, and where they come closest; undefined if that is
   * too much work. Both can be big: a café at the gate of a park isn't far from the park. What is
   * smaller is known by its middle only, and an edge by its points: `about` says that one may
   * still be close enough.
   */
  around(find: string[], place: Known, within: number) {
    const own = [place, ...once(this.edges, place.row, () => this.store.edgeOf(place.row))];
    this.left.measured -= own.length;
    // the squares it comes close to, each with the points of it that do
    const squares = new Map<string, Array<{ lon: number; lat: number }>>();
    for (const at of own) {
      const [w, s, e, n] = box(at.lon, at.lat, within + EDGE_M / 2);
      for (let x = Math.floor(w / SQUARE); x <= Math.floor(e / SQUARE); x++)
        for (let y = Math.floor(s / SQUARE); y <= Math.floor(n / SQUARE); y++)
          once(squares, `${x} ${y}`, () => []).push(at);
    }
    const best = new Map<number, Spot & { m: number }>();
    for (const [key, points] of squares) {
      if (this.left.measured < 0 || this.left.read < 0) return undefined;
      const [x, y] = key.split(" ").map(Number) as [number, number];
      const square = once(this.squares, `${key} ${find.join()}`, () => this.square(find, x, y));
      this.left.measured -= square.length * points.length;
      for (const spot of square) {
        if (spot.row === place.row) continue;
        for (const { lon, lat } of points) {
          const m = distanceLonLatM(lon, lat, spot.lon, spot.lat);
          if (m <= within + EDGE_M / 2 && m < (best.get(spot.row)?.m ?? Infinity))
            best.set(spot.row, { ...spot, m });
        }
      }
    }
    if (this.left.measured < 0) return undefined;
    const all = [...best.values()];
    const near = all.filter((spot) => spot.m <= within);
    return {
      near: near.map((spot) => ({ ...spot, p: this.row(spot) })),
      about: all.length > near.length,
    };
  }

  private square(find: string[], x: number, y: number): Spot[] {
    this.left.measured -= find.length * A_LOOK;
    return this.store.inSquare(find, x, y);
  }
}

function once<K, V>(kept: Map<K, V>, key: K, make: () => V): V {
  let value = kept.get(key);
  if (value === undefined) {
    value = make();
    kept.set(key, value);
  }
  return value;
}

const SEASONS = ["winter", "spring", "summer", "autumn"];
/** Outdoor pools are open from May to September, a few weeks more or less. */
const POOL_MONTHS = [4, 5, 6, 7, 8];
/** A fountain that is switched off in winter isn't there in winter, and nobody swims outside. */
const outOfSeason = (t: Record<string, string>, now: Date) => {
  if (isOutdoorPool(t) && !t.opening_hours && !POOL_MONTHS.includes(now.getMonth())) return true;
  const listed = (t.seasonal ?? "").split(";").filter((s) => SEASONS.includes(s));
  const season = SEASONS[Math.floor(((now.getMonth() + 1) % 12) / 3)] as string;
  return listed.length > 0 && !listed.includes(season);
};

export class Engine {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  /** `when`: the time of the whole question, a place that is closed then is no use. */
  private nearby(place: Known, wish: AskNearby, clock: Clock, look: Lookups, when?: AskTime): Says {
    const around = look.around(wish.find, place, wish.withinM);
    if (!around) return { verdict: "unknown" };
    let best: (Neighbour & { p: Place; m: number; lon: number; lat: number }) | undefined;
    const seen = look.neighboursOf(wish);
    for (const { p, m, lon, lat } of around.near) {
      const n = once(seen, p.row, () => this.neighbour(look.known(p), wish, clock, look, when));
      if (best && (best.cost < n.cost || (best.cost === n.cost && best.m <= m))) continue;
      best = { ...n, p, m, lon, lat };
    }
    // (behind the edge of what we have there may be one)
    const [w, s, east, n] = this.store.area;
    const [west, south, right, north] = box(place.lon, place.lat, wish.withinM);
    const atEdge = west < w || south < s || right > east || north > n;
    if (!best) return { verdict: around.about || atEdge ? "unknown" : "no" };
    const { says, p, m, lon, lat } = best;
    return {
      ...says,
      detail: {
        place: {
          ...(p.tags.name ? { name: p.tags.name } : {}),
          id: p.id,
          ...{ lat, lon },
          distanceM: Math.round(m),
        },
      },
    };
  }

  private neighbour(
    p: Known,
    wish: AskNearby,
    clock: Clock,
    look: Lookups,
    when?: AskTime,
  ): Neighbour {
    const checks = this.traits(p, wish.traits, clock, look, wish.time ?? when);
    const time = wish.time ?? when;
    if (time) {
      const open = checkOpen(p, time, clock, false);
      if (wish.time || open.verdict === "no")
        checks.push({ wish: { type: "open", time }, ...open });
      if (wish.time?.kitchen)
        checks.push({ wish: { type: "kitchen", time }, ...checkOpen(p, time, clock, true) });
    }
    const needed = checks.filter((x) => !isOptional(x));
    const verdict =
      (["no", "unknown"] as const).find((v) => needed.some((x) => x.verdict === v)) ?? "yes";
    // one that is only likely makes all of it only likely
    const shown =
      (verdict === "yes" ? needed.find((x) => x.likely) : undefined) ??
      needed.find((x) => x.verdict === verdict && x.evidence);
    const kind = kindsOf(p.tags).find((k) => wish.find.includes(k)) ?? "";
    return {
      cost: cost(checks),
      says: {
        verdict,
        ...(shown?.likely ? { likely: shown.likely } : {}),
        // (what is close by is a fact, but it doesn't prove the wish that nobody speaks of)
        ...(verdict === "unknown" ? {} : { evidence: shown?.evidence ?? fromTag(p, kind) }),
      },
    };
  }

  private traits(
    place: Known,
    traits: AskTrait[],
    clock: Clock,
    look: Lookups,
    time?: AskTime,
  ): AskCheck[] {
    return traits.map(({ id, optional, not }) => {
      let says = checkTrait(place, id, clock.now);
      // "live music tonight": that there is some at times doesn't say when, and pages name the days
      // in too many ways ("not in July", "every other Friday") to read them
      if (id === "liveMusic" && time && !time.optional && says.verdict === "yes")
        says = { verdict: "unknown" };
      const outdoors = kindsOf(place.tags).includes("amenity=biergarten");
      const beside = BESIDE[id]?.[outdoors ? "outdoors" : "indoors"];
      if (says.verdict === "unknown" && beside) {
        const near = this.nearby(place, beside, clock, look);
        if (near.verdict === "yes") says = near;
      }
      return {
        wish: { type: "trait", id, ...(optional ? { optional } : {}), ...(not ? { not } : {}) },
        ...(not ? opposite(says) : says),
      };
    });
  }

  checks(place: Known, stop: AskStop, clock: Clock, look = new Lookups(this.store)): AskCheck[] {
    const out: AskCheck[] = [];
    if (stop.cuisine?.length)
      out.push({
        wish: { type: "cuisine", cuisine: stop.cuisine },
        ...checkCuisine(place, stop.cuisine),
      });
    if (stop.not?.cuisine)
      out.push({
        wish: { type: "cuisine", cuisine: stop.not.cuisine, not: true },
        ...checkNoCuisine(place, stop.not.cuisine),
      });
    if (stop.dish?.length)
      out.push({
        wish: { type: "dish", dish: stop.dish },
        ...checkDish(place, stop.dish, stop, clock),
      });
    for (const trait of this.traits(place, stop.traits, clock, look, stop.time)) {
      const check = inOne(trait, place, eaten(stop, place), clock);
      out.push(check);
      // (and the döner's proof is that line, too)
      const food = out.find((c) => c.wish.type === "dish");
      if (check !== trait && check.evidence && food)
        Object.assign(food, { evidence: check.evidence, detail: check.detail });
    }
    if (stop.price)
      out.push({
        wish: { type: "price", price: stop.price },
        ...checkPrice(place, stop.price, eaten(stop, place), clock),
      });
    if (stop.time) {
      out.push({
        wish: { type: "open", time: stop.time },
        ...checkOpen(place, stop.time, clock, false, morningOf(stop)),
      });
      if (stop.time.kitchen)
        out.push({
          wish: { type: "kitchen", time: stop.time },
          ...checkOpen(place, stop.time, clock, true, morningOf(stop)),
        });
    }
    for (const nearby of stop.nearby)
      out.push({
        wish: { type: "nearby", nearby },
        ...this.nearby(place, nearby, clock, look, stop.time),
      });
    // (what a dish costs in Kreuzlingen is in francs, whoever asks in Konstanz)
    for (const { detail } of out)
      if (detail?.price !== undefined && !detail.currency) {
        const currency = currencyAt(place.lon, place.lat);
        if (currency) detail.currency = currency;
      }
    return out;
  }

  answer(request: AskAnswerRequest, { now, holidays }: Clock): AskAnswer {
    const area = this.store.area;
    const currency = currencyAt(...request.around);
    const { query } = request;
    const isInside = ([x, y]: [number, number]) =>
      x >= area[0] && x <= area[2] && y >= area[1] && y <= area[3];
    // ("under 15" is in the money of where that stop is)
    const asked = query.stops.map((stop, i) => {
      if (!stop.price) return stop;
      const { among: _, ...price } = stop.price;
      const currency = currencyOf(
        stop.price,
        currencyAt(...(request.looks?.[i] ?? request).around),
      );
      return { ...stop, price: { ...price, ...(currency ? { currency } : {}) } };
    });
    const look = new Lookups(this.store);
    const before = (request.except ?? []).flatMap((id) => this.store.byRef(id) ?? []);
    const ways = new Map<AskLook, Where | undefined>();
    let inside = false;
    const stops = asked.map((stop, i): AskStopAnswer => {
      const at = request.looks?.[i] ?? request;
      const after = stopBefore(query.stops, i);
      const cheapest = query.sort === "price";
      const { back } = query;
      const more = { ...(after ? { after } : {}), ...(back ? { back } : {}) };
      const clock: Clock = { now, holidays, cheapest, ...more };
      // (compared is the last stop, with the place that was there before)
      const last = i === asked.length - 1;
      const than = last ? { nearer: request.nearerThanM, before } : {};
      const { nearer } = than;
      const n = asked.length;
      const share = { spots: SHARE.spots / n, parts: SHARE.parts / n, places: SHARE.places / n };
      if (!ways.has(at)) {
        const line = at.route && decodePolyline(at.route.polyline, 6);
        const reached = at.reach && reachOf(at.reach, at.around);
        inside ||= reached
          ? isInside(at.around) ||
            reached.boxes.some(
              ([w, s, e, n]) => w <= area[2] && e >= area[0] && s <= area[3] && n >= area[1],
            )
          : (line ?? [at.around]).some(isInside);
        ways.set(at, reached ?? (line && at.route && corridor(line, at.route.withinM, area)));
      }
      const along = ways.get(at);
      if (along) return this.stop(stop, request, clock, look, along, share, than);
      const [lon, lat] = at.around;
      const seen = at.radiusM;
      const look1 = (radius: number) =>
        this.stop(stop, request, clock, look, circle(lon, lat, radius), share, than);
      if (seen) {
        // "at most so far" is no wish that may be stretched: what lies behind it is said apart
        const here = look1(seen);
        const all = here.fits.some((p) => p.checks.every((c) => c.verdict === "yes"));
        if (all || (nearer !== undefined && nearer <= seen)) return here;
        const wider = look1(seen * FURTHER);
        const further = wider.fits
          .filter((p) => p.distanceM > seen)
          // (beside one that fits only a better one is worth the way)
          .filter((p) => !here.fits.length || p.checks.every((c) => c.verdict === "yes"));
        const closest = here.fits.length || here.closest.length ? here.closest : wider.closest;
        return { ...here, closest, ...(further.length ? { further: further.slice(0, 10) } : {}) };
      }
      const rings = [2000, 5000, 15_000].filter(
        (_, n, all) => nearer === undefined || n === 0 || (all[n - 1] as number) < nearer,
      );
      let answer: AskStopAnswer = { fits: [], closest: [], looked: 0 };
      let further = false;
      for (const [n, radius] of rings.entries()) {
        const wider = look1(radius);
        // (the work is used up: what the wider look had no time for, the closer one knows)
        if (wider.fits.length < answer.fits.length || wider.looked < answer.looked) break;
        answer = wider;
        const { fits } = answer;
        // a choice is better than one good answer, but not one from the next town
        const enough = fits.length >= (n > 0 ? 1 : 3);
        // "if possible" is worth one look further
        const wished = fits.some((p) => p.checks.every((c) => c.verdict === "yes"));
        if (enough && (wished || further)) break;
        further = enough;
      }
      return answer;
    });
    return {
      stops,
      area,
      ...(currency ? { currency } : {}),
      ...(inside ? {} : { outside: true as const }),
    };
  }

  private stop(
    stop: AskStop,
    request: AskAnswerRequest,
    clock: Clock,
    look: Lookups,
    where: Where,
    share: Share,
    { nearer = Infinity, before = [] }: { nearer?: number | undefined; before?: Place[] },
  ): AskStopAnswer {
    const limit = Math.min(50, request.limit ?? 20);
    const kinds = kindsFor(stop);
    // ("dm" isn't in "Grundmann")
    const whole = (n: string) => ` ${words(n).trim()} `;
    const name = stop.name === undefined ? undefined : whole(stop.name);
    const called = (p: Place, name: string) => {
      const part = name.length > 6 ? name.trim() : name;
      return (
        !!name.trim() && [p.tags.name, p.tags.brand].some((n) => words(n ?? "").includes(part))
      );
    };
    const notNames = (stop.not?.names ?? []).map(whole);
    const notKinds = stop.not?.find ?? [];
    const found: Array<{
      p: Place;
      distance: number;
      checks: AskCheck[];
      cost: number;
      order: number;
    }> = [];
    let looked = 0;
    let lines = MENU_LINES / request.query.stops.length;
    const { sort } = request.query;
    // an hour by train away everything is in reach: what is known for something comes first
    const trip = !!where.stops && !sort;
    for (const { p, off: distance } of look.within(kinds, where, nearer, share)) {
      if (outOfSeason(p.tags, clock.now) || (name !== undefined && !called(p, name))) continue;
      if (before.some((b) => p.id === b.id || isTwin(p, b))) continue;
      if (notNames.some((n) => called(p, n))) continue;
      if (notKinds.length && kindsOf(p.tags).some((k) => notKinds.includes(k))) continue;
      // (the nearest come first: the answer says how many were looked at)
      if (lines <= 0) break;
      looked++;
      // another cuisine isn't "closest", it is something else
      if (stop.cuisine?.length && checkCuisine(p, stop.cuisine).verdict === "no") continue;
      if (stop.not?.cuisine && checkCuisine(p, stop.not.cuisine).verdict === "yes") continue;
      const checks = look.checks(stop, p, () => this.checks(look.known(p), stop, clock, look));
      if (stop.dish) lines -= look.known(p).dishes.length * stop.dish.length;
      const price = checks.find((c) => c.wish.type === "price")?.detail?.price;
      found.push({
        // Overture's kinds are often wrong (a perfumery as a florist): those after OSM's; and
        // the castle with a name before a piece of some wall
        cost: cost(checks) + (p.id.startsWith("o") ? 0.05 : 0) + (isNameless(p.tags) ? 0.03 : 0),
        order:
          sort === "price"
            ? (price ?? 1e4) * 1e8 + distance
            : trip
              ? distance - renown(p.tags) * 1e6
              : distance,
        p,
        distance,
        checks,
      });
    }
    // what we didn't understand nobody checked: then no place is sure to fit
    // (and "cheapest first" is no answer where no price is asked about: none is known then)
    const vain = sort === "price" && !request.query.stops.some((s) => s.price);
    const outing = !!where.stops || !!request.query.back;
    const all = !request.query.notUnderstood.length && !request.unsure && !vain;
    const fits = (f: (typeof found)[number]) =>
      all &&
      f.checks.every(
        (c) =>
          c.verdict === "yes" ||
          // (nobody takes a train to a door that is closed, asked or not)
          (isOptional(c) && !(outing && c.wish.type === "open" && c.verdict === "no")),
      );
    const byPrice = new Set(sort === "price" ? found.filter(fits) : []);
    // (what a source is worth, or how far it is, comes after what was asked for)
    found.sort(
      (a, b) =>
        Number(byPrice.has(b)) - Number(byPrice.has(a)) ||
        (byPrice.has(a) ? a.order - b.order : 0) ||
        a.cost - b.cost ||
        a.order - b.order,
    );
    const show = (f: (typeof found)[number]) => toPlace(f.p, kinds, f.distance, f.checks);
    const shown: Place[] = [];
    /** The first ones worth showing: each once, and none that is closed until spring. */
    const best = (list: typeof found, most: number) => {
      const out: AskPlace[] = [];
      for (const f of list) {
        if (out.length >= most) break;
        const hours = f.p.tags.opening_hours;
        const at = clock.holidays(f.p.lon, f.p.lat);
        if (hours && closedForNow(hours, clock.now, f.p, at)) continue;
        if (shown.some((p) => isTwin(p, f.p))) continue;
        shown.push(f.p);
        out.push(show(f));
      }
      return out;
    };
    const good = best(found.filter(fits), limit);
    return {
      fits: good,
      // of a long list of places that nobody says anything about, a few are enough
      closest: best(
        found.filter((f) => !fits(f)),
        Math.min(good.length ? 5 : 10, limit),
      ),
      looked,
    };
  }
}

/** Signs that people go there: an article about it, a sight to visitors, hours or a page of its own. */
const renown = (t: Record<string, string>) =>
  Number(!!(t.wikipedia || t.wikidata)) +
  // (not a hotel)
  Number(/^(attraction|museum|gallery|zoo|theme_park|aquarium|viewpoint)$/.test(t.tourism ?? "")) +
  Number(!!(t.opening_hours || t.website || t["contact:website"]));

/** (A pool without a name is most often a house's or a hotel's.) */
const isNameless = (t: Record<string, string>) =>
  !t.name &&
  (!!t.historic ||
    t.leisure === "swimming_pool" ||
    /^(attraction|museum|gallery|zoo|theme_park)$/.test(t.tourism ?? ""));

/** The bench beside the bench, a pool's second basin, a pharmacy mapped twice. */
const TWINS_M = 60;
const NAMED_TWINS_M = 100;
function isTwin(a: Place, b: Place): boolean {
  if (fold(a.tags.name ?? "") !== fold(b.tags.name ?? "")) return false;
  const most = a.tags.name ? NAMED_TWINS_M : TWINS_M;
  return distanceLonLatM(a.lon, a.lat, b.lon, b.lat) <= most;
}

function toPlace(p: Place, kinds: string[], distance: number, checks: AskCheck[]): AskPlace {
  const t = p.tags;
  const address = [
    [t["addr:street"], t["addr:housenumber"]].filter(Boolean).join(" "),
    t["addr:city"],
  ]
    .filter(Boolean)
    .join(", ");
  return {
    id: p.id,
    kind: kindsOf(t).find((k) => kinds.includes(k)) ?? "",
    ...(t.name ? { name: t.name } : {}),
    lat: p.lat,
    lon: p.lon,
    ...(address ? { address } : {}),
    distanceM: Math.round(distance),
    ...(t["overture:source"] ? { credit: t["overture:source"] } : {}),
    checks,
  };
}

/** Where to look: boxes for the index, and the distance, undefined for too far. */
interface Where {
  boxes: Box[];
  /** What is closest to there is looked at first. */
  from?: [lon: number, lat: number];
  /** Set: by train, all that is around the stops one gets to in time. */
  stops?: true;
  /** How many parts of a way or an outline each distance looks at, at most. */
  bends?: number;
  /** How many all distances so far looked at. */
  parts: number;
  distance: (lon: number, lat: number) => number | undefined;
}

const circle = (lon: number, lat: number, radius: number): Where => ({
  parts: 0,
  boxes: [box(lon, lat, radius)],
  from: [lon, lat],
  distance: (x, y) => {
    const m = distanceLonLatM(lon, lat, x, y);
    return m <= radius ? m : undefined;
  },
});

/** What one gets to in time: inside the area, or a walk from one of the stops. */
export function reachOf({ rings = [], stops = [] }: AskReach, [lon, lat]: [number, number]): Where {
  const outlines = outlinesOf(rings.map((ring) => decodePolyline(ring, 6)));
  // the stops by squares, so that each place only looks at those around it
  const squares = new Map<string, Array<[number, number, number]>>();
  const square = (v: number) => Math.floor(v / REACH_SQUARE);
  for (const [x, y, r] of stops) {
    const [w1, s1, e1, n1] = box(x, y, r);
    for (let i = square(w1); i <= square(e1); i++)
      for (let j = square(s1); j <= square(n1); j++)
        once(squares, `${i} ${j}`, () => []).push([x, y, r]);
  }
  const inside = (x: number, y: number) => {
    // (an area in an area is a hole)
    let odd = false;
    for (const { box, ring } of outlines) {
      if (!isIn(box, x, y)) continue;
      where.parts += ring.length;
      if (within(ring, x, y)) odd = !odd;
    }
    if (odd) return true;
    const near = squares.get(`${square(x)} ${square(y)}`) ?? [];
    where.parts += near.length;
    return near.some(([a, b, r]) => distanceLonLatM(a, b, x, y) <= r);
  };
  // (between two towns on the line nothing has to be read: only the squares, joined to columns)
  const columns = new Map<number, number[]>();
  for (const key of squares.keys()) {
    const [i, j] = key.split(" ").map(Number) as [number, number];
    once(columns, i, () => []).push(j);
  }
  const boxes: Box[] = [];
  if (outlines.length)
    boxes.push(
      around(
        outlines.flatMap(
          ({ box: [w, s, e, n] }): Array<[number, number]> => [
            [w, s],
            [e, n],
          ],
        ),
      ),
    );
  // (not the next square's own edge: that would be another column to read)
  for (const [i, all] of columns)
    for (const [from, to] of runs(all))
      boxes.push([
        i * REACH_SQUARE,
        from * REACH_SQUARE,
        (i + 1) * REACH_SQUARE - 1e-9,
        (to + 1) * REACH_SQUARE - 1e-9,
      ]);
  const where: Where = {
    boxes,
    from: [lon, lat],
    parts: 0,
    bends: outlines.reduce((sum, { ring }) => sum + ring.length, 0),
    ...(stops.length ? { stops: true as const } : {}),
    distance: (x, y) => (inside(x, y) ? distanceLonLatM(lon, lat, x, y) : undefined),
  };
  return where;
}
const REACH_SQUARE = 0.02;

const isIn = ([w, s, e, n]: Box, x: number, y: number) => x >= w && x <= e && y >= s && y <= n;

/** So many corners of outlines are held against every place. */
const CORNERS = 1500;
function outlinesOf(rings: Array<Array<[number, number]>>) {
  for (let bend = BEND_M; ; bend *= 2) {
    const thin = rings.map((ring) => thinned(ring, bend)).filter((ring) => ring.length > 2);
    if (thin.reduce((sum, ring) => sum + ring.length, 0) <= CORNERS)
      return thin.map((ring) => ({ ring, box: around(ring) }));
  }
}

/** Without the points that are closer than that to the one before. */
function thinned(line: Array<[number, number]>, bend: number): Array<[number, number]> {
  let last: [number, number] | undefined;
  return line.filter((p) => {
    if (last && distanceLonLatM(...last, ...p) < bend) return false;
    last = p;
    return true;
  });
}

/** The box around some points. */
function around(points: Array<[number, number]>): Box {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  }
  return [w, s, e, n];
}

/** 3, 4, 5, 9 → from 3 to 5, and 9. */
function runs(numbers: number[]): Array<[from: number, to: number]> {
  const out: Array<[number, number]> = [];
  for (const n of numbers.sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && n <= last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
}

function within(ring: Array<[number, number]>, x: number, y: number): boolean {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i] as [number, number];
    const [bx, by] = ring[j] as [number, number];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd;
  }
  return odd;
}

/** Bends closer together than this don't change what is on the way. */
const BEND_M = 20;
/** So many are measured for every place. A real way through a region has a few hundred. */
const BENDS = 1500;

type Part = [ax: number, ay: number, bx: number, by: number];
/** A long way is read in pieces: the box around Munich to Hamburg is all of Germany. */
const PIECES = 200;
function piecesOf(parts: Part[], within: number): Array<{ box: Box; parts: Part[] }> {
  for (let size = 0.05; ; size *= 2) {
    const out: Array<{ box: Box; parts: Part[] }> = [];
    for (const part of parts) {
      const [ax, ay, bx, by] = part;
      const last = out.at(-1);
      const [w, s, e, n] = last?.box ?? [ax, ay, ax, ay];
      const more = around([
        [w, s],
        [e, n],
        [ax, ay],
        [bx, by],
      ]);
      if (last && more[2] - more[0] <= size && more[3] - more[1] <= size) {
        last.box = more;
        last.parts.push(part);
      } else
        out.push({
          box: around([
            [ax, ay],
            [bx, by],
          ]),
          parts: [part],
        });
    }
    if (out.length > PIECES) continue;
    for (const piece of out) {
      const [w, s, e, n] = piece.box;
      // (further from the equator a degree is shorter: the wider of both ends)
      const ends = [box(w, s, within), box(w, n, within), box(e, s, within), box(e, n, within)];
      piece.box = around(
        ends.flatMap(
          ([a, b, c, d]): Array<[number, number]> => [
            [a, b],
            [c, d],
          ],
        ),
      );
    }
    return out;
  }
}

/** The parts of a way in the area, both sides of it; the distance is the one off it. */
export function corridor(line: Array<[number, number]>, within: number, area: Box): Where {
  const [w0, s0] = box(area[0], area[1], within);
  const [, , e0, n0] = box(area[2], area[3], within);
  let parts: Part[] = [];
  for (let bend = BEND_M; ; bend *= 2) {
    parts = [];
    let [ax, ay] = line[0] ?? [0, 0];
    for (const [i, [x, y]] of line.entries()) {
      if (i < line.length - 1 && distanceLonLatM(ax, ay, x, y) < bend) continue;
      if (
        Math.max(ax, x) >= w0 &&
        Math.min(ax, x) <= e0 &&
        Math.max(ay, y) >= s0 &&
        Math.min(ay, y) <= n0
      )
        parts.push([ax, ay, x, y]);
      [ax, ay] = [x, y];
    }
    if (parts.length <= BENDS || bend > within) break;
  }
  parts = parts.slice(0, BENDS);
  const pieces = piecesOf(parts, within);
  const where: Where = {
    boxes: pieces.map((p) => p.box),
    bends: parts.length,
    parts: 0,
    distance: (x, y) => {
      const kx = Math.cos((y * Math.PI) / 180) * 111_195;
      const ky = 111_195;
      let best = Infinity;
      for (const { box, parts } of pieces) {
        if (!isIn(box, x, y)) continue;
        where.parts += parts.length;
        for (const [ax, ay, bx, by] of parts) {
          const [px, py] = [(x - ax) * kx, (y - ay) * ky];
          const [dx, dy] = [(bx - ax) * kx, (by - ay) * ky];
          const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
          const [ox, oy] = [px - t * dx, py - t * dy];
          best = Math.min(best, ox * ox + oy * oy);
        }
      }
      const m = Math.sqrt(best);
      return m <= within ? m : undefined;
    },
  };
  return where;
}

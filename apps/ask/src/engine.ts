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
import { distanceLonLatM } from "@openwebmap/shared/geo";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { currencyAt } from "./area.ts";
import { fold } from "./extract/match.ts";
import { mains } from "./extract/menu.ts";
import type { Dish, Place, Source } from "./facts.ts";
import { kindsOf, NAMESAKES } from "./places.ts";
import { type Box, type Known, type Row, type Spot, SQUARE, type Store } from "./store.ts";
import { isOutdoorPool, type TagFact, traitFromTags } from "./tags.ts";
import { closedForNow, type Holidays, openThen } from "./time.ts";
import { TRAFFIC } from "./traffic-noise.ts";

/**
 * Answers a query from the store, and only from it: every wish is checked for every place, and
 * a check without a stored fact is `unknown`. No model, no guessing.
 */

export interface Clock {
  now: Date;
  holidays: (lon: number, lat: number) => Holidays;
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

function checkOpen(place: Known, time: AskTime, clock: Clock, kitchen: boolean): Says {
  const read = (value: string, evidence: AskEvidence): Says => {
    const then = openThen(value, time, clock.now, place, clock.holidays(place.lon, place.lat));
    return {
      verdict: then.verdict,
      evidence,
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
  // a playground has no hours because it is always there
  const always = said.evidence || kitchen ? undefined : ALWAYS_THERE(place.tags);
  if (always) return { verdict: "yes", likely: "always", evidence: fromTag(place, always) };
  if (!kitchen || said.evidence) return said;
  const open = checkOpen(place, time, clock, false);
  // a closed place has a closed kitchen, and a snack bar is open to sell food
  if (open.verdict === "no") return open;
  if (open.verdict === "yes" && place.tags.amenity === "fast_food")
    return { ...open, likely: "kitchen" };
  return { verdict: "unknown" };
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
  return w.length > 4 ? text.includes(w) : new RegExp(` ${w}(s|en|n|e)? `).test(text);
};
const hasDish = (d: Dish, dish: string[]) => {
  const text = words(`${d.name} ${d.text}`);
  return dish.some((w) => speaks(text, w));
};

/** Called that, rather than served with it; not the children's portion if there is another. */
function withDish(menu: Dish[], dish: string[]): Dish[] {
  const all = menu.filter((d) => hasDish(d, dish));
  const named = all.filter((d) => dish.some((w) => speaks(words(d.name), w)));
  const list = named.length ? named : all;
  const grown = list.filter((d) => d.course !== "kids" && d.course !== "side");
  return grown.length ? grown : list;
}

/** Never a no: a dish that isn't on the menu we read may be on another one. */
function checkDish(place: Known, dish: string[], now: Date): Says {
  const menu = place.dishes.filter((d) => fresh(d.seen, now));
  const found = withDish(menu, dish)[0];
  if (found) return { verdict: "yes", evidence: fromSite(found), detail: priced(found) };
  const mention = place.facts.find(
    (f) => f.type === "mention" && dish.some((w) => speaks(` ${f.value} `, w)),
  );
  if (mention) return { verdict: "yes", evidence: fromSite(mention) };
  for (const key of ["cuisine", "name", "description"]) {
    const value = place.tags[key];
    if (value && dish.some((w) => speaks(words(value), w)))
      return { verdict: "yes", evidence: fromTag(place, `${key}=${value}`) };
  }
  return { verdict: "unknown" };
}

/** What "a coffee" is, the plain cup first. */
const COFFEE = [
  /(^|\P{L})(tasse )?(kaffee|coffee|koffie|caf[eé]( cr[eè]me?a?)?|americano|filterkaffee)(?!\p{L})/iu,
  /cappuccino/i,
  /espresso|crema/i,
];
/** So many (or so large a share) have to fit the budget: one soup doesn't make a place cheap. */
const ENOUGH = 3;

function checkPrice(place: Known, price: AskPrice, stop: AskStop, now: Date): Says {
  if (price.of === "entry") {
    const free = tagSays(place, traitFromTags("free", place.tags));
    if (free?.likely) return free;
    if (free?.verdict === "yes") return { ...free, detail: { price: 0 } };
    const [, charge, unit] =
      /^(\d+(?:[.,]\d+)?)\s?(€|EUR|CHF|CZK|Kč|DKK)?$/i.exec(place.tags.charge ?? "") ?? [];
    if (!charge) return { verdict: "unknown" };
    const paidIn = unit
      ? ({ "€": "EUR", KČ: "CZK" }[unit.toUpperCase()] ?? unit.toUpperCase())
      : currencyAt(place.lon, place.lat);
    // nobody here knows what a crown is worth today
    if (price.currency && paidIn !== price.currency) return { verdict: "unknown" };
    const paid = Number(charge.replace(",", "."));
    return {
      verdict: paid <= price.max ? "yes" : "no",
      evidence: fromTag(place, `charge=${place.tags.charge}`),
      detail: { price: paid },
    };
  }
  if (price.currency && currencyAt(place.lon, place.lat) !== price.currency)
    return { verdict: "unknown" };
  const menu = place.dishes.filter((d) => fresh(d.seen, now));
  if (price.of === "coffee") {
    const cups = menu.filter((d) => d.course === "coffee" && d.price >= 1 && d.price < 12);
    const cup = COFFEE.map(
      (re) => cups.filter((d) => re.test(d.name)).sort((a, b) => a.price - b.price)[0],
    ).find(Boolean);
    if (!cup) return { verdict: "unknown" };
    return {
      verdict: cup.price <= price.max ? "yes" : "no",
      evidence: fromSite(cup),
      detail: priced(cup),
    };
  }
  // the price of what was asked for: a vegan dish, a burger
  let list = mains(menu);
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
    const some = withDish(menu, dish).filter((d) => d.course !== "kids");
    if (!some.length) return { verdict: "unknown" };
    only((d) => some.includes(d), menu);
  }
  const wants = (id: TraitId) => stop.traits.some((t) => t.id === id && !t.optional && !t.not);
  const diet = wants("vegan") ? "vegan" : wants("vegetarian") ? "vegetarian" : undefined;
  if (diet && place.tags[`diet:${diet}`] !== "only") {
    // the chicken's price says nothing to somebody who eats vegan
    if (!list.some((d) => d[diet])) return { verdict: "unknown" };
    only((d) => d[diet], list);
  }
  if (!list.length || (!named && list.length < ENOUGH)) return { verdict: "unknown" };
  const cheap = list.filter((d) => d.price <= price.max);
  const verdict: Verdict = !cheap.length
    ? "no"
    : named || cheap.length >= ENOUGH || cheap.length >= list.length / 4
      ? "yes"
      : "unknown";
  // the example: the dearest that still fits is what people mean, not the side salad
  const example = [...(cheap.length ? cheap : list)].sort((a, b) =>
    cheap.length ? b.price - a.price : a.price - b.price,
  )[0] as Dish;
  return { verdict, evidence: fromSite(example), detail: priced(example) };
}

/** How places without a `cuisine` tag tend to be named. */
const CUISINE_NAMES: Record<string, RegExp> = {
  pizza: /pizz/i,
  italian: /pizz|trattoria|osteria|ristorante/i,
  chinese: /china/i,
  japanese: /sushi|ramen/i,
  sushi: /sushi/i,
  indian: /\bindia|tandoori|curry/i,
  thai: /\bthai/i,
  vietnamese: /vietnam|\bpho\b/i,
  kebab: /kebab|kebap|d[öo]ner/i,
  greek: /gyros|taverna/i,
  mexican: /taco|burrito|mexi/i,
  burger: /burger/i,
  asian: /\basia|\bwok\b/i,
  spanish: /tapas|bodega/i,
  ice_cream: /\beis|gelat/i,
};

const [FAR_EAST, MIDDLE_EAST, SOUTH] = [
  "chinese japanese sushi ramen thai vietnamese korean indonesian malaysian noodle",
  "turkish lebanese arab persian syrian kebab falafel",
  "italian pizza greek spanish tapas portuguese",
].map((names) => names.split(" ")) as [string[], string[], string[]];
/** What mappers write for more than one kitchen. */
const BROADER = new Map(
  Object.entries({
    asian: [...FAR_EAST, "indian", "nepalese", "pakistani", ...MIDDLE_EAST],
    oriental: [...FAR_EAST, "indian", ...MIDDLE_EAST],
    middle_eastern: MIDDLE_EAST,
    arab: MIDDLE_EAST,
    mediterranean: [...SOUTH, ...MIDDLE_EAST, "french", "moroccan"],
    latin_american: ["mexican", "tex-mex", "brazilian", "peruvian", "argentinian"],
    balkan: ["croatian", "serbian", "greek", "bosnian"],
    european: [...SOUTH, "french", "german", "austrian", "croatian", "polish", "hungarian"],
  }),
);
const ANY_CUISINE = /^(international|fusion|regional|local|traditional)$/;

function checkCuisine(place: Place, cuisine: string[]): Says {
  const has = (place.tags.cuisine ?? "").split(";").map((c) => c.trim().toLowerCase());
  if (has.some((c) => cuisine.some((w) => c === w || c.startsWith(`${w}_`) || c.endsWith(`_${w}`))))
    return { verdict: "yes", evidence: fromTag(place, `cuisine=${place.tags.cuisine}`) };
  if (cuisine.some((c) => CUISINE_NAMES[c]?.test(place.tags.name ?? "")))
    return { verdict: "yes", evidence: fromTag(place, `name=${place.tags.name}`) };
  // ("asian" may be Chinese, or not)
  if (
    !place.tags.cuisine ||
    has.some((c) => ANY_CUISINE.test(c) || BROADER.get(c)?.some((w) => cuisine.includes(w)))
  )
    return { verdict: "unknown" };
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

const EATING = ["restaurant", "fast_food", "cafe", "bar", "pub", "biergarten", "food_court"].map(
  (v) => `amenity=${v}`,
);
/** A bar can serve it too: with a dish or a coffee's price the kind of place matters less. */
function kindsFor(stop: AskStop): string[] {
  return (stop.dish?.length || stop.price?.of === "coffee") &&
    stop.find.some((f) => EATING.includes(f))
    ? [...new Set([...stop.find, ...EATING])]
    : stop.find;
}

/** A place has it too if it is right beside it: the beer garden's playground is an object of its own. */
const BESIDE: Partial<Record<TraitId, { indoors: AskNearby; outdoors: AskNearby }>> = {
  playArea: {
    indoors: { find: ["leisure=playground"], traits: [], withinM: 30 },
    // (measured from the middle of a big one)
    outdoors: { find: ["leisure=playground"], traits: [], withinM: 80 },
  },
};

/**
 * All the work one request can ask for, however many stops and places to look at it has: distances
 * between neighbours, and places read. Everybody waits for it (one thread), about two seconds.
 */
const MOST: Work = { measured: 1_000_000, read: 40_000 };
interface Work {
  measured: number;
  read: number;
}

/** A place close by, seen for itself: the same for everything it is close to. */
interface Neighbour {
  says: Says;
  cost: number;
}

/** So many of the nearest places are looked at, shared by the stops. */
const MOST_PLACES = 30_000;

/** What one request has looked up already: places share their neighbours, and rings their places. */
export class Lookups {
  private readonly store: Store;
  private readonly left: Work;
  private readonly squares = new Map<string, Row[]>();
  private readonly rows = new Map<number, Row>();
  private readonly places = new Map<number, Known>();
  private readonly offs = new Map<Where, Map<number, number>>();
  private readonly neighbours = new Map<AskNearby, Map<number, Neighbour>>();
  private readonly checked = new Map<AskStop, Map<number, AskCheck[]>>();

  constructor(store: Store, most: Partial<Work> = {}) {
    this.store = store;
    this.left = { ...MOST, ...most };
  }

  /** (The edge of a big one is another spot of the same place.) */
  private row(spot: Spot): Row {
    const known = this.rows.get(spot.row);
    if (known) return { ...known, lon: spot.lon, lat: spot.lat };
    this.left.read--;
    const row = this.store.read(spot);
    this.rows.set(spot.row, row);
    return row;
  }

  known = (p: Row): Known => once(this.places, p.row, () => this.store.known(p));

  checks = (stop: AskStop, p: Row, check: () => AskCheck[]): AskCheck[] =>
    once(
      once(this.checked, stop, () => new Map()),
      p.row,
      check,
    );

  neighboursOf = (wish: AskNearby): Map<number, Neighbour> =>
    once(this.neighbours, wish, () => new Map());

  /** The places in reach with how far they are, the nearest first, `most` at most. */
  *within(
    kinds: string[],
    where: Where,
    nearer: number,
    most: number,
  ): Generator<{ p: Row; off: number }> {
    const offs = once(this.offs, where, () => new Map());
    const near: Array<Spot & { off: number }> = [];
    for (const spot of this.store.spots(kinds, where.boxes)) {
      const off = once(offs, spot.row, () => where.distance(spot.lon, spot.lat) ?? -1);
      // (as the client was told it: "52 m" isn't closer than 52 m)
      if (off >= 0 && Math.round(off) < nearer) near.push({ ...spot, off });
    }
    near.sort((a, b) => a.off - b.off);
    for (const { off, ...spot } of near.slice(0, most)) yield { p: this.row(spot), off };
  }

  /** The places of these kinds around another one; undefined if that is too much work. */
  around(find: string[], { id, lon, lat }: Place, within: number) {
    const [w, s, e, n] = box(lon, lat, within);
    const out: Array<{ p: Row; m: number }> = [];
    for (let x = Math.floor(w / SQUARE); x <= Math.floor(e / SQUARE); x++)
      for (let y = Math.floor(s / SQUARE); y <= Math.floor(n / SQUARE); y++) {
        if (this.left.measured < 0 || this.left.read < 0) return undefined;
        const square = once(this.squares, `${x} ${y} ${find.join()}`, () =>
          this.square(find, x, y),
        );
        this.left.measured -= square.length;
        for (const p of square) {
          const m = distanceLonLatM(lon, lat, p.lon, p.lat);
          if (p.id !== id && m <= within) out.push({ p, m });
        }
      }
    return this.left.measured < 0 ? undefined : out;
  }

  private square(find: string[], x: number, y: number): Row[] {
    // (a little more for what rounds; one on the line belongs to one square only)
    const [w, s, more] = [x * SQUARE, y * SQUARE, SQUARE / 1000];
    const box: Box = [w - more, s - more, w + SQUARE + more, s + SQUARE + more];
    return [...this.store.spots(find, [box]), ...this.store.spots(find, [box], true)]
      .filter((p) => Math.floor(p.lon / SQUARE) === x && Math.floor(p.lat / SQUARE) === y)
      .map((spot) => this.row(spot));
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
  private nearby(place: Place, wish: AskNearby, clock: Clock, look: Lookups, when?: AskTime): Says {
    const around = look.around(wish.find, place, wish.withinM);
    if (!around) return { verdict: "unknown" };
    let best: (Neighbour & { p: Place; m: number }) | undefined;
    const seen = look.neighboursOf(wish);
    for (const { p, m } of around) {
      const n = once(seen, p.row, () => this.neighbour(look.known(p), wish, clock, look, when));
      if (best && (best.cost < n.cost || (best.cost === n.cost && best.m <= m))) continue;
      best = { ...n, p, m };
    }
    if (!best) return { verdict: "no" };
    const { says, p, m } = best;
    return {
      ...says,
      detail: {
        place: {
          ...(p.tags.name ? { name: p.tags.name } : {}),
          id: p.id,
          lat: p.lat,
          lon: p.lon,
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
    const checks = this.traits(p, wish.traits, clock, look);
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

  private traits(place: Known, traits: AskTrait[], clock: Clock, look: Lookups): AskCheck[] {
    return traits.map(({ id, optional, not }) => {
      let says = checkTrait(place, id, clock.now);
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
        ...checkDish(place, stop.dish, clock.now),
      });
    out.push(...this.traits(place, stop.traits, clock, look));
    if (stop.price)
      out.push({
        wish: { type: "price", price: stop.price },
        ...checkPrice(place, stop.price, stop, clock.now),
      });
    if (stop.time) {
      out.push({
        wish: { type: "open", time: stop.time },
        ...checkOpen(place, stop.time, clock, false),
      });
      if (stop.time.kitchen)
        out.push({
          wish: { type: "kitchen", time: stop.time },
          ...checkOpen(place, stop.time, clock, true),
        });
    }
    for (const nearby of stop.nearby)
      out.push({
        wish: { type: "nearby", nearby },
        ...this.nearby(place, nearby, clock, look, stop.time),
      });
    return out;
  }

  answer(request: AskAnswerRequest, clock: Clock): AskAnswer {
    const area = this.store.area;
    const currency = currencyAt(...request.around);
    const { query } = request;
    const isInside = ([x, y]: [number, number]) =>
      x >= area[0] && x <= area[2] && y >= area[1] && y <= area[3];
    // ("under 15" is in the money of where that stop is)
    const asked = query.stops.map((stop, i) => {
      if (!stop.price) return stop;
      const currency = currencyAt(...(request.looks?.[i] ?? request).around);
      return { ...stop, price: { currency, ...stop.price } };
    });
    const look = new Lookups(this.store);
    const before = request.except === undefined ? undefined : this.store.byRef(request.except);
    const ways = new Map<AskLook, Where | undefined>();
    let inside = false;
    const stops = asked.map((stop, i): AskStopAnswer => {
      const at = request.looks?.[i] ?? request;
      // (compared is the last stop, with the place that was there before)
      const last = i === asked.length - 1;
      const than = last ? { nearer: request.nearerThanM, before } : {};
      const { nearer } = than;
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
      const most = Math.floor(MOST_PLACES / asked.length);
      if (along) return this.stop(stop, request, clock, look, along, most, than);
      const [lon, lat] = at.around;
      const seen = at.radiusM;
      const rings = (seen ? [seen, seen * 3] : [2000, 5000, 15_000]).filter(
        (_, n, all) => nearer === undefined || n === 0 || (all[n - 1] as number) < nearer,
      );
      let answer: AskStopAnswer = { fits: [], closest: [], looked: 0 };
      let further = false;
      for (const [n, radius] of rings.entries()) {
        answer = this.stop(stop, request, clock, look, circle(lon, lat, radius), most, than);
        const { fits } = answer;
        // one good answer in the view is an answer; without a view a choice is better, but
        // not one from the next town
        const enough = fits.length >= (seen || n > 0 ? 1 : 3);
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
      currency,
      ...(inside ? {} : { outside: true as const }),
    };
  }

  private stop(
    stop: AskStop,
    request: AskAnswerRequest,
    clock: Clock,
    look: Lookups,
    where: Where,
    most: number,
    { nearer = Infinity, before }: { nearer?: number | undefined; before?: Place | undefined },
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
    const { sort } = request.query;
    // an hour by train away everything is in reach: what is known for something comes first
    const trip = !!where.stops && !sort;
    for (const { p, off: distance } of look.within(kinds, where, nearer, most)) {
      if (outOfSeason(p.tags, clock.now) || (name !== undefined && !called(p, name))) continue;
      if (before && (p.id === before.id || isTwin(p, before))) continue;
      if (notNames.some((n) => called(p, n))) continue;
      if (notKinds.length && kindsOf(p.tags).some((k) => notKinds.includes(k))) continue;
      looked++;
      // another cuisine isn't "closest", it is something else
      if (stop.cuisine?.length && checkCuisine(p, stop.cuisine).verdict === "no") continue;
      if (stop.not?.cuisine && checkCuisine(p, stop.not.cuisine).verdict === "yes") continue;
      const checks = look.checks(stop, p, () => this.checks(look.known(p), stop, clock, look));
      const price = checks.find((c) => c.wish.type === "price")?.detail?.price;
      found.push({
        // Overture's kinds are often wrong (a perfumery as a florist): those after OSM's; and
        // the castle with a name before a piece of some wall
        cost: cost(checks) + (p.id.startsWith("o") ? 0.05 : 0) + (isNameless(p.tags) ? 0.03 : 0),
        order:
          sort === "price"
            ? (price ?? 1000) * 1000 + distance / 100
            : trip
              ? distance - renown(p.tags) * 1e6
              : distance,
        p,
        distance,
        checks,
      });
    }
    found.sort((a, b) => a.cost - b.cost || a.order - b.order);
    // what we didn't understand nobody checked: then no place is sure to fit
    const all = !request.query.notUnderstood.length && !request.unsure;
    const fits = (f: (typeof found)[number]) =>
      all && f.checks.every((c) => c.verdict === "yes" || isOptional(c));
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
  /** Set: by train, all that is around the stops one gets to in time. */
  stops?: true;
  /** How many parts of a way or an outline each distance looks at, at most. */
  bends?: number;
  distance: (lon: number, lat: number) => number | undefined;
}

const circle = (lon: number, lat: number, radius: number): Where => ({
  boxes: [box(lon, lat, radius)],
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
  const inside = (x: number, y: number) =>
    // (an area in an area is a hole)
    outlines.reduce(
      (odd, { box, ring }) => odd !== (isIn(box, x, y) && within(ring, x, y)),
      false,
    ) ||
    !!squares
      .get(`${square(x)} ${square(y)}`)
      ?.some(([a, b, r]) => distanceLonLatM(a, b, x, y) <= r);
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
  for (const [i, all] of columns)
    for (const [from, to] of runs(all))
      boxes.push([
        i * REACH_SQUARE,
        from * REACH_SQUARE,
        (i + 1) * REACH_SQUARE,
        (to + 1) * REACH_SQUARE,
      ]);
  return {
    boxes,
    bends: outlines.reduce((sum, { ring }) => sum + ring.length, 0),
    ...(stops.length ? { stops: true as const } : {}),
    distance: (x, y) => (inside(x, y) ? distanceLonLatM(lon, lat, x, y) : undefined),
  };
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
  return {
    boxes: pieces.map((p) => p.box),
    bends: parts.length,
    distance: (x, y) => {
      const kx = Math.cos((y * Math.PI) / 180) * 111_195;
      const ky = 111_195;
      let best = Infinity;
      for (const { box, parts } of pieces) {
        if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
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
}

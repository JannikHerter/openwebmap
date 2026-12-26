import type {
  AskCheck,
  AskCurrency,
  AskEvidence,
  AskNearby,
  AskNot,
  AskPlace,
  AskPrice,
  AskQuery,
  AskStop,
  AskTime,
  AskTrait,
  AskWhere,
  TraitId,
  Weekday,
} from "@openwebmap/shared/ask";
import { currencyOf } from "@openwebmap/shared/ask";
import { formatDuration, HOUR } from "../lib/format.ts";
import { locale, type MessageKey, t } from "../lib/i18n.ts";
import { cuisineLabel } from "../place/osmLabels.ts";
import type { Place } from "../search/photon.ts";
import { kindName } from "./kindNames.ts";

/**
 * The words for a question's wishes and for what was found out about a place. Pure. What comes
 * from websites stays plain text here and on the page.
 */

export type FormatDistance = (meters: number) => string;

const TRAIT: Record<TraitId, MessageKey> = {
  quiet: "askQuiet",
  cozy: "askCozy",
  lively: "askLively",
  vegan: "filterVegan",
  vegetarian: "filterVegetarian",
  glutenFree: "filterGlutenFree",
  halal: "askHalal",
  organic: "askOrganic",
  regional: "askRegional",
  breakfast: "askBreakfast",
  brunch: "askBrunch",
  lunchMenu: "askLunchMenu",
  cake: "askCake",
  outdoorSeating: "filterOutdoor",
  beerGarden: "askBeerGarden",
  playArea: "askPlayArea",
  kidsMenu: "askKidsMenu",
  highchair: "askHighchair",
  changingTable: "askChangingTable",
  wheelchair: "filterWheelchair",
  wheelchairToilet: "askWheelchairToilet",
  toilets: "toilets",
  dogs: "askDogs",
  wifi: "filterWifi",
  laptop: "askLaptop",
  cards: "filterCards",
  cashOnly: "askCashOnly",
  reservation: "askReservation",
  takeaway: "filterTakeaway",
  delivery: "filterDelivery",
  groups: "askGroups",
  liveMusic: "askLiveMusic",
  sportsTv: "askSportsTv",
  view: "askView",
  parking: "askParking",
  free: "filterFree",
  indoor: "askIndoor",
  outdoor: "askOutdoor",
  fenced: "askFenced",
  shade: "askShade",
  lit: "askLit",
  independent: "askIndependent",
};

const PRICE: Record<AskPrice["of"], MessageKey> = {
  main: "askMain",
  coffee: "askCoffee",
  entry: "askEntry",
};

/** A trait this version of the app doesn't know yet, by its own name. */
const traitLabel = (id: TraitId): string => (TRAIT[id] ? t(TRAIT[id]) : id);

/** 15 → "€15", 12.5 → "€12.50"; only the number as long as nobody knows where it is paid. */
export function money(amount: number, currency: AskCurrency | undefined): string {
  return new Intl.NumberFormat(locale, {
    ...(currency ? { style: "currency", currency } : {}),
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  }).format(amount);
}

/** The first of the words that mean the same, "Käsespätzle / Kässpätzle". */
const some = (words: string[]) => words.slice(0, 3).join(" / ");

/** "Restaurant / Café": without the kinds there is no word for. */
export function kindsLabel(find: string[]): string {
  const labels = [...new Set(find.flatMap((tag) => kindName(tag) ?? []))];
  return labels.length ? some(labels) + (labels.length > 3 ? " …" : "") : t("askPlace");
}

const MONDAY = Date.UTC(2026, 0, 5);
const DAYS: Weekday[] = ["mo", "tu", "we", "th", "fr", "sa", "su"];
const RELATIVE = { today: "askToday", tomorrow: "askTomorrow", weekend: "askWeekend" } as const;

function dayLabel(day: AskTime["day"]): string {
  if (day === "today" || day === "tomorrow" || day === "weekend") return t(RELATIVE[day]);
  return new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    MONDAY + DAYS.indexOf(day) * 86_400_000,
  );
}

/** "22:00" on the clock of the UI's language ("10:00 PM"). */
function clock(time: string): string {
  const [h, m] = time.split(":").map(Number);
  if (h === undefined || m === undefined || !Number.isFinite(h + m)) return time;
  return new Intl.DateTimeFormat(locale, {
    hour: HOUR,
    minute: "2-digit",
    timeZone: "UTC",
  }).format(Date.UTC(2026, 0, 5, h, m));
}

const ifPossible = (optional: boolean | undefined, wish: string) =>
  optional ? t("askIfPossible", { wish }) : wish;

export const timeLabel = (time: AskTime, kitchen = time.kitchen === true): string =>
  ifPossible(time.optional, whenLabel(time, kitchen));

function whenLabel(time: AskTime, kitchen: boolean): string {
  if (time.at === "now" && !time.until) return t(kitchen ? "askKitchenNow" : "openNow");
  if (time.at === "now" && time.until)
    return `${t(kitchen ? "askKitchenNow" : "openNow")} – ${clock(time.until)}`;
  const day = dayLabel(time.day);
  const at = time.at && time.at !== "now" ? clock(time.at) : undefined;
  const when =
    at && time.until
      ? `${day} ${at}–${clock(time.until)}`
      : time.until
        ? t("askUntil", { day, time: clock(time.until) })
        : [day, at].filter(Boolean).join(" ");
  return t(kitchen ? "askKitchen" : "openAtTime", { time: when });
}

const priceLabel = (price: AskPrice, currency: AskCurrency | undefined) =>
  ifPossible(
    price.optional,
    t(PRICE[price.of], { price: money(price.max, currencyOf(price, currency)) }),
  );

/** "Café · Changing table within 300 m" */
export function nearbyLabel(near: AskNearby, distance: FormatDistance): string {
  const wish = t("askWithin", {
    place: [
      kindsLabel(near.find),
      ...near.traits.map(wishedTrait),
      ...(near.time ? [timeLabel(near.time)] : []),
    ].join(" · "),
    distance: distance(near.withinM),
  });
  return ifPossible(near.optional, wish);
}

const dishLabel = (dish: string[]) => t("askDish", { dish: some(dish) });
const cuisinesLabel = (cuisine: string[]) => cuisineLabel(cuisine.join(";")) ?? some(cuisine);

const MODES = { car: "car", bike: "bike", walk: "walk", transit: "transit" } as const;

function whereLabel(where: AskWhere): string | undefined {
  if (where.kind === "me") return t("askNearYou");
  if (where.kind === "place") return t("nearbyPlace", { place: where.text });
  if (where.kind === "route")
    return where.from
      ? t("askWayFromTo", { from: where.from, to: where.to })
      : t("askWayTo", { to: where.to });
  if (where.kind === "reach") {
    const reach = t("askReach", {
      mode: t(MODES[where.mode]),
      time: formatDuration(where.withinMin * 60),
    });
    return where.from ? `${reach} · ${where.from}` : reach;
  }
  return undefined;
}

/** One thing the question was understood to ask for. */
export interface Chip {
  key: string;
  label: string;
  /** The query without it; unset for what the answers can't do without. */
  without?: AskQuery;
}

export const omit = <T extends object, K extends keyof T>(from: T, key: K): Omit<T, K> => {
  const { [key]: _gone, ...rest } = from;
  return rest;
};

/** What a stop must not be: "but no gallery", "not another pizzeria", "not Starbucks". */
function notChips({ not }: AskStop): Array<[key: keyof AskNot, label: string]> {
  const chips: Array<[keyof AskNot, string]> = [];
  if (not?.find?.length) chips.push(["find", kindsLabel(not.find)]);
  if (not?.cuisine?.length) chips.push(["cuisine", cuisinesLabel(not.cuisine)]);
  if (not?.names?.length) chips.push(["names", some(not.names)]);
  return chips.map(([key, wish]) => [key, t("askNot", { wish })]);
}

/** A query as chips: per stop what it looks for, and what is about the whole question. */
export function chipsOf(
  query: AskQuery,
  distance: FormatDistance,
  /** The answer's money, and the best place of the answer before ("something closer"). */
  { currency, than }: { currency?: AskCurrency | undefined; than?: string | undefined } = {},
): { stops: Chip[][]; whole: Chip[] } {
  const stops = query.stops.map((stop, i): Chip[] => {
    const change = (next: AskStop): AskQuery => ({
      ...query,
      stops: query.stops.map((s, j) => (j === i ? next : s)),
    });
    const kind: Chip = { key: "kind", label: kindsLabel(stop.find) };
    if (query.stops.length > 1)
      kind.without = { ...query, stops: query.stops.filter((_, j) => j !== i) };
    const chips = [kind];
    const add = (key: string, label: string, next: AskStop) =>
      chips.push({ key, label, without: change(next) });
    if (stop.name) add("name", t("askNamed", { name: stop.name }), omit(stop, "name"));
    if (stop.cuisine?.length) add("cuisine", cuisinesLabel(stop.cuisine), omit(stop, "cuisine"));
    if (stop.dish?.length) add("dish", dishLabel(stop.dish), omit(stop, "dish"));
    for (const [key, label] of notChips(stop))
      add(`not-${key}`, label, { ...stop, not: omit(stop.not ?? {}, key) });
    for (const [j, trait] of stop.traits.entries())
      add(`trait-${trait.id}`, wishedTrait(trait), {
        ...stop,
        traits: stop.traits.filter((_, k) => k !== j),
      });
    if (stop.price) add("price", priceLabel(stop.price, currency), omit(stop, "price"));
    if (stop.time) add("time", timeLabel(stop.time), omit(stop, "time"));
    for (const [j, near] of stop.nearby.entries())
      add(`nearby-${j}`, nearbyLabel(near, distance), {
        ...stop,
        nearby: stop.nearby.filter((_, k) => k !== j),
      });
    const where = stop.where && whereLabel(stop.where);
    if (where) add("own-where", where, omit(stop, "where"));
    return chips;
  });
  const whole: Chip[] = [];
  const where = whereLabel(query.where);
  if (where)
    whole.push({
      key: "where",
      label: where,
      without: { ...omit(query, "back"), where: { kind: "map" } },
    });
  if (query.back)
    whole.push({
      key: "back",
      label: t("askBack", { time: clock(query.back) }),
      without: omit(query, "back"),
    });
  if (query.than && than)
    whole.push({
      key: "than",
      label: t(query.than === "closer" ? "askCloser" : "askCheaper", { place: than }),
      without: omit(query, "than"),
    });
  else if (query.sort)
    whole.push({
      key: "sort",
      label: t(query.sort === "price" ? "fuelCheapestFirst" : "sortNearest"),
      without: omit(query, "sort"),
    });
  return { stops, whole };
}

const wishedTrait = ({ id, optional, not }: AskTrait) =>
  ifPossible(optional, not ? t("askNot", { wish: traitLabel(id) }) : traitLabel(id));

export function wishLabel(
  wish: AskCheck["wish"],
  distance: FormatDistance,
  currency?: AskCurrency,
): string {
  switch (wish.type) {
    case "trait":
      return wishedTrait(wish);
    case "open":
      return timeLabel(wish.time, false);
    case "kitchen":
      return timeLabel(wish.time, true);
    case "price":
      return priceLabel(wish.price, currency);
    case "dish":
      return dishLabel(wish.dish);
    case "cuisine":
      return wish.not
        ? t("askNot", { wish: cuisinesLabel(wish.cuisine) })
        : cuisinesLabel(wish.cuisine);
    case "nearby":
      return nearbyLabel(wish.nearby, distance);
  }
}

/**
 * `unsure`: there is evidence, but it isn't enough for a yes or a no: the sources disagree, or
 * only the place's own website says so where someone's health depends on it. `likely`: no source
 * says it, but it usually follows.
 */
export type Verdict = AskCheck["verdict"] | "unsure" | "likely";

/** Wishes for which a place's own word is never enough: a wrong yes makes people ill. */
const ASK_FIRST: ReadonlySet<TraitId> = new Set(["glutenFree", "halal"]);

/** Only the place's website speaks for it: ask there before ordering. */
export const isClaim = ({ wish, verdict, evidence }: AskCheck) =>
  wish.type === "trait" &&
  ASK_FIRST.has(wish.id) &&
  verdict !== "no" &&
  evidence?.source === "website";

/** Anything but a clear yes or no is "not known" or "not sure", whatever a newer server says. */
export function verdictOf(check: AskCheck): Verdict {
  const { verdict } = check;
  if (verdict === "yes" && check.likely) return "likely";
  if ((verdict === "yes" && !isClaim(check)) || verdict === "no") return verdict;
  return check.evidence ? "unsure" : "unknown";
}

const VERDICT = {
  yes: "yes",
  no: "no",
  likely: "askLikely",
  unsure: "askUnsure",
  unknown: "askUnknown",
} as const;

const LIKELY = {
  kitchen: "askLikelyKitchen",
  always: "askLikelyAlways",
  free: "askLikelyFree",
  noBrand: "askLikelyNoBrand",
  noTraffic: "askLikelyNoTraffic",
  openEnd: "askLikelyOpenEnd",
} as const;

/** Why something is likely that nobody says. */
export const likelyReason = ({ likely }: AskCheck): string | undefined =>
  likely && LIKELY[likely] && t(LIKELY[likely]);

const TURNED: Partial<Record<Verdict, Verdict>> = { yes: "no", no: "yes" };

/** "Open Sunday: yes". Of what a place must not have, the fact itself: "Dogs allowed: no". */
export function checkLabel(check: AskCheck, distance: FormatDistance, currency?: AskCurrency) {
  const { wish } = check;
  const verdict = verdictOf(check);
  const not = "not" in wish && wish.not;
  return t("askVerdict", {
    wish: wishLabel(not ? { ...wish, not: false } : wish, distance, currency),
    verdict: t(VERDICT[(not && TURNED[verdict]) || verdict]),
  });
}

/**
 * What the answer rests on: hours, a dish and its price, the place close by. For an unsure one it
 * is what one source says, and has to be shown as that source's.
 */
export function checkDetails(
  check: AskCheck,
  distance: FormatDistance,
  currency?: AskCurrency,
): string[] {
  // (a "no" of the map is only that: nobody has drawn one there)
  if (check.wish.type === "nearby" && check.verdict === "no" && !check.detail?.place)
    return [t("askNoneOnMap")];
  // without a source they would read like an answer
  if (verdictOf(check) === "unknown" || !check.detail) return [];
  const { hours, dish, price, currency: paidIn, place, traffic } = check.detail;
  const said = check.wish.type === "price" ? check.wish.price.currency : undefined;
  return [
    hours,
    [dish, price === undefined ? undefined : money(price, paidIn ?? said ?? currency)]
      .filter(Boolean)
      .join(" "),
    place && `${place.name ?? kindsLabel(nearbyKinds(check))} (${distance(place.distanceM)})`,
    traffic &&
      t(traffic.by === "rail" ? "askRailway" : "askBigRoad", {
        distance: distance(traffic.distanceM),
      }),
  ].filter((part): part is string => !!part);
}

const nearbyKinds = ({ wish }: AskCheck) => (wish.type === "nearby" ? wish.nearby.find : []);

/** "2026-12-24" on the calendar of the UI's language, or only the month. */
function dateLabel(date: string | undefined, day: boolean): string | undefined {
  const at = /^\d{4}-\d{2}(-\d{2})?$/.test(date ?? "") ? Date.parse(date ?? "") : Number.NaN;
  if (Number.isNaN(at)) return undefined;
  return new Intl.DateTimeFormat(locale, {
    ...(day ? { day: "numeric" } : {}),
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(at);
}

/** "Website, read Dec 24, 2026", "OpenStreetMap, checked Mar 2026", "Overture" */
export function sourceLabel({ source, date }: AskEvidence): string {
  if (source === "website") {
    const read = dateLabel(date, true);
    return read ? t("askRead", { date: read }) : t("askWebsite");
  }
  if (source !== "osm") return "Overture";
  const checked = dateLabel(date, false);
  return checked ? t("askChecked", { source: "OpenStreetMap", date: checked }) : "OpenStreetMap";
}

/** The evidence's page, if it is one: nothing but http(s) becomes a link. */
export function pageUrl(url: string | undefined): string | undefined {
  try {
    const page = new URL(url ?? "");
    return page.protocol === "https:" || page.protocol === "http:" ? page.href : undefined;
  } catch {
    return undefined;
  }
}

function isOptional(wish: AskCheck["wish"]): boolean {
  if (wish.type === "trait") return !!wish.optional;
  if (wish.type === "nearby") return !!wish.nearby.optional;
  if (wish.type === "price") return !!wish.price.optional;
  return (wish.type === "open" || wish.type === "kitchen") && !!wish.time.optional;
}

/** The wishes a place misses, those not sure and those not known (not the "if possible" ones). */
export function shortfall(place: AskPlace, distance: FormatDistance, currency?: AskCurrency) {
  const wishes = (verdict: Verdict) =>
    place.checks
      // (a closed door is said, asked or not)
      .filter(
        (c) =>
          verdictOf(c) === verdict &&
          (!isOptional(c.wish) || (verdict === "no" && c.wish.type === "open")),
      )
      .map((c) => wishLabel(c.wish, distance, currency));
  return { missed: wishes("no"), unsure: wishes("unsure"), unknown: wishes("unknown") };
}

const OSM = { n: ["N", "node"], w: ["W", "way"], r: ["R", "relation"] } as const;

/** An answer as the rest of the app knows places: the same ids as the search's. */
export function placeOf(found: AskPlace): Place {
  const [, type, id] = /^([nwr])(\d+)$/.exec(found.id) ?? [];
  const osm = type ? OSM[type as keyof typeof OSM] : undefined;
  return {
    id: osm ? `${osm[0]}${id}` : `overture:${found.id.replace(/^o/, "")}`,
    name: found.name || kindsLabel([found.kind]),
    lngLat: [found.lon, found.lat],
    category: found.kind,
    ...(found.address ? { address: found.address } : {}),
    ...(osm ? { osm: { type: osm[1], id: Number(id) } } : {}),
  };
}

import {
  ASK_MODES,
  ASK_REACH_STOPS,
  ASK_ROUTE_MAX,
  type AskAnswerRequest,
  type AskLook,
  type AskNearby,
  type AskNot,
  type AskPrice,
  type AskQuery,
  type AskReach,
  type AskStop,
  type AskTime,
  type AskTrait,
  type AskWhere,
  CURRENCIES,
  PRICED,
  TRAITS,
  WEEKDAYS,
} from "@openwebmap/shared/ask";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { KIND_KEYS } from "./places.ts";

/**
 * Reads a query that comes from outside, from a client or from a language model: only what the
 * contract knows gets through, in bounded numbers and lengths. Undefined: it isn't one.
 */

const MAX = {
  stops: 5,
  find: 16,
  words: 8,
  traits: 12,
  nearby: 3,
  compared: 20,
  text: 100,
  radiusM: 25_000,
  reachMin: 480,
};
const KIND = new RegExp(`^(${KIND_KEYS.join("|")})=[a-z0-9_:-]{1,40}$`);
const CUISINE = /^[a-z0-9_-]{1,40}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAYS: readonly string[] = ["today", "tomorrow", "weekend", ...WEEKDAYS];

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
/** Thrown and caught in here only. */
class Wrong extends Error {}
const wrong = (what: string): never => {
  throw new Wrong(what);
};
const object = (v: unknown, what: string): Raw => (isObject(v) ? v : wrong(what));

function list<T>(v: unknown, max: number, what: string, each: (x: unknown) => T): T[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > max) return wrong(what);
  return v.map(each);
}
function text(v: unknown): string {
  if (typeof v !== "string") return wrong("text");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: they have no business in a name
  const clean = v.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return clean && clean.length <= MAX.text ? clean : wrong("text");
}
const matching = (re: RegExp) => (v: unknown) =>
  typeof v === "string" && re.test(v) ? v : wrong(String(re));
function number(v: unknown, min: number, max: number): number {
  return typeof v === "number" && v >= min && v <= max ? v : wrong("number");
}
const oneOf =
  <T extends string>(values: readonly T[]) =>
  (v: unknown): T =>
    values.includes(v as T) ? (v as T) : wrong("value");

const optional = (o: Raw) => (o.optional === true ? { optional: true } : {});

function readTraits(v: unknown): AskTrait[] {
  const all = list(v, MAX.traits, "traits", (x): AskTrait => {
    const t = object(x, "trait");
    return {
      id: oneOf(TRAITS)(t.id),
      ...optional(t),
      ...(t.not === true ? { not: true } : {}),
      ...(t.ofMeal === true ? { ofMeal: true } : {}),
    };
  });
  return all.filter((t, i) => all.findIndex((o) => o.id === t.id) === i);
}

function readTime(v: unknown): AskTime {
  const t = object(v, "time");
  return {
    day: oneOf(DAYS as AskTime["day"][])(t.day),
    ...(t.at != null ? { at: t.at === "now" ? "now" : matching(CLOCK)(t.at) } : {}),
    ...(t.until != null ? { until: matching(CLOCK)(t.until) } : {}),
    ...(t.kitchen === true ? { kitchen: true } : {}),
    ...optional(t),
  };
}

function readPrice(v: unknown): AskPrice {
  const p = object(v, "price");
  return {
    max: number(p.max, 0.01, 100_000),
    of: oneOf(PRICED)(p.of),
    ...(p.currency != null ? { currency: oneOf(CURRENCIES)(p.currency) } : {}),
    ...(p.among != null && p.currency == null
      ? { among: list(p.among, CURRENCIES.length, "among", oneOf(CURRENCIES)) }
      : {}),
    ...optional(p),
  };
}

const kinds = (v: unknown) => {
  const found = list(v, MAX.find, "find", matching(KIND));
  return found.length ? [...new Set(found)] : wrong("find");
};

function readNearby(v: unknown): AskNearby {
  const n = object(v, "nearby");
  return {
    find: kinds(n.find),
    traits: readTraits(n.traits),
    withinM: Math.round(number(n.withinM ?? 300, 10, 2000)),
    ...(n.time != null ? { time: readTime(n.time) } : {}),
    ...optional(n),
  };
}

function readNot(v: unknown): AskNot | undefined {
  const n = object(v, "not");
  const find = list(n.find, MAX.find, "find", matching(KIND));
  const cuisine = list(n.cuisine, MAX.words, "cuisine", matching(CUISINE));
  const names = list(n.names, MAX.words, "names", text);
  if (!find.length && !cuisine.length && !names.length) return undefined;
  return {
    ...(find.length ? { find } : {}),
    ...(cuisine.length ? { cuisine } : {}),
    ...(names.length ? { names } : {}),
  };
}

function readStop(v: unknown): AskStop {
  const s = object(v, "stop");
  const cuisine = list(s.cuisine, MAX.words, "cuisine", matching(CUISINE));
  const dish = list(s.dish, MAX.words, "dish", text);
  const not = s.not != null ? readNot(s.not) : undefined;
  return {
    find: kinds(s.find),
    ...(cuisine.length ? { cuisine } : {}),
    ...(dish.length ? { dish } : {}),
    ...(s.name != null ? { name: text(s.name) } : {}),
    ...(not ? { not } : {}),
    traits: readTraits(s.traits),
    ...(s.price != null ? { price: readPrice(s.price) } : {}),
    ...(s.time != null ? { time: readTime(s.time) } : {}),
    nearby: list(s.nearby, MAX.nearby, "nearby", readNearby),
    ...(s.where != null ? { where: readWhere(s.where) } : {}),
  };
}

function readWhere(v: unknown): AskWhere {
  const w = object(v, "where");
  switch (w.kind) {
    case "map":
    case "me":
      return { kind: w.kind };
    case "place":
      return { kind: "place", text: text(w.text) };
    case "route":
      return {
        kind: "route",
        to: text(w.to),
        ...(w.from != null ? { from: text(w.from) } : {}),
        ...(w.mode != null ? { mode: oneOf(ASK_MODES)(w.mode) } : {}),
      };
    case "reach":
      return {
        kind: "reach",
        mode: oneOf(ASK_MODES)(w.mode),
        withinMin: Math.round(number(w.withinMin, 1, MAX.reachMin)),
        ...(w.from != null ? { from: text(w.from) } : {}),
      };
    default:
      return wrong("where");
  }
}

function attempt<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch (err) {
    if (err instanceof Wrong) return undefined;
    throw err;
  }
}

export const readQuery = (v: unknown): AskQuery | undefined =>
  attempt(() => {
    const q = object(v, "query");
    const stops = list(q.stops, MAX.stops, "stops", readStop);
    if (!stops.length) return wrong("stops");
    return {
      ...placed(stops, readWhere(q.where)),
      ...(q.sort != null ? { sort: oneOf(["distance", "price"] as const)(q.sort) } : {}),
      ...(q.than != null ? { than: oneOf(["closer", "cheaper"] as const)(q.than) } : {}),
      ...(q.back != null ? { back: matching(CLOCK)(q.back) } : {}),
      ...(q.together != null ? { together: text(q.together) } : {}),
      notUnderstood: list(q.notUnderstood, MAX.words, "notUnderstood", text),
    };
  });

/** The place of a question's only stop is the question's place: models like to say it there, or twice. */
function placed(stops: AskStop[], where: AskWhere): Pick<AskQuery, "stops" | "where"> {
  const [only] = stops;
  const whole = stops.length === 1 && where.kind === "map" && only?.where ? only.where : where;
  const same = JSON.stringify(whole);
  return {
    stops: stops.map((stop) => {
      if (!stop.where || JSON.stringify(stop.where) !== same) return stop;
      const { where: _said, ...rest } = stop;
      return rest;
    }),
    where: whole,
  };
}

/** The same query within our own limits; `whole`: nothing had to go. */
export function fitting(query: AskQuery): { query: AskQuery; whole: boolean } {
  let whole = true;
  const first = <T>(all: T[], max: number): T[] => {
    if (all.length > max) whole = false;
    return all.slice(0, max);
  };
  const stops = first(query.stops, MAX.stops).map((s) => ({
    ...s,
    find: first(s.find, MAX.find),
    ...(s.cuisine ? { cuisine: first(s.cuisine, MAX.words) } : {}),
    ...(s.dish ? { dish: first(s.dish, MAX.words) } : {}),
    traits: first(s.traits, MAX.traits),
    nearby: first(s.nearby, MAX.nearby),
    ...(s.not
      ? {
          not: {
            ...(s.not.find ? { find: first(s.not.find, MAX.find) } : {}),
            ...(s.not.cuisine ? { cuisine: first(s.not.cuisine, MAX.words) } : {}),
            ...(s.not.names ? { names: first(s.not.names, MAX.words) } : {}),
          },
        }
      : {}),
  }));
  return { query: { ...query, stops }, whole };
}

/** So many texts of such a length; the last one stands for all that are left. */
export function shorten(texts: string[]): string[] {
  const all =
    texts.length > MAX.words
      ? [...texts.slice(0, MAX.words - 1), texts.slice(MAX.words - 1).join(" ")]
      : texts;
  return all.map((s) => (s.length > MAX.text ? `${s.slice(0, MAX.text - 1)}…` : s));
}

/** An encoded line that stays on the planet: a box around anything else has no end. */
function line(v: unknown): string {
  if (typeof v !== "string" || v.length > ASK_ROUTE_MAX) return wrong("line");
  const onEarth = decodePolyline(v, 6).every(
    ([lon, lat]) => Math.abs(lon) <= 180 && Math.abs(lat) <= 90,
  );
  return onEarth ? v : wrong("line");
}

function readReach(v: unknown): AskReach {
  const r = object(v, "reach");
  const rings = list(r.rings, 20, "rings", line);
  if (rings.reduce((sum, ring) => sum + ring.length, 0) > ASK_ROUTE_MAX) return wrong("rings");
  const stops = list(r.stops, ASK_REACH_STOPS, "stops", (x): [number, number, number] =>
    Array.isArray(x) && x.length === 3
      ? [number(x[0], -180, 180), number(x[1], -90, 90), number(x[2], 1, 5000)]
      : wrong("stop"),
  );
  return { ...(rings.length ? { rings } : {}), ...(stops.length ? { stops } : {}) };
}

function readLook(v: unknown): AskLook {
  const r = object(v, "look");
  if (!Array.isArray(r.around) || r.around.length !== 2) return wrong("around");
  const route = r.route != null ? object(r.route, "route") : undefined;
  return {
    around: [number(r.around[0], -180, 180), number(r.around[1], -90, 90)],
    ...(r.radiusM != null ? { radiusM: number(r.radiusM, 1, MAX.radiusM) } : {}),
    ...(route
      ? { route: { polyline: line(route.polyline), withinM: number(route.withinM, 1, 3000) } }
      : {}),
    ...(r.reach != null ? { reach: readReach(r.reach) } : {}),
  };
}

export const readAnswerRequest = (v: unknown): AskAnswerRequest | undefined =>
  attempt(() => {
    const r = object(v, "request");
    const query = readQuery(r.query) ?? wrong("query");
    const looks = list(r.looks, query.stops.length, "looks", (x) => (x ? readLook(x) : null));
    return {
      query,
      ...readLook(r),
      ...(looks.some(Boolean) ? { looks } : {}),
      ...(r.unsure === true ? { unsure: true as const } : {}),
      ...(r.nearerThanM != null ? { nearerThanM: number(r.nearerThanM, 0, 1_000_000) } : {}),
      ...(r.except != null ? { except: list(r.except, MAX.compared, "except", text) } : {}),
      ...(r.limit != null ? { limit: Math.round(number(r.limit, 1, 50)) } : {}),
    };
  });

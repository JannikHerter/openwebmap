import {
  ASK_ROUTE_MAX,
  type AskAnswerRequest,
  type AskNearby,
  type AskPrice,
  type AskQuery,
  type AskStop,
  type AskTime,
  type AskTrait,
  type AskWhere,
  PRICED,
  TRAITS,
  WEEKDAYS,
} from "@openwebmap/shared/ask";
import { KIND_KEYS } from "./places.ts";

/**
 * Reads a query that comes from outside, from a client or from a language model: only what the
 * contract knows gets through, in bounded numbers and lengths. Undefined: it isn't one.
 */

const MAX = { stops: 5, find: 16, words: 8, traits: 12, nearby: 3, text: 100, radiusM: 25_000 };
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

function readTraits(v: unknown): AskTrait[] {
  const all = list(v, MAX.traits, "traits", (x): AskTrait => {
    const t = object(x, "trait");
    return { id: oneOf(TRAITS)(t.id), ...(t.optional === true ? { optional: true } : {}) };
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
  };
}

function readPrice(v: unknown): AskPrice {
  const p = object(v, "price");
  return { max: number(p.max, 0.01, 10_000), of: oneOf(PRICED)(p.of) };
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
    ...(n.optional === true ? { optional: true } : {}),
  };
}

function readStop(v: unknown): AskStop {
  const s = object(v, "stop");
  const cuisine = list(s.cuisine, MAX.words, "cuisine", matching(CUISINE));
  const dish = list(s.dish, MAX.words, "dish", text);
  return {
    find: kinds(s.find),
    ...(cuisine.length ? { cuisine } : {}),
    ...(dish.length ? { dish } : {}),
    ...(s.name != null ? { name: text(s.name) } : {}),
    traits: readTraits(s.traits),
    ...(s.price != null ? { price: readPrice(s.price) } : {}),
    ...(s.time != null ? { time: readTime(s.time) } : {}),
    nearby: list(s.nearby, MAX.nearby, "nearby", readNearby),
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
        ...(w.mode != null
          ? { mode: oneOf(["car", "bike", "walk", "transit"] as const)(w.mode) }
          : {}),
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
      stops,
      where: readWhere(q.where),
      ...(q.sort != null ? { sort: oneOf(["distance", "price"] as const)(q.sort) } : {}),
      notUnderstood: list(q.notUnderstood, MAX.words, "notUnderstood", text),
    };
  });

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

export const readAnswerRequest = (v: unknown): AskAnswerRequest | undefined =>
  attempt(() => {
    const r = object(v, "request");
    const query = readQuery(r.query) ?? wrong("query");
    if (!Array.isArray(r.around) || r.around.length !== 2) return wrong("around");
    const around: [number, number] = [number(r.around[0], -180, 180), number(r.around[1], -90, 90)];
    const route = r.route != null ? object(r.route, "route") : undefined;
    const polyline = route?.polyline;
    if (route && (typeof polyline !== "string" || polyline.length > ASK_ROUTE_MAX))
      return wrong("polyline");
    return {
      query,
      around,
      ...(r.radiusM != null ? { radiusM: number(r.radiusM, 1, MAX.radiusM) } : {}),
      ...(route
        ? { route: { polyline: polyline as string, withinM: number(route.withinM, 1, 3000) } }
        : {}),
      ...(r.limit != null ? { limit: Math.round(number(r.limit, 1, 50)) } : {}),
    };
  });

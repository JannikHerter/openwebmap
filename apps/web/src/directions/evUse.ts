import type { ForecastResponse } from "@openwebmap/shared";
import { cumulative, type LngLat } from "../lib/geo.ts";
import { evKwhPer100Km } from "./fuel.ts";
import type { Route } from "./valhalla.ts";

/**
 * What an electric car uses on a route, from the speed on each road, the climbs and the cold:
 * always as a range, since the car, its load, the wind and the driver change it as much. The
 * figures and what they were checked against: docs/data-sources/charging.md#what-a-trip-uses.
 * Match Android's EvUse.kt.
 */

/** Height of the road at a point of the route. */
export interface Height {
  alongM: number;
  heightM: number;
}

/** Outside temperature at a point of the route, when the car gets there. */
export interface Warmth {
  alongM: number;
  tempC: number;
}

/**
 * The battery used up to each vertex of the route, in metres of the car's range, by a drive
 * that needs little and by one that needs much.
 */
export interface Use {
  /** The vertices in metres along the route. */
  cum: number[];
  low: number[];
  high: number[];
}

/** From a trip that goes well to one that doesn't, of anything the use decides. */
export type Span = [low: number, high: number];

/**
 * Carmakers' ranges (WLTP) fit the use on a flat road at this speed in mild weather. The range
 * the driver typed is read as such a one: at 120 km/h it lasts for three quarters of the way.
 */
const RANGE_KMH = 90;
export const RANGE_KWH_PER_KM = evKwhPer100Km(RANGE_KMH) / 100;

/** The driver, the load, the wind and the tyres. */
const SPREAD = 0.1;

/** Lifting a mid-size car with its load (2 t) by a metre, and what the motor loses doing it. */
const KWH_PER_M_UP = 0.006;
/** What braking downhill brings back of it: less with a full battery or on a steep road. */
const REGAINED = { low: 0.7, high: 0.45 };

/** Without a forecast: about the yearly mean of central Europe. */
export const ASSUMED_C = 10;
const MILD_C = 20;
/** Cold air, tyres and battery, per degree. */
const COLD_SHARE = 0.005;
/** Heating per degree, with a heat pump and without. */
const HEATING_KW = { low: 0.05, high: 0.15 };
/** Air conditioning per degree above this. */
const HOT_C = 25;
const COOLING_KW = 0.1;

/** Ups and downs below this are bumps in the height data more often than hills. */
const HILL_M = 20;

/** The heights where the road turned from up to down or went on by a hill's worth. */
export function hills(heights: Height[]): Height[] {
  const [first, ...rest] = heights;
  if (!first) return [];
  const out = [first];
  let last = first;
  for (const h of rest) {
    if (Math.abs(h.heightM - last.heightM) < HILL_M) continue;
    out.push(h);
    last = h;
  }
  return out;
}

/** Metres uphill in all. */
export const climbM = (heights: Height[]): number =>
  hills(heights).reduce(
    (sum, h, i, all) => sum + (i ? Math.max(0, h.heightM - (all[i - 1] as Height).heightM) : 0),
    0,
  );

function kmhOf({ lengthM, timeS }: { lengthM: number; timeS: number }): number | undefined {
  return lengthM > 0 && timeS > 0 ? (lengthM / timeS) * 3.6 : undefined;
}

/** The use at a steady speed on a flat road (kWh per km). */
function kwhPerKm(kmh: number, tempC: number): { low: number; high: number } {
  const cold = Math.max(0, MILD_C - tempC);
  const driving = (evKwhPer100Km(kmh) / 100) * (1 + cold * COLD_SHARE);
  // the slower the car, the longer it heats
  const perKm = (heatingKw: number) =>
    driving + (cold * heatingKw + Math.max(0, tempC - HOT_C) * COOLING_KW) / Math.max(kmh, 10);
  return {
    low: perKm(HEATING_KW.low) * (1 - SPREAD),
    high: perKm(HEATING_KW.high) * (1 + SPREAD),
  };
}

export function tripUse(
  route: Pick<Route, "shape" | "maneuvers" | "lengthM" | "timeS">,
  /** Empty: as if the road was flat. */
  heights: Height[] = [],
  /** Along the route; empty: `ASSUMED_C`. */
  warmth: Warmth[] = [],
): Use {
  const cum = cumulative(route.shape);
  const usual = kmhOf(route) ?? RANGE_KMH;
  const turns = hills(heights);
  const low = [0];
  const high = [0];
  let maneuver = 0;
  let turn = 0;
  let near = 0;
  // kept from piece to piece: most have the speed and temperature of the one before
  let at: { kmh: number; tempC: number; use: { low: number; high: number } } | undefined;
  for (let i = 1; i < cum.length; i++) {
    const [from, to] = [cum[i - 1] as number, cum[i] as number];
    while ((route.maneuvers[maneuver]?.endShapeIndex ?? Infinity) < i) maneuver++;
    while ((turns[turn + 1]?.alongM ?? Infinity) <= from) turn++;
    // the forecast nearest to it
    while (
      near + 1 < warmth.length &&
      Math.abs((warmth[near + 1] as Warmth).alongM - to) <
        Math.abs((warmth[near] as Warmth).alongM - to)
    )
      near++;
    const on = route.maneuvers[maneuver];
    const kmh = (on && kmhOf(on)) ?? usual;
    const tempC = warmth[near]?.tempC ?? ASSUMED_C;
    if (at?.kmh !== kmh || at.tempC !== tempC) at = { kmh, tempC, use: kwhPerKm(kmh, tempC) };
    const [a, b] = [turns[turn], turns[turn + 1]];
    const slope =
      a && b && from >= a.alongM ? (b.heightM - a.heightM) / Math.max(1, b.alongM - a.alongM) : 0;
    const lift = slope * (to - from) * KWH_PER_M_UP;
    // A descent gives back at most what the car uses on it, so the charge never rises on the
    // way: there may be no room in the battery for more.
    const used = (perKm: number, regained: number) =>
      Math.max(0, (perKm * (to - from)) / 1000 + (lift > 0 ? lift : lift * regained)) /
      (RANGE_KWH_PER_KM / 1000);
    low.push((low[i - 1] as number) + used(at.use.low, REGAINED.low));
    high.push((high[i - 1] as number) + used(at.use.high, REGAINED.high));
  }
  return { cum, low, high };
}

/** First index with a value at or past `value`, or the length if there is none. */
export function firstAt(values: number[], value: number, lo = 0): number {
  let hi = values.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((values[mid] as number) < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The value of `ys` where `xs` (never falling) reaches `x`. */
export function valueAt(xs: number[], ys: number[], x: number): number {
  const i = firstAt(xs, x);
  if (i === 0) return ys[0] ?? 0;
  if (i >= xs.length) return ys[xs.length - 1] ?? 0;
  const [x0, x1] = [xs[i - 1] as number, xs[i] as number];
  const [y0, y1] = [ys[i - 1] as number, ys[i] as number];
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

/** One forecast for each stretch of at most this length, and no more than … */
const FORECAST_EVERY_M = 200_000;
const MAX_FORECASTS = 4;

/** Where to ask for the weather, and when the car gets there. */
export function forecastPoints(
  { shape, timeS }: Pick<Route, "shape" | "timeS">,
  departAt: number,
): { lngLat: LngLat; alongM: number; time: number }[] {
  const cum = cumulative(shape);
  const total = cum.at(-1) ?? 0;
  if (!total) return [];
  const n = Math.min(MAX_FORECASTS, Math.ceil(total / FORECAST_EVERY_M));
  return Array.from({ length: n }, (_, i) => {
    const alongM = (total * (i + 0.5)) / n;
    return {
      lngLat: shape[Math.min(firstAt(cum, alongM), shape.length - 1)] as LngLat,
      alongM,
      time: departAt + timeS * 1000 * (alongM / total),
    };
  });
}

const HOUR_MS = 3_600_000;

/** The temperature a forecast has for a time: of the hour, else the middle of the day's range. */
export function tempAt(
  { hours, days }: Pick<ForecastResponse, "hours" | "days">,
  time: number,
): number | undefined {
  for (const h of hours) if (Math.abs(Date.parse(h.time) - time) <= HOUR_MS / 2) return h.tempC;
  // (the day in UTC: around midnight the next one's range is as good)
  const date = new Date(time).toISOString().slice(0, 10);
  const day = days.find((d) => d.date === date);
  return day && (day.minC + day.maxC) / 2;
}

import type { ChargeLocation } from "@openwebmap/shared";
import { fetchChargingAlong } from "../charging/charging.ts";
import { cumulative, distanceM, type LngLat } from "../lib/geo.ts";
import type { RouteOptions } from "./valhalla.ts";

/** A charger to stop at, and where it lies along the route. */
export interface ChargingStop {
  location: ChargeLocation;
  alongM: number;
  powerKw: number;
}

/** Fast charging: what a long trip needs. */
const MIN_POWER_KW = 50;
const MAX_DETOUR_M = 1500;
/** Chargers this far from the route are looked at (the detour check decides). */
const ALONG_M = 2000;
/** The stretch is sent as a line with a point every so often, in pieces of at most … */
const POINT_EVERY_M = 500;
const PIECE_M = 250_000;

/** The fastest CCS charging point: the plug every electric car sold in Europe takes. */
export function fastestPower(loc: ChargeLocation): number {
  return Math.max(0, ...loc.connectors.filter(fastCcs).map((c) => c.powerKw));
}

const fastCcs = (c: ChargeLocation["connectors"][number]) =>
  c.dc && c.plug === "ccs" && c.powerKw >= MIN_POWER_KW;

/** Every fast CCS point reported as taken (live feeds): a last resort. */
function allTaken(loc: ChargeLocation): boolean {
  const fast = loc.connectors.filter(fastCcs);
  return fast.length > 0 && fast.every((c) => c.available === 0);
}

/** The charging API didn't answer for a stretch of the route (not: no charger there). */
export class ChargersUnavailableError extends Error {
  override name = "ChargersUnavailableError";
}

/** The battery on this trip, in metres of range. Match Android's Ev.kt. */
export interface Battery {
  fullM: number;
  /** What is in it at the start. */
  startM: number;
  /** What must be left at every charger and at the destination. */
  reserveM: number;
}

export function batteryOf({
  evRangeKm,
  evStartPct,
  evReservePct,
}: Pick<RouteOptions, "evRangeKm" | "evStartPct" | "evReservePct">): Battery {
  const fullM = evRangeKm * 1000;
  return { fullM, startM: (fullM * evStartPct) / 100, reserveM: (fullM * evReservePct) / 100 };
}

/** Above this share of a full battery every car charges slowly. */
const FAST_SHARE = 0.8;
const SLOW_KW = 50;

/**
 * How far the car gets without going below the reserve: from the start, and after charging to
 * where it gets slow or to the top. `need`: to a charger, if there is none before. A car at
 * 25 % that should keep 20 % may use half of what it has to get to one.
 */
function reaches({ fullM, startM, reserveM }: Battery) {
  return {
    start: Math.max(0, startM - reserveM),
    need: Math.max(startM - reserveM, startM / 2),
    fast: fullM * FAST_SHARE - reserveM,
    full: fullM - reserveM,
  };
}

/** Whether the trip needs no charging. A car below the reserve already can't keep it: half does. */
export function rangeCovers(totalM: number, battery: Battery): boolean {
  const { start, need } = reaches(battery);
  return totalM <= (start || need);
}

/** Battery use for the time estimate (kWh per km, a mid-size car on a motorway). */
const KWH_PER_KM = 0.2;

export interface Charge {
  /** Shares of a full battery on arrival and when driving on. */
  arrive: number;
  leave: number;
  /** Missing when the charger's power isn't known. */
  minutes?: number;
}

/**
 * The battery at each stop and at the destination, charging what the next leg needs and the
 * reserve: the last stop before the destination is often a short top-up. At the charger's power
 * (capped at 150 kW: few cars charge faster on average, and much slower near the top) and 85 %
 * efficiency.
 */
export function chargePlan(
  stops: { alongM: number; powerKw?: number }[],
  totalM: number,
  battery: Battery,
): { stops: Charge[]; arrive: number } {
  const { fullM, startM, reserveM } = battery;
  let left = startM;
  let at = 0;
  const driveTo = (m: number) => {
    left = Math.max(0, left - (m - at));
    at = m;
    return left / fullM;
  };
  const charged = stops.map(({ alongM, powerKw }, i): Charge => {
    const arrive = driveTo(alongM);
    const from = left;
    const next = (stops[i + 1]?.alongM ?? totalM) - alongM;
    left = Math.max(from, Math.min(fullM, next + reserveM));
    const leave = left / fullM;
    if (left === from) return { arrive, leave, minutes: 0 };
    // The energy needed is known even at a manual stop without a charging rate.
    if (!powerKw) return { arrive, leave };
    const slowFrom = Math.max(from, fullM * FAST_SHARE);
    const slowM = Math.max(0, left - slowFrom);
    const hours = (m: number, kw: number) =>
      ((m / 1000) * KWH_PER_KM) / (Math.min(powerKw, kw) * 0.85);
    const minutes = (hours(left - from - slowM, 150) + hours(slowM, SLOW_KW)) * 60;
    return { arrive, leave, minutes: Math.max(5, Math.round(minutes)) };
  });
  return { stops: charged, arrive: driveTo(totalM) };
}

/** Faster chargers first: a 150 kW charger saves more time than driving on to a 50 kW one. */
const powerTier = (kw: number) => (kw >= 150 ? 0 : kw >= 100 ? 1 : 2);

/** First vertex at or past the given distance, or cum.length if there is none. */
function firstVertex(cum: number[], meters: number, lo = 0): number {
  let hi = cum.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((cum[mid] as number) < meters) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Picks the charger to stop at among `candidates` near the route, within `fromM`..`toM`
 * along it: one with a free point before a full one, then the more powerful class, then the
 * one furthest along (`far`, to cover the most distance) or nearest the middle of the window
 * (`middle`, for the last stop: any spot in the window reaches the destination).
 */
export function pickCharger(
  candidates: ChargeLocation[],
  shape: LngLat[],
  cum: number[],
  fromM: number,
  toM: number,
  prefer: "far" | "middle" = "far",
): ChargingStop | undefined {
  const first = firstVertex(cum, fromM);
  const mid = (fromM + toM) / 2;
  const rank = (stop: ChargingStop) => (allTaken(stop.location) ? 10 : 0) + powerTier(stop.powerKw);
  const better = (a: ChargingStop, b: ChargingStop) => {
    if (rank(a) !== rank(b)) return rank(a) < rank(b);
    if (prefer === "middle") return Math.abs(a.alongM - mid) < Math.abs(b.alongM - mid);
    // further along; between two at about the same spot, the more powerful one
    if (Math.abs(a.alongM - b.alongM) <= 2000) return a.powerKw > b.powerKw;
    return a.alongM > b.alongM;
  };
  let best: ChargingStop | undefined;
  for (const loc of candidates) {
    const powerKw = fastestPower(loc);
    if (powerKw < MIN_POWER_KW) continue;
    // nearest route vertex within the window
    let alongM = -1;
    let nearest = Number.POSITIVE_INFINITY;
    for (let i = first; i < shape.length; ) {
      const at = cum[i] as number;
      if (at > toM) break;
      const d = distanceM(shape[i] as LngLat, loc.lngLat as LngLat);
      if (d < nearest) {
        nearest = d;
        alongM = at;
      }
      // Distance to the charger can shrink by at most the length of road travelled.
      // Skip until we could beat the best distance or come within the detour limit,
      // leaving a metre for rounding. Check the boundary vertex itself.
      const skip = d - Math.min(nearest, MAX_DETOUR_M) - 1;
      i = skip > 0 ? firstVertex(cum, at + skip, i + 1) : i + 1;
    }
    if (nearest > MAX_DETOUR_M || alongM < 0) continue;
    const stop = { location: loc, alongM, powerKw };
    if (!best || better(stop, best)) best = stop;
  }
  return best;
}

/** The stretch of the route from `fromM` to `toM` as lines the service takes, one request each. */
function linesAlong(shape: LngLat[], cum: number[], fromM: number, toM: number): LngLat[][] {
  const pieces: LngLat[][] = [];
  let piece: LngLat[] = [];
  let pieceFrom = fromM;
  let lastAt = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < shape.length; i++) {
    const at = cum[i] ?? 0;
    if (at < fromM || at > toM) continue;
    if (at - lastAt < POINT_EVERY_M && cum[i + 1] !== undefined && (cum[i + 1] ?? 0) <= toM)
      continue;
    lastAt = at;
    piece.push(shape[i] as LngLat);
    if (at - pieceFrom >= PIECE_M) {
      pieces.push(piece);
      piece = [shape[i] as LngLat];
      pieceFrom = at;
    }
  }
  if (piece.length >= 2) pieces.push(piece);
  return pieces;
}

/**
 * Charging stops for an electric car (a simple plan: the same use everywhere). Empty if the
 * battery covers the trip, undefined if no fast charger could be found for a stretch.
 */
export async function planChargingStops(
  shape: LngLat[],
  battery: Battery,
  signal?: AbortSignal,
  /** Charging stations already on the route (metres along it): the car charges there. */
  chargedAt: number[] = [],
): Promise<ChargingStop[] | undefined> {
  const cum = cumulative(shape);
  const total = cum[cum.length - 1] ?? 0;
  const reach = reaches(battery);
  if (rangeCovers(total, battery)) return [];
  const stops: ChargingStop[] = [];
  const charged = [...chargedAt].sort((a, b) => a - b);
  let from = 0;
  let usual = reach.start;
  let most = reach.need;
  let held = battery.startM;
  let first = true;
  do {
    // a stop the user already added within reach: charge there and go on from it (with some
    // slack: driving to it is a small detour the straight projection doesn't see)
    const existing = charged
      .filter((a) => a > from && a <= from + Math.min(most * 1.15, held))
      .at(-1);
    if (existing !== undefined) {
      from = existing;
    } else {
      // look in the last 40 % before the range runs out; for the last stop, only where the rest
      // of the trip is within range from there
      const last = total - from <= usual + reach.fast;
      const best = Math.max(from + usual * 0.6, last ? total - reach.fast : 0);
      const further = { from: from + usual, to: from + most, prefer: "far" as const };
      const earlier = { from: first ? 0 : from + usual * 0.1, to: best, prefer: "far" as const };
      const windows = [
        { from: best, to: from + usual, prefer: last ? ("middle" as const) : ("far" as const) },
        // none there: rather charge slowly to the top and get further, then stop early.
        // But at the start getting further uses up the reserve.
        ...(first ? [earlier, further] : [further, earlier]),
      ];
      let stop: ChargingStop | undefined;
      for (const w of windows) {
        if (w.to <= w.from) continue;
        const answers = await Promise.all(
          linesAlong(shape, cum, w.from, w.to).map((line) =>
            fetchChargingAlong(line, signal, MIN_POWER_KW, ALONG_M).catch((err: unknown) => {
              if ((err as Error).name === "AbortError") throw err;
              return undefined;
            }),
          ),
        );
        const found = answers.flatMap((r) => r?.locations ?? []);
        stop = pickCharger(found, shape, cum, w.from, w.to, w.prefer);
        if (stop) break;
        // nothing found because the service didn't answer is not "no charger there"
        if (answers.includes(undefined)) throw new ChargersUnavailableError();
      }
      if (!stop) return undefined;
      stops.push(stop);
      from = stop.alongM;
    }
    usual = reach.fast;
    most = reach.full;
    held = battery.fullM;
    first = false;
  } while (total - from > most);
  return stops;
}

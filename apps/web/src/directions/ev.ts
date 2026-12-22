import type { ChargeLocation } from "@openwebmap/shared";
import { fetchChargingAlong } from "../charging/charging.ts";
import { cumulative, distanceM, type LngLat } from "../lib/geo.ts";

/** A charger to stop at, and where it lies along the route. */
export interface ChargingStop {
  location: ChargeLocation;
  alongM: number;
  powerKw: number;
}

/** Fast charging: what a long trip needs. */
const MIN_POWER_KW = 50;
/** Arrive with some range left, and don't stop for the last few kilometres. */
export const EV_USABLE = 0.8;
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

/** Battery use for the time estimate (kWh per km, a mid-size car on a motorway). */
const KWH_PER_KM = 0.2;

/**
 * About how long each stop takes, charging what the next leg needs (the car starts with
 * `usableM` of range and charges up to that at most): the last stop before the destination
 * is often a short top-up. At the charger's power (capped at 150 kW: few cars charge faster
 * on average) and 85 % efficiency.
 */
export function chargingMinutes(
  stops: { alongM: number; powerKw?: number }[],
  totalM: number,
  usableM: number,
): (number | undefined)[] {
  let left = usableM;
  let at = 0;
  return stops.map((s, i) => {
    left -= s.alongM - at;
    at = s.alongM;
    const next = (stops[i + 1]?.alongM ?? totalM) - s.alongM;
    const chargeM = Math.min(usableM - left, Math.max(0, next - left));
    left += chargeM;
    if (chargeM <= 0) return 0;
    // The energy needed is known even at a manual stop without a charging rate.
    if (!s.powerKw) return undefined;
    const kwh = (chargeM / 1000) * KWH_PER_KM;
    return Math.max(5, Math.round((kwh / (Math.min(s.powerKw, 150) * 0.85)) * 60));
  });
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

/**
 * Charging stops for an electric car with `rangeKm` on a full battery, leaving fully
 * charged (a simple plan: no consumption model, no state of charge). Empty if the range
 * covers the trip, undefined if no fast charger could be found for a stretch.
 */
export async function planChargingStops(
  shape: LngLat[],
  rangeKm: number,
  signal?: AbortSignal,
  /** Charging stations already on the route (metres along it): the car charges there. */
  chargedAt: number[] = [],
): Promise<ChargingStop[] | undefined> {
  const cum = cumulative(shape);
  const total = cum[cum.length - 1] ?? 0;
  const reach = rangeKm * 1000 * EV_USABLE;
  const stops: ChargingStop[] = [];
  const charged = [...chargedAt].sort((a, b) => a - b);
  let from = 0;
  while (total - from > reach) {
    // a stop the user already added within reach: charge there and go on from it (with some
    // slack: driving to it is a small detour the straight projection doesn't see)
    const existing = charged.filter((a) => a > from && a <= from + reach * 1.15).at(-1);
    if (existing !== undefined) {
      from = existing;
      continue;
    }
    // look in the last 40 % before the range runs out; for the last stop, only where the rest
    // of the trip is within range from there
    const last = total - from <= 2 * reach;
    const windowFrom = Math.max(from + reach * 0.6, last ? total - reach : 0);
    const windowTo = from + reach;
    // that stretch as a line, in pieces the service takes (one request each, not one per
    // few km)
    const pieces: LngLat[][] = [];
    let piece: LngLat[] = [];
    let pieceFrom = windowFrom;
    let lastAt = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < shape.length; i++) {
      const at = cum[i] ?? 0;
      if (at < windowFrom || at > windowTo) continue;
      if (at - lastAt < POINT_EVERY_M && cum[i + 1] !== undefined && (cum[i + 1] ?? 0) <= windowTo)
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
    const answers = await Promise.all(
      pieces.map((line) =>
        fetchChargingAlong(line, signal, MIN_POWER_KW, ALONG_M).catch((err: unknown) => {
          if ((err as Error).name === "AbortError") throw err;
          return undefined;
        }),
      ),
    );
    const found = answers.flatMap((r) => r?.locations ?? []);
    const stop = pickCharger(found, shape, cum, windowFrom, windowTo, last ? "middle" : "far");
    // nothing found because the service didn't answer is not "no charger there"
    if (!stop && answers.some((a) => a === undefined)) throw new ChargersUnavailableError();
    if (!stop) return undefined;
    stops.push(stop);
    from = stop.alongM;
  }
  return stops;
}

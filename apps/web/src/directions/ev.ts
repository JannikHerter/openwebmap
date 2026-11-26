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
const USABLE = 0.8;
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
 * About how long each stop takes: the energy used since the last charge at the charger's
 * power (capped at 150 kW: few cars charge faster on average) and 85 % efficiency.
 */
export function chargingMinutes(stops: ChargingStop[]): number[] {
  let from = 0;
  return stops.map((s) => {
    const kwh = ((s.alongM - from) / 1000) * KWH_PER_KM;
    from = s.alongM;
    return Math.max(10, Math.round((kwh / (Math.min(s.powerKw, 150) * 0.85)) * 60));
  });
}

/**
 * Picks the charger to stop at among `candidates` near the route: the fast one furthest along
 * that is still within reach (`fromM`..`toM` along the route), close to the route.
 */
export function pickCharger(
  candidates: ChargeLocation[],
  shape: LngLat[],
  cum: number[],
  fromM: number,
  toM: number,
): ChargingStop | undefined {
  let best: ChargingStop | undefined;
  for (const loc of candidates) {
    const powerKw = fastestPower(loc);
    if (powerKw < MIN_POWER_KW) continue;
    // nearest route vertex within the window
    let alongM = -1;
    let nearest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < shape.length; i++) {
      const at = cum[i] ?? 0;
      if (at < fromM || at > toM) continue;
      const d = distanceM(shape[i] as LngLat, loc.lngLat as LngLat);
      if (d < nearest) {
        nearest = d;
        alongM = at;
      }
    }
    if (nearest > MAX_DETOUR_M || alongM < 0) continue;
    // one with a free point before a full one; then further along; between two at the same
    // spot, the more powerful one
    const taken = allTaken(loc);
    const bestTaken = best ? allTaken(best.location) : true;
    if (
      !best ||
      (bestTaken && !taken) ||
      (taken === bestTaken &&
        (alongM > best.alongM + 2000 ||
          (Math.abs(alongM - best.alongM) <= 2000 && powerKw > best.powerKw)))
    )
      best = { location: loc, alongM, powerKw };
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
  const reach = rangeKm * 1000 * USABLE;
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
    // look in the last 40 % before the range runs out
    const windowFrom = from + reach * 0.6;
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
    const stop = pickCharger(found, shape, cum, windowFrom, windowTo);
    // nothing found because the service didn't answer is not "no charger there"
    if (!stop && answers.some((a) => a === undefined)) throw new ChargersUnavailableError();
    if (!stop) return undefined;
    stops.push(stop);
    from = stop.alongM;
  }
  return stops;
}

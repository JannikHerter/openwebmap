import type { ChargeLocation } from "@openwebmap/shared";
import { fetchCharging } from "../charging/charging.ts";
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
/** Search boxes (the charging API answers at most a city-sized box). */
const BOX_DEG = 0.03;
const SAMPLE_EVERY_M = 4000;
const MAX_BOXES = 30;

export function fastestPower(loc: ChargeLocation): number {
  return Math.max(0, ...loc.connectors.filter((c) => c.dc).map((c) => c.powerKw));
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
    // further along is better; between two at the same spot, the more powerful one
    if (
      !best ||
      alongM > best.alongM + 2000 ||
      (Math.abs(alongM - best.alongM) <= 2000 && powerKw > best.powerKw)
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
): Promise<ChargingStop[] | undefined> {
  const cum = cumulative(shape);
  const total = cum[cum.length - 1] ?? 0;
  const reach = rangeKm * 1000 * USABLE;
  const stops: ChargingStop[] = [];
  let from = 0;
  while (total - from > reach) {
    // look in the last 40 % before the range runs out
    const windowFrom = from + reach * 0.6;
    const windowTo = from + reach;
    // boxes every few km along that stretch (the charging API answers city-sized boxes)
    const boxes: Array<[number, number, number, number]> = [];
    let lastAt = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < shape.length && boxes.length < MAX_BOXES; i++) {
      const at = cum[i] ?? 0;
      if (at < windowFrom || at > windowTo || at - lastAt < SAMPLE_EVERY_M) continue;
      lastAt = at;
      const [lon, lat] = shape[i] as LngLat;
      boxes.push([lon - BOX_DEG, lat - BOX_DEG, lon + BOX_DEG, lat + BOX_DEG]);
    }
    const found = (
      await Promise.all(
        boxes.map((b) => fetchCharging(b, signal, MIN_POWER_KW).catch(() => undefined)),
      )
    ).flatMap((r) => r?.locations ?? []);
    const stop = pickCharger(found, shape, cum, windowFrom, windowTo);
    if (!stop) return undefined;
    stops.push(stop);
    from = stop.alongM;
  }
  return stops;
}

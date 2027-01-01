import type { ChargeLocation } from "@openwebmap/shared";
import { fetchChargingAlong } from "../charging/charging.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import type { TransitTime } from "../state.tsx";
import { firstAt, RANGE_KWH_PER_KM, type Span, type Use, valueAt } from "./evUse.ts";
import type { EvPlug, RouteOptions } from "./travelOptions.ts";
import type { Route } from "./valhalla.ts";
import { isFixed, tripTimes, type Visit, waitedS } from "./visits.ts";

/** A charger to stop at, and where it lies along the route. */
export interface ChargingStop {
  location: ChargeLocation;
  alongM: number;
  powerKw: number;
}

/** Fast charging: what a long trip needs. */
const MIN_POWER_KW = 50;
/** For a car that can't charge at those. */
const MIN_AC_KW = 11;
const MAX_DETOUR_M = 1500;
/** Chargers this far from the route are looked at (the detour check decides). */
const ALONG_M = 2000;
/** The stretch is sent as a line with a point every so often, in pieces of at most … */
const POINT_EVERY_M = 500;
const PIECE_M = 250_000;

const chargesFast = (plugs: EvPlug[]) => plugs.some((p) => p !== "type2");
const minPowerKw = (plugs: EvPlug[]) => (chargesFast(plugs) ? MIN_POWER_KW : MIN_AC_KW);

/** The charging points worth a stop: fast ones the car has a plug for, else the slow ones. */
const fitting = (loc: ChargeLocation, plugs: EvPlug[]) =>
  loc.connectors.filter(
    (c) =>
      plugs.some((p) => p === c.plug) &&
      c.dc === chargesFast(plugs) &&
      c.powerKw >= minPowerKw(plugs),
  );

export function fastestPower(loc: ChargeLocation, plugs: EvPlug[]): number {
  return Math.max(0, ...fitting(loc, plugs).map((c) => c.powerKw));
}

/** Every one of these points reported as taken (live feeds): a last resort. */
function allTaken(loc: ChargeLocation, plugs: EvPlug[]): boolean {
  const fast = fitting(loc, plugs);
  return fast.length > 0 && fast.every((c) => c.available === 0);
}

/** The charging API didn't answer for a stretch of the route (not: no charger there). */
export class ChargersUnavailableError extends Error {
  override name = "ChargersUnavailableError";
}

/** The battery on this trip, in metres of range (see `Use`). Match Android's Ev.kt. */
export interface Battery {
  fullM: number;
  /** What is in it at the start. */
  startM: number;
  /** What must be left at every charger and at the destination. */
  reserveM: number;
  /** What a full one holds. */
  kwh: number;
  /** The car's own limit, on average until charging gets slow. */
  chargeKw: number;
  plugs: EvPlug[];
}

/** Few cars charge faster on average. */
const USUAL_KW = 150;
/** A car holds its fastest charging only for a while: on average about this share of it. */
const AVERAGE_SHARE = 0.7;

export function batteryOf({
  evRangeKm,
  evStartPct,
  evReservePct,
  evBatteryKwh,
  evMaxKw,
  evPlugs,
}: RouteOptions): Battery {
  const fullM = evRangeKm * 1000;
  return {
    fullM,
    startM: (fullM * evStartPct) / 100,
    reserveM: (fullM * evReservePct) / 100,
    // (without its size: a mid-size car's)
    kwh: evBatteryKwh || evRangeKm * RANGE_KWH_PER_KM,
    // (alternating current doesn't slow down)
    chargeKw: chargesFast(evPlugs) ? evMaxKw * AVERAGE_SHARE || USUAL_KW : evMaxKw || MIN_AC_KW,
    plugs: evPlugs,
  };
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

/**
 * Whether a trip that takes this much of the range needs no charging. A car below the reserve
 * already can't keep it: half does.
 */
export function rangeCovers(usedM: number, battery: Battery): boolean {
  const { start, need } = reaches(battery);
  return usedM <= (start || need);
}

/** Whether a drive that uses much has to charge on the way. */
export const needsCharging = ({ high }: Use, battery: Battery): boolean =>
  !rangeCovers(high.at(-1) ?? 0, battery);

export interface Charge {
  /** Shares of a full battery on arrival, after a drive that used much and one that used little. */
  arrive: Span;
  /** The share reached, limited by a stay the driver set. */
  leave: number;
  /** Time spent charging. Missing when the charger's power isn't known. */
  minutes?: Span;
  /** How much longer to stay to reach the target even on the higher use. */
  extraMin?: number;
  /** A short stay leaves different amounts in the battery on the two drives. */
  leaveHigh?: number;
}

export function chargeInput({ place, alongM }: { place: Place; alongM: number }) {
  return { alongM, powerKw: place.charger?.powerKw, stayMin: place.visit?.stayMin };
}

interface TripStop {
  visit?: Visit;
  minutes?: Span;
  suggested?: boolean;
}

/**
 * Minutes at all stops in route order. Charging may fit in the wait here or shorten a
 * wait further on, so run the itinerary with each end of the charging estimate.
 */
export function stoppedMinutes(
  stops: TripStop[],
  legTimesS: Route["legTimesS"],
  when: TransitTime,
  departure: number | undefined,
): Span | undefined {
  // A stay set by the driver already includes charging.
  const stay = (stop: TripStop, end: 0 | 1) => stop.visit?.stayMin ?? stop.minutes?.[end] ?? 0;
  if (!stops.some((s) => isFixed(s.visit))) {
    const sum = (end: 0 | 1) => stops.reduce((minutes, s) => minutes + stay(s, end), 0);
    return [sum(0), sum(1)];
  }
  const legs = legTimesS?.filter((s) => s !== undefined);
  if (departure === undefined || !legs || legs.length !== legTimesS?.length) return;
  // A suggestion has no leg of its own yet. Keep the whole drive to the next waypoint
  // on that waypoint's leg. Only the time of charging in between matters.
  for (const [i, stop] of stops.entries()) if (stop.suggested) legs.splice(i, 0, 0);
  if (legs.length !== stops.length + 1) return;
  const total = (end: 0 | 1) => {
    const visits = stops.map((s) => ({ ...s.visit, stayMin: stay(s, end) }));
    return Math.round(waitedS(tripTimes(legs, [null, ...visits, null], when, departure)) / 60);
  };
  return [total(0), total(1)];
}

/**
 * The battery at each stop and at the destination, charging what the next leg needs and the
 * reserve: the last stop before the destination is often a short top-up. At the power that both
 * the charger and the car manage (much less near the top) and 85 % efficiency.
 * Aim for the higher use, but never count on more charge than fits in a stay the driver set.
 */
export function chargePlan(
  stops: { alongM: number; powerKw?: number; stayMin?: number }[],
  { cum, low, high }: Use,
  battery: Battery,
): { stops: Charge[]; arrive: Span } {
  const { fullM, startM, reserveM, kwh, chargeKw } = battery;
  const total = cum.at(-1) ?? 0;
  const used = (values: number[], fromM: number, toM: number) =>
    valueAt(cum, values, toM) - valueAt(cum, values, fromM);
  // what is left when the drive so far used much, and when it used little
  let left: Span = [startM, startM];
  let at = 0;
  const driveTo = (m: number): Span => {
    left = [Math.max(0, left[0] - used(high, at, m)), Math.max(0, left[1] - used(low, at, m))];
    at = m;
    return [left[0] / fullM, left[1] / fullM];
  };
  const charged = stops.map(({ alongM, powerKw, stayMin }, i): Charge => {
    const arrive = driveTo(alongM);
    const next = used(high, alongM, stops[i + 1]?.alongM ?? total);
    const [least, most] = left;
    const to = Math.max(least, Math.min(fullM, next + reserveM));
    if (to === least) return { arrive, leave: least / fullM, minutes: [0, 0] };
    if (!powerKw) {
      // Without a time limit the driver can charge to the target. With one, no gain is certain.
      if (stayMin === undefined) left = [to, Math.max(most, to)];
      return { arrive, leave: left[0] / fullM };
    }
    // Metres of range gained per minute, before and after the battery reaches 80%.
    const rate = (kw: number) => (Math.min(powerKw, chargeKw, kw) * 0.85 * fullM) / (60 * kwh);
    const fast = rate(chargeKw);
    const slow = rate(SLOW_KW);
    const chargeFrom = (from: number) => {
      if (from >= to) return { left: from, minutes: 0, extraMin: 0 };
      const fastM = Math.max(0, Math.min(to, fullM * FAST_SHARE) - from);
      const slowM = Math.max(0, to - from - fastM);
      const time = fastM / fast + slowM / slow;
      if (stayMin === undefined) {
        return { left: to, minutes: Math.max(5, Math.round(time / 5) * 5), extraMin: 0 };
      }
      // Compare before rounding to five minutes: even a six-minute charge looks like five.
      const neededMin = Math.ceil(time);
      if (neededMin <= stayMin) return { left: to, minutes: neededMin, extraMin: 0 };
      const gained = Math.min(fastM, stayMin * fast) + Math.max(0, stayMin - fastM / fast) * slow;
      return { left: from + gained, minutes: stayMin, extraMin: neededMin - stayMin };
    };
    const lowCharge = chargeFrom(least);
    const highCharge = chargeFrom(most);
    left = [lowCharge.left, highCharge.left];
    return {
      arrive,
      leave: lowCharge.left / fullM,
      minutes: [highCharge.minutes, lowCharge.minutes],
      extraMin: lowCharge.extraMin || undefined,
      leaveHigh: lowCharge.extraMin ? highCharge.left / fullM : undefined,
    };
  });
  return { stops: charged, arrive: driveTo(total) };
}

/** Faster chargers first: a 150 kW charger saves more time than driving on to a 50 kW one. */
const powerTier = (kw: number) => (kw >= 150 ? 0 : kw >= 100 ? 1 : 2);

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
  plugs: EvPlug[] = ["ccs"],
): ChargingStop | undefined {
  const first = firstAt(cum, fromM);
  const mid = (fromM + toM) / 2;
  const rank = (stop: ChargingStop) =>
    (allTaken(stop.location, plugs) ? 10 : 0) + powerTier(stop.powerKw);
  const better = (a: ChargingStop, b: ChargingStop) => {
    if (rank(a) !== rank(b)) return rank(a) < rank(b);
    if (prefer === "middle") return Math.abs(a.alongM - mid) < Math.abs(b.alongM - mid);
    // further along; between two at about the same spot, the more powerful one
    if (Math.abs(a.alongM - b.alongM) <= 2000) return a.powerKw > b.powerKw;
    return a.alongM > b.alongM;
  };
  let best: ChargingStop | undefined;
  for (const loc of candidates) {
    const powerKw = fastestPower(loc, plugs);
    if (!powerKw) continue;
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
      i = skip > 0 ? firstAt(cum, at + skip, i + 1) : i + 1;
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
 * Charging stops for an electric car. Empty if the battery covers the trip, undefined if no
 * fast charger could be found for a stretch.
 */
export async function planChargingStops(
  shape: LngLat[],
  /** Planned for a drive that uses much. */
  { cum, high }: Use,
  battery: Battery,
  signal?: AbortSignal,
  /** Charging stations already on the route (metres along it): the car charges there. */
  chargedAt: number[] = [],
): Promise<ChargingStop[] | undefined> {
  // everything below is in metres of range used so far, but for where to look for chargers
  const usedAt = (alongM: number) => valueAt(cum, high, alongM);
  const alongAt = (usedM: number) => valueAt(high, cum, usedM);
  const total = high.at(-1) ?? 0;
  const reach = reaches(battery);
  if (rangeCovers(total, battery)) return [];
  const stops: ChargingStop[] = [];
  const minKw = minPowerKw(battery.plugs);
  const charged = chargedAt.map(usedAt).sort((a, b) => a - b);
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
        const [fromM, toM] = [alongAt(w.from), alongAt(w.to)];
        if (toM <= fromM) continue;
        const answers = await Promise.all(
          linesAlong(shape, cum, fromM, toM).map((line) =>
            fetchChargingAlong(line, signal, minKw, ALONG_M).catch((err: unknown) => {
              if ((err as Error).name === "AbortError") throw err;
              return undefined;
            }),
          ),
        );
        const found = answers.flatMap((r) => r?.locations ?? []);
        stop = pickCharger(found, shape, cum, fromM, toM, w.prefer, battery.plugs);
        if (stop) break;
        // nothing found because the service didn't answer is not "no charger there"
        if (answers.includes(undefined)) throw new ChargersUnavailableError();
      }
      if (!stop) return undefined;
      stops.push(stop);
      from = usedAt(stop.alongM);
    }
    usual = reach.fast;
    most = reach.full;
    held = battery.fullM;
    first = false;
  } while (total - from > most);
  return stops;
}

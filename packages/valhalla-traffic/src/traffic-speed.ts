/**
 * Encoding of Valhalla's `TrafficSpeed` struct (valhalla/baldr/traffictile.h).
 *
 * It is a 64-bit bitfield (little endian, first field in the lowest bits):
 *   overall_encoded_speed 7 | encoded_speed1 7 | encoded_speed2 7 | encoded_speed3 7 |
 *   breakpoint1 8 | breakpoint2 8 | congestion1 6 | congestion2 6 | congestion3 6 |
 *   has_incidents 1 | spare 1
 *
 * Speeds are stored in 2 km/h steps. `breakpoint1 == 0` means "no live data" and an
 * overall speed of 0 (with a valid breakpoint) means "closed".
 */

export const UNKNOWN_SPEED_RAW = 127;
export const MAX_SPEED_KPH = (UNKNOWN_SPEED_RAW - 1) * 2; // 252
export const MAX_CONGESTION = 63;

export interface LiveSpeed {
  /** Current speed in km/h. 0 means the edge is closed. */
  speedKph: number;
  /**
   * Congestion from 0 (unknown) / 1 (free flowing) to 63 (standstill). Optional —
   * derived from `freeFlowKph` when given.
   */
  congestion?: number;
  hasIncidents?: boolean;
}

export interface DecodedTrafficSpeed {
  valid: boolean;
  closed: boolean;
  overallSpeedKph: number;
  speedsKph: [number, number, number];
  breakpoints: [number, number];
  congestion: [number, number, number];
  hasIncidents: boolean;
}

/** Raw value meaning "no live traffic on this edge" — what Valhalla's tiles are initialised with. */
export const NO_TRAFFIC = 0n;

function encodeSpeed(kph: number): bigint {
  if (!Number.isFinite(kph) || kph <= 0) return 0n;
  return BigInt(Math.min(UNKNOWN_SPEED_RAW - 1, Math.max(1, Math.round(kph / 2))));
}

/** Congestion value (1..63) from the ratio current / free-flow speed. */
export function congestionFromRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0;
  const clamped = Math.min(1, Math.max(0, ratio));
  return Math.max(1, Math.min(MAX_CONGESTION, Math.round(1 + (1 - clamped) * 62)));
}

/** Encodes a speed that applies uniformly over the whole edge. */
export function encodeTrafficSpeed(live: LiveSpeed): bigint {
  const closed = live.speedKph <= 0;
  const speed = closed ? 0n : encodeSpeed(live.speedKph);
  const congestion = BigInt(
    closed ? MAX_CONGESTION : Math.min(MAX_CONGESTION, Math.max(0, live.congestion ?? 0)),
  );
  let raw = 0n;
  raw |= speed; // overall
  raw |= speed << 7n; // subsegment 1
  raw |= speed << 14n; // subsegment 2 (unused, breakpoint1 = 255)
  raw |= speed << 21n; // subsegment 3 (unused)
  raw |= 255n << 28n; // breakpoint1: subsegment 1 covers the whole edge
  raw |= 255n << 36n; // breakpoint2
  raw |= congestion << 44n;
  raw |= congestion << 50n;
  raw |= congestion << 56n;
  if (live.hasIncidents) raw |= 1n << 62n;
  return raw;
}

export function decodeTrafficSpeed(raw: bigint): DecodedTrafficSpeed {
  const bits = (shift: bigint, width: bigint) => Number((raw >> shift) & ((1n << width) - 1n));
  const overall = bits(0n, 7n);
  const breakpoint1 = bits(28n, 8n);
  const valid = breakpoint1 !== 0 && overall !== UNKNOWN_SPEED_RAW;
  return {
    valid,
    closed: breakpoint1 !== 0 && overall === 0,
    overallSpeedKph: overall * 2,
    speedsKph: [bits(7n, 7n) * 2, bits(14n, 7n) * 2, bits(21n, 7n) * 2],
    breakpoints: [breakpoint1, bits(36n, 8n)],
    congestion: [bits(44n, 6n), bits(50n, 6n), bits(56n, 6n)],
    hasIncidents: bits(62n, 1n) === 1,
  };
}

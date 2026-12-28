import type { OcpdbSites } from "./ocpdb-sites.ts";

/** What a feed says about a charge point now. */
export interface PointState {
  /** The charge point (`Point.id`). */
  id: string;
  /** AVAILABLE, CHARGING, … (OCPI); anything else says nothing about it. */
  status: string | undefined;
  /** When it was reported (ms); NaN: unknown. */
  at: number;
  /** Who reports it: an operator's states stop together. */
  owner: string;
}

const HOUR = 3_600_000;
/**
 * A state that says a car is there, or that none is, is not believed after two weeks. In France
 * (2026-12-25) the "free" reports thin out up to there and then stay: 9,000 were older than a week,
 * 5,500 than two, 3,400 than a month and still 2,150 than three months. Those chargers have stopped reporting.
 * "Out of order" may last.
 */
const EXPIRES_MS = 14 * 24 * HOUR;
const LASTS = new Set(["OUTOFORDER", "INOPERATIVE"]);
/** Clocks differ; a report from later than this is from a clock that is wrong. */
const AHEAD_MS = 10 * 60_000;

/**
 * How long an operator with `points` charge points may be silent before its states count as
 * stopped: a day for a small one, an hour for one with thousands. On a holiday morning (2026-12-25)
 * 1 in 100 charge points changed per hour, at night fewer: from 2,400 points on, an hour without a
 * single report means a file that is written a few times a day (Freshmile's 8,700 points).
 */
export const quietMs = (points: number) => Math.min(24, Math.max(1, 2400 / points)) * HOUR;

/**
 * Puts a feed's full list of states in place of the earlier ones and returns how many charge
 * points have one now (`known`) and how many were in the list (`matched`). No state (and so no count on the card, never a wrong "free") for: a charge
 * point missing in the list, one with a time ahead of the clock, an operator that stopped reporting
 * (`quietMs`), and one that has been free or busy for two weeks. A charge point listed twice (France)
 * has its newer report, of two from the same second the one that isn't "free".
 *
 * Throws, and leaves the earlier states, when fewer than `least` of our charge points are in the list
 * or none has a state to believe: an empty answer, an error with status 200, half a file.
 */
export function applyStates(
  sites: OcpdbSites,
  states: Iterable<PointState>,
  now = Date.now(),
  least = 0,
): { known: number; matched: number } {
  const best = new Map<number, PointState>();
  const owners = new Map<string, { points: number; newest: number }>();
  for (const s of states) {
    const time = s.at <= now + AHEAD_MS ? s.at : 0;
    const owner = owners.get(s.owner);
    if (owner) {
      owner.points++;
      if (time > owner.newest) owner.newest = time;
    } else owners.set(s.owner, { points: 1, newest: time });
    if (!time) continue;
    const point = sites.point(s.id);
    if (point === undefined) continue;
    const seen = best.get(point);
    if (!seen || s.at > seen.at || (s.at === seen.at && seen.status === "AVAILABLE"))
      best.set(point, s);
  }
  const matched = best.size;
  if (matched < least) throw new Error(`states of only ${matched} charge points, not ${least}`);
  const believed = new Map<number, PointState>();
  for (const [point, s] of best) {
    const owner = owners.get(s.owner);
    if (
      owner &&
      now - owner.newest <= quietMs(owner.points) &&
      (now - s.at <= EXPIRES_MS || LASTS.has(s.status ?? ""))
    )
      believed.set(point, s);
  }
  if (least && !believed.size) throw new Error("no charge point has a current state");
  let known = 0;
  for (let point = 0; point < sites.pointCount; point++) {
    const s = believed.get(point);
    if (sites.setStatus(point, s?.status, s?.at ?? 0)) known++;
  }
  return { known, matched };
}

/** Offsets by zone and hour: a feed has thousands of times in a few hundred hours. */
const offsets = new Map<string, number>();
const formats = new Map<string, Intl.DateTimeFormat>();

function offsetMs(zone: string, utc: number): number {
  const hour = Math.floor(utc / HOUR);
  const key = `${zone}${hour}`;
  const known = offsets.get(key);
  if (known !== undefined) return known;
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
    formats.set(zone, format);
  }
  const name = format.formatToParts(hour * HOUR).find((p) => p.type === "timeZoneName")?.value;
  const m = /([+-])(\d\d):(\d\d)/.exec(name ?? "");
  const ms = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60_000 : 0;
  if (offsets.size > 20_000) offsets.clear();
  offsets.set(key, ms);
  return ms;
}

/**
 * A feed's time in ms. One without a zone is the country's local time, whatever the format's
 * standard says ("2026-12-25T10:10:01" at 08:10 UTC in Lithuania). NaN when it isn't a time.
 */
export function timeOf(text: string | undefined, zone: string): number {
  const iso = text?.trim().replace(" ", "T") ?? "";
  if (/(Z|[+-]\d\d:?\d\d)$/.test(iso)) return Date.parse(iso);
  const local = Date.parse(`${iso}Z`);
  if (!Number.isFinite(local)) return Number.NaN;
  return local - offsetMs(zone, local - offsetMs(zone, local));
}

import type { AskTime } from "@openwebmap/shared/ask";
import type { RouteOptions } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import { bestItinerary, endOfDay } from "../outing/outing.ts";
import {
  optionsQuery,
  planTransit,
  type TransitItinerary,
  type TransitPlan,
} from "../transit/motis.ts";
import { fromLocalInput, toLocalInput } from "../transit/time.ts";

/**
 * A day out by public transport ("a pool, an hour by train at most, home by seven"): when to
 * leave, the way there, the last way back. Put together on the device from two plans, like an
 * Outing (ADR 0019).
 */

const DAYS = ["su", "mo", "tu", "we", "th", "fr", "sa"];
/** Without a word about the hour. */
const MORNING = "09:00";
/** Later than this nobody leaves for a day out any more: tomorrow then. */
const LAST_HOUR = "17:00";
/** As the service has it (apps/ask/src/time.ts). */
const NIGHT_ENDS = "05:00";

/** A trip whose start has passed that long ago isn't the one the question means now. */
const OLD_MS = 3_600_000;
export const isPast = (leave: number | undefined, now: number) =>
  leave !== undefined && leave < now - OLD_MS;

/**
 * When a day out begins: in time for the hour asked for, else in the morning, never before now.
 * And which day that is; half past midnight on Saturday still is one's Saturday.
 */
export function startOf(
  time: AskTime | undefined,
  withinMin: number,
  now: number,
  timeZone?: string,
): { leave: number; day: AskTime["day"] } {
  const clock = toLocalInput(now, timeZone);
  const today = DAYS.indexOf(weekday(clock));
  const wanted = time?.day === "weekend" ? (today === 0 ? 0 : 6) : DAYS.indexOf(time?.day ?? "");
  // (at one in the morning "tomorrow" is after the night)
  const late = clock.slice(11) < NIGHT_ENDS;
  let days = time?.day === "tomorrow" ? (late ? 0 : 1) : wanted >= 0 ? (wanted - today + 7) % 7 : 0;
  if (!time && clock.slice(11) >= LAST_HOUR) days = 1;
  const day = weekday(plusDays(clock, days)) as AskTime["day"];
  if (time?.at === "now") return { leave: now, day };
  const on = (h: string) =>
    fromLocalInput(`${plusDays(clock, days + (h < NIGHT_ENDS ? 1 : 0))}T${h}`, timeZone) as number;
  const at = time?.at ? on(time.at) - withinMin * 60_000 : on(MORNING);
  return { leave: Math.max(now, at), day };
}
const weekday = (clock: string) => DAYS[new Date(`${clock.slice(0, 10)}T12:00Z`).getUTCDay()] ?? "";
const plusDays = (clock: string, days: number) =>
  new Date(Date.parse(`${clock.slice(0, 10)}T12:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

export interface DayPlan {
  there: TransitItinerary;
  /** It takes longer than was asked for: the timetable has nothing faster at that hour. */
  tooLong?: true;
  /** The last way back that day, or before `back`; none: nobody gets home then. */
  home?: TransitItinerary;
}

/** Every way there is; around the corner that is a walk, and MOTIS names no other. */
const waysOf = ({ itineraries, walk }: TransitPlan) => [...itineraries, ...(walk ? [walk] : [])];

interface When {
  leave: number;
  back?: string | undefined;
  /** "An hour by train at most" */
  withinMin?: number | undefined;
  timeZone: string;
  /** The first place's hours that day, "10:00–18:00", and its time zone. */
  open?: { hours: string | undefined; timeZone: string };
}

export async function planDay(
  { from, to, last = to }: { from: LngLat; to: LngLat; last?: LngLat },
  { leave, back, withinMin = Infinity, timeZone, open }: When,
  options: RouteOptions,
  signal: AbortSignal,
  plan: typeof planTransit = planTransit,
): Promise<DayPlan | undefined> {
  const asked = optionsQuery({ ...options, sharing: false });
  const day = toLocalInput(leave, timeZone).slice(0, 10);
  // (home "by midnight" or "by one" is in the night after; by seven when it is eight is too late)
  const homeBy = (on: string) => fromLocalInput(`${on}T${back}`, timeZone) ?? 0;
  const until = !back
    ? endOfDay(leave, timeZone)
    : homeBy(back < NIGHT_ENDS && homeBy(day) <= leave ? plusDays(day, 1) : day);
  const [out, ret] = await Promise.all([
    plan({ from, to, time: leave, arriveBy: false, ...asked }, signal),
    plan({ from: last, to: from, time: until, arriveBy: true, ...asked }, signal),
  ]);
  const inTime = (it: TransitItinerary) => it.end - it.start <= withinMin * 60_000;
  const best = (ways: TransitItinerary[], late: boolean) =>
    bestItinerary(ways.filter(inTime), late) ?? bestItinerary(ways, late);
  let there = best(waysOf(out), false);
  if (!there) return undefined;
  // nobody wants to stand in front of the door for an hour
  const sameDay = toLocalInput(there.end, timeZone).slice(0, 10) === day;
  const opens = open && sameDay && opensAfter(open.hours, there.end, open.timeZone);
  if (opens && opens < until) {
    const later = await plan({ from, to, time: opens, arriveBy: true, ...asked }, signal);
    const ways = waysOf(later).filter((it) => it.start >= leave && it.end <= opens);
    const then = best(ways, true);
    if (then && (inTime(then) || !inTime(there))) there = then;
  }
  const arrived = there.end;
  const wayHome = bestItinerary(
    waysOf(ret).filter((it) => it.start > arrived && it.end <= until),
    true,
  );
  return {
    there,
    ...(inTime(there) ? {} : { tooLong: true as const }),
    ...(wayHome ? { home: wayHome } : {}),
  };
}

/** "10:00–12:00, 17:00+" → its spans, each to midnight at most. */
const spansOf = (hours: string | undefined) =>
  [...(hours ?? "").matchAll(/(\d\d:\d\d)(?:–(\d\d:\d\d)|\+)/g)].map(([, opens = "", closes]) => ({
    opens,
    closes: !closes || closes <= opens ? "24:00" : closes,
  }));

/** When a place that is still closed then opens on that day. */
function opensAfter(hours: string | undefined, ms: number, timeZone: string): number | undefined {
  const there = toLocalInput(ms, timeZone);
  const clock = there.slice(11);
  const spans = spansOf(hours);
  if (spans.some((s) => s.opens <= clock && clock < s.closes)) return undefined;
  const next = spans.find((s) => s.opens > clock);
  return next && fromLocalInput(`${there.slice(0, 10)}T${next.opens}`, timeZone);
}

/** Whether "10:00–12:00, 14:00–17:00" has any time between two clocks; undefined: can't tell. */
export function openBetween(hours: string | undefined, from: string, to: string) {
  const spans = spansOf(hours);
  if (!spans.length) return undefined;
  return spans.some((s) => s.opens < to && s.closes > from);
}

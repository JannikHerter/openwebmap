import type { AskTime } from "@openwebmap/shared/ask";
import type { RouteOptions } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import { bestItinerary, endOfDay } from "../outing/outing.ts";
import { optionsQuery, planTransit, type TransitItinerary } from "../transit/motis.ts";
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

/** When a day out begins: in time for the hour asked for, else in the morning, never before now. */
export function leaveAt(
  time: AskTime | undefined,
  withinMin: number,
  now: number,
  timeZone?: string,
): number {
  const clock = toLocalInput(now, timeZone);
  const today = DAYS.indexOf(weekday(clock));
  const wanted = time?.day === "weekend" ? (today === 0 ? 0 : 6) : DAYS.indexOf(time?.day ?? "");
  let days = time?.day === "tomorrow" ? 1 : wanted >= 0 ? (wanted - today + 7) % 7 : 0;
  if (!time && clock.slice(11) >= LAST_HOUR) days = 1;
  const on = (h: string) =>
    fromLocalInput(
      `${new Date(Date.parse(`${clock.slice(0, 10)}T12:00Z`) + days * 86_400_000).toISOString().slice(0, 10)}T${h}`,
      timeZone,
    ) as number;
  const at = time?.at && time.at !== "now" ? on(time.at) - withinMin * 60_000 : on(MORNING);
  return Math.max(now, at);
}
const weekday = (clock: string) => DAYS[new Date(`${clock.slice(0, 10)}T12:00Z`).getUTCDay()] ?? "";

/** The day it is, for the opening hours of a question that names none. */
export const dayOf = (leave: number, timeZone?: string) =>
  weekday(toLocalInput(leave, timeZone)) as AskTime["day"];

export interface DayPlan {
  there: TransitItinerary;
  /** The last way back that day, or before `back`; none: nobody gets home then. */
  home?: TransitItinerary;
}

export async function planDay(
  { from, to, last = to }: { from: LngLat; to: LngLat; last?: LngLat },
  { leave, back, timeZone }: { leave: number; back?: string | undefined; timeZone: string },
  options: RouteOptions,
  signal: AbortSignal,
  plan: typeof planTransit = planTransit,
): Promise<DayPlan | undefined> {
  const asked = optionsQuery({ ...options, sharing: false });
  const day = toLocalInput(leave, timeZone).slice(0, 10);
  const until = (back && fromLocalInput(`${day}T${back}`, timeZone)) || endOfDay(leave, timeZone);
  const [out, ret] = await Promise.all([
    plan({ from, to, time: leave, arriveBy: false, ...asked }, signal),
    plan({ from: last, to: from, time: until, arriveBy: true, ...asked }, signal),
  ]);
  const there = bestItinerary(out.itineraries, false) ?? out.walk;
  if (!there) return undefined;
  const home = bestItinerary(
    ret.itineraries.filter((it) => it.start > there.end && it.end <= until),
    true,
  );
  return { there, ...(home ? { home } : {}) };
}

/** Whether "10:00–12:00, 14:00–17:00" has any time between two clocks; undefined: can't tell. */
export function openBetween(hours: string | undefined, from: string, to: string) {
  const spans = [...(hours ?? "").matchAll(/(\d\d:\d\d)(?:–(\d\d:\d\d)|\+)/g)];
  if (!spans.length) return undefined;
  return spans.some(([, opens = "", closes]) => {
    const end = !closes || closes <= opens ? "24:00" : closes;
    return opens < to && end > from;
  });
}

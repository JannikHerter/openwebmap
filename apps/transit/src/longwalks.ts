import { ceilMinutes } from "./access.ts";
import type { MotisItinerary, MotisLeg, MotisPlan, PlanOffset } from "./motis.ts";

/**
 * Trips with a longer walk to the first or from the last stop than asked for, when it is worth
 * it: to the next village, where a bus runs that doesn't come here, or to a station with a
 * faster line. MOTIS doesn't look at how far people walk (it takes 40 minutes on foot to arrive
 * one minute earlier), so these come from a search of their own, next to the plain one:
 * every minute beyond the limit asked for counts twice in it, and `worthWalking` keeps what
 * saves more time than it walks. (docs/data-sources/transit.md#longer-walks)
 */

/** The longest such walk (in a city less: access.ts). */
export const LONG_WALK_S = 45 * 60;
/** A change more counts as this many minutes. */
const CHANGE_MIN = 5;
/** MOTIS refuses a search window of 12 hours (plan_max_search_window_minutes). */
const MAX_WINDOW_S = 11 * 3600;
/** Where little runs, a page covers days: longer walks are looked for in this much of it at once. */
const STRETCH_S = 21 * 3600;
/** Trips this long before and after count when a trip is compared: the next page has them. */
const AROUND_S = 90 * 60;
/** At most this many trips more than the plain page has. */
const MAX_ADDED = 5;

/** What MOTIS gets for a walk: the minutes beyond `limitS` count twice. */
export const charged = (walkS: number, limitS: number): number => {
  const w = ceilMinutes(walkS);
  return w + Math.max(0, w - ceilMinutes(limitS));
};

/** The walk (whole minutes) behind a `charged` time. */
export const uncharged = (chargedS: number, limitS: number): number => {
  const limit = ceilMinutes(limitS);
  return chargedS <= limit ? chargedS : limit + (chargedS - limit) / 2;
};

export const chargedOffsets = (offsets: PlanOffset[], limitS: number): PlanOffset[] =>
  offsets.map((o) => (o.mode === "WALK" ? { ...o, duration: charged(o.duration, limitS) } : o));

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

/** The walk to the first stop / from the last one (MOTIS names the ends START and END). */
const walkTo = (it: MotisItinerary): MotisLeg | undefined => {
  const l = it.legs[0];
  return l?.mode === "WALK" && l.from.name === "START" && !l.from.stopId ? l : undefined;
};
const walkFrom = (it: MotisItinerary): MotisLeg | undefined => {
  const l = it.legs.at(-1);
  return it.legs.length > 1 && l?.mode === "WALK" && l.to.name === "END" && !l.to.stopId
    ? l
    : undefined;
};

/**
 * A trip planned with charged offsets, with its real walks: it starts later, or ends earlier.
 * Undefined if none of its walks is longer than asked for (the plain search has that one).
 */
export function realWalks(
  it: MotisItinerary,
  preMaxS: number,
  postMaxS: number,
): MotisItinerary | undefined {
  const first = walkTo(it);
  const last = walkFrom(it);
  const longFirst = first && first.duration > ceilMinutes(preMaxS);
  const longLast = last && last.duration > ceilMinutes(postMaxS);
  if (!longFirst && !longLast) return undefined;
  const legs = [...it.legs];
  if (longFirst) {
    const duration = uncharged(first.duration, preMaxS);
    const start = iso(Date.parse(first.endTime) - duration * 1000);
    legs[0] = {
      ...first,
      duration,
      startTime: start,
      scheduledStartTime: start,
      from: { ...first.from, departure: start, scheduledDeparture: start },
    };
  }
  if (longLast) {
    const duration = uncharged(last.duration, postMaxS);
    const end = iso(Date.parse(last.startTime) + duration * 1000);
    legs[legs.length - 1] = {
      ...last,
      duration,
      endTime: end,
      scheduledEndTime: end,
      to: { ...last.to, arrival: end, scheduledArrival: end },
    };
  }
  const startTime = legs[0]?.startTime ?? it.startTime;
  const endTime = legs.at(-1)?.endTime ?? it.endTime;
  const duration = (Date.parse(endTime) - Date.parse(startTime)) / 1000;
  return { ...it, legs, startTime, endTime, duration };
}

/** The time a page covers (epoch seconds, `to` excluded): departures, or with arriveBy arrivals. */
export interface Page {
  from: number;
  to: number;
  arriveBy: boolean;
  /** It goes back in time from `to`: an earlier page, or the first one with arriveBy. */
  back: boolean;
}

/** The time that says which page a trip is on. */
export const timeOn = (page: Page, it: MotisItinerary): number =>
  Date.parse(page.arriveBy ? it.endTime : it.startTime) / 1000;

export const isOn = (page: Pick<Page, "from" | "to">, at: number): boolean =>
  at >= page.from && at < page.to;

export function pageOf(res: MotisPlan, query: URLSearchParams): Page | undefined {
  const at = (cursor: string | undefined) =>
    Number(/^(?:EARLIER|LATER)\|(\d+)$/.exec(cursor ?? "")?.[1]);
  const from = at(res.previousPageCursor);
  const to = at(res.nextPageCursor);
  if (!(to > from)) return undefined;
  const arriveBy = query.get("arriveBy") === "true";
  const cursor = query.get("pageCursor");
  return { from, to, arriveBy, back: cursor ? cursor.startsWith("EARLIER") : arriveBy };
}

/** A page in parts of a day at most, the one nearest to the time asked for first. */
export function stretches(page: Page): Page[] {
  const out: Page[] = [];
  if (page.back)
    for (let to = page.to; to > page.from; to -= STRETCH_S)
      out.push({ ...page, from: Math.max(page.from, to - STRETCH_S), to });
  else
    for (let from = page.from; from < page.to; from += STRETCH_S)
      out.push({ ...page, from, to: Math.min(page.to, from + STRETCH_S) });
  return out;
}

/**
 * A stretch and `aroundS` before and after it, but nothing before the time asked for (after it,
 * with arriveBy): those trips can't be taken.
 */
export function around(page: Page, asked: Date, aroundS = AROUND_S): Page {
  const minute = Math.floor(asked.getTime() / 60_000) * 60;
  let from = page.from - aroundS;
  let to = page.to + aroundS;
  if (!page.arriveBy && minute <= page.from) from = Math.max(from, minute);
  if (page.arriveBy && minute + 60 >= page.to) to = Math.min(to, minute + 60);
  return { ...page, from, to };
}

/** A trip and the time that says which page it is on: MOTIS', before its walks are filled in. */
export interface PagedTrip {
  it: MotisItinerary;
  at: number;
}

/**
 * MOTIS' answer with the longer walks found in the `stretch` of its page. After that stretch,
 * or when there are too many trips, the page ends: the next one goes on from there.
 */
export function withLongWalks(
  res: MotisPlan,
  plain: PagedTrip[],
  added: PagedTrip[],
  page: Page,
  stretch: Page,
): MotisPlan {
  let from = page.back ? stretch.from : page.from;
  let to = page.back ? page.to : stretch.to;
  const all = [...plain, ...added].sort((a, b) => (page.back ? b.at - a.at : a.at - b.at));
  // the first trip (from the time asked for) that is too many
  const over = all[plain.length + MAX_ADDED]?.at;
  if (over !== undefined && over !== all[0]?.at) {
    if (page.back) from = Math.max(from, over + 60);
    else to = Math.min(to, over);
  }
  const ms = Date.parse;
  return {
    ...res,
    itineraries: all
      .filter((t) => isOn({ from, to }, t.at))
      .map((t) => t.it)
      .sort((a, b) => ms(a.startTime) - ms(b.startTime) || ms(a.endTime) - ms(b.endTime)),
    ...(page.back ? { previousPageCursor: `EARLIER|${from}` } : { nextPageCursor: `LATER|${to}` }),
  };
}

/** Every kind of line but those that only run when called (ODM, GTFS route type 715). */
const RUNNING_MODES =
  "TRAM,SUBWAY,FERRY,AIRPLANE,BUS,COACH,HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_FAST_RAIL,REGIONAL_RAIL,SUBURBAN,FUNICULAR,AERIAL_LIFT,CABLE_CAR,OTHER";

/** The searches for trips with longer walks in this time. */
export function longWalkQueries(
  plain: URLSearchParams,
  { from, to, arriveBy }: Page,
  preMaxS: number,
  postMaxS: number,
): URLSearchParams[] {
  // MOTIS sees a long walk start that much earlier, or end that much later, than it does
  const early = arriveBy ? 0 : Math.max(0, LONG_WALK_S - preMaxS);
  const late = arriveBy ? Math.max(0, LONG_WALK_S - postMaxS) : 0;
  const queries: URLSearchParams[] = [];
  for (let start = from - early; start < to + late; start += MAX_WINDOW_S) {
    const end = Math.min(to + late, start + MAX_WINDOW_S);
    const q = new URLSearchParams(plain);
    q.delete("pageCursor");
    q.set("time", iso((arriveBy ? end : start) * 1000));
    q.set("searchWindow", String(end - start));
    // only this time, however few there are
    q.set("numItineraries", "0");
    const modes = plain.get("transitModes");
    q.set(
      "transitModes",
      modes && !/\bTRANSIT\b/.test(modes)
        ? modes
            .split(",")
            .filter((m) => m !== "ODM")
            .join(",")
        : RUNNING_MODES,
    );
    queries.push(q);
  }
  return queries;
}

/** Lines that only run when called: DELFI types many as plain buses, but their names say so. */
const ON_CALL_NAME = /ruf-?(?:bus|taxi)|anruf|taxi-?bus|bedarfsverkehr/i;
/** Anruf-Sammel-Taxi, Anruf-Linien-Taxi: "AST 7", "74ALT", not "Alt-Tegel". */
const ON_CALL_CODE = /(?<!\p{L})A[SL]T(?!\p{L})/u;

export function onCall(it: MotisItinerary): boolean {
  return it.legs.some((l) => {
    if (l.mode === "ODM") return true;
    const name = `${l.headsign ?? ""}|${l.displayName ?? ""}|${l.routeLongName ?? ""}`;
    return ON_CALL_NAME.test(name) || ON_CALL_CODE.test(name);
  });
}

const summary = (it: MotisItinerary) => ({
  it,
  start: Date.parse(it.startTime) / 60_000,
  end: Date.parse(it.endTime) / 60_000,
  walk: it.legs.reduce((s, l) => s + (l.mode === "WALK" ? l.duration / 60 : 0), 0),
  onCall: onCall(it),
});
type Summary = ReturnType<typeof summary>;

/**
 * Whether `far` saves more minutes than `near` (leaves later, arrives earlier) than it walks more.
 * What it loses at the other end counts a third: an hour earlier both ways is another trip, but
 * nobody leaves at 23:00 instead of 04:00 to arrive half an hour earlier.
 */
const saves = (far: Summary, near: Summary) => {
  const later = far.start - near.start;
  const earlier = near.end - far.end;
  const count = (min: number) => (min < 0 ? min / 3 : min);
  const changes = Math.max(0, near.it.transfers - far.it.transfers) * CHANGE_MIN;
  return count(later) + count(earlier) + changes > far.walk - near.walk;
};

/**
 * The trips with longer walks (`far`) worth offering next to the others. One with a bus that has
 * to be called doesn't make one without pointless.
 */
export function worthWalking(others: MotisItinerary[], far: MotisItinerary[]): MotisItinerary[] {
  const known = others.map(summary);
  const added: MotisItinerary[] = [];
  for (const f of far.map(summary).sort((a, b) => a.walk - b.walk || a.end - b.end)) {
    if (known.some((n) => (f.onCall || !n.onCall) && !saves(f, n))) continue;
    known.push(f);
    added.push(f.it);
  }
  return added;
}

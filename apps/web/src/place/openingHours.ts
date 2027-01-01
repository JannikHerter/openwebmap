import { formatTime, formatWeekday, sameDay } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { locale, t } from "../lib/i18n.ts";
import { germanStateCode, loadCountryAt } from "../lib/region.ts";
import { loadZones } from "../lib/zone.ts";
import { type Interval, openNights } from "./nights.ts";
import { nextChange, openAt, simpleSchedule, type WeekSchedule } from "./simpleHours.ts";

/** Where a place is, for its public and school holidays: country, and the state if known. */
export interface HolidayRegion {
  country?: string;
  state?: string;
}

/** The location object the parser wants (Nominatim's shape). */
async function nominatim(lngLat: LngLat, region: HolidayRegion = {}) {
  const country = region.country ?? (await loadCountryAt())?.(lngLat);
  const iso = country === "de" ? germanStateCode(region.state) : undefined;
  return {
    lat: String(lngLat[1]),
    lon: String(lngLat[0]),
    address: {
      // the parser has no holidays for Liechtenstein (a "PH" rule would fail): Austria's are
      // the closest (15 August, the Catholic feast days)
      ...(country ? { country_code: country === "li" ? "at" : country } : {}),
      ...(iso ? { "ISO3166-2-lvl4": iso } : {}),
    },
  };
}

export interface OpeningInfo extends OpenState {
  comment?: string;
  /** Next 7 days starting today: weekday label + "08:00–18:00, ..." */
  week: Array<{ label: string; ranges: string; today: boolean }>;
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>();

function placeParts(at: Date | number, timeZone: string) {
  let format = zoneFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    zoneFormats.set(timeZone, format);
  }
  return Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)]));
}

/** Seven local days, each mapping its wall-clock hours to instants for evaluateOpenStates.
 * Walk real hours to skip the spring gap and offer the repeated autumn hour just once. */
export function placeHours(timeZone: string, now = Date.now()) {
  const hour = 3_600_000;
  const today = placeParts(now, timeZone).day;
  const days: Map<number, number>[] = [];
  let day: number | undefined;
  for (let at = Math.floor(now / hour) * hour - 24 * hour; ; at += hour) {
    const p = placeParts(at, timeZone);
    if (!days.length && p.day !== today) continue;
    // not at hour 0: the Azores skip it in spring and have two in autumn
    if (p.day !== day) {
      if (days.length === 7) return days;
      days.push(new Map());
      day = p.day;
    }
    days.at(-1)?.set(p.hour ?? 0, at);
  }
}

/**
 * "Now" on the place's clock, as a Date whose local fields show that time: opening hours
 * are wall-clock times of the place, also for someone planning from another time zone.
 * Times derived from it (the next change, the week) are shown as the place's local time.
 */
export function placeNow(now: Date | number, timeZone: string): Date {
  const p = placeParts(now, timeZone);
  return new Date(
    p.year ?? 0,
    (p.month ?? 1) - 1,
    p.day ?? 1,
    p.hour ?? 0,
    p.minute ?? 0,
    p.second ?? 0,
  );
}

/** "opens 9:00 AM" today, "opens Mon at 9:00 AM" on another day. */
export function nextChangeText({ state, at, nextChange }: OpenState): string | undefined {
  if (!nextChange || state === "unknown") return undefined;
  const time = formatTime(nextChange);
  return sameDay([+at], [+nextChange])
    ? t(state === "open" ? "closesAt" : "opensAt", { time })
    : t(state === "open" ? "closesOn" : "opensOn", { day: formatWeekday(nextChange), time });
}

const clock = (minutes: number, day: Date) => {
  if (minutes >= 24 * 60) return "24:00";
  const t = new Date(day);
  t.setHours(0, minutes, 0, 0);
  return formatTime(t);
};

function simpleState(week: WeekSchedule, now: Date): OpenState {
  const info: OpenState = { state: openAt(week, now) ? "open" : "closed", at: now };
  const next = nextChange(week, now);
  if (next) info.nextChange = next;
  return info;
}

/** The card's view of a simple schedule (see simpleHours.ts), without the library. */
function simpleInfo(week: WeekSchedule, now: Date): OpeningInfo {
  const info: OpeningInfo = { ...simpleState(week, now), week: [] };
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  for (let d = 0; d < 7; d++) {
    const day = new Date(start);
    day.setDate(start.getDate() + d);
    const ranges = (week[(day.getDay() + 6) % 7] ?? [])
      .map(([a, b]) => `${clock(a, day)}–${clock(b, day)}`)
      .join(", ");
    info.week.push({ label: formatWeekday(day), ranges: ranges || "–", today: d === 0 });
  }
  return info;
}

// Once loaded, a new list can go straight to the complete answer. In particular a
// change of filters shouldn't briefly blank the hours of places that stay on screen.
let parser: typeof import("opening_hours") | undefined;

async function loadParser() {
  parser ??= await import("opening_hours");
  return parser.default;
}

/** The value without its rules for public and school holidays. */
export const withoutHolidays = (value: string) =>
  value
    // "Mo-Sa 09:00-20:00, PH off": a rule of its own after a comma
    .replace(/((?:\d|off|closed|open|"))\s*,\s*(?=(?:PH|SH)\b)/g, "$1; ")
    .split(";")
    // "Mo-Sa,PH,SH 09:00-20:00": some of several days
    .map((rule) =>
      rule.replace(/(\w)(?:\s*,\s*(?:PH|SH)\b)+/g, "$1").replace(/\b(?:PH|SH)\s*,\s*/g, ""),
    )
    .filter((rule) => !/\b(?:PH|SH)\b/.test(rule))
    .join(";");

/**
 * The parsed hours. The library knows the holidays of most countries, not of all (none of the
 * United Kingdom's without its part, none of Iceland's; school holidays of a few). A value that
 * needs unknown ones is read without those rules: right on all other days.
 */
async function parseHours(
  OpeningHours: Awaited<ReturnType<typeof loadParser>>,
  value: string,
  now: Date,
  lngLat: LngLat,
  region?: HolidayRegion,
) {
  const place = await nominatim(lngLat, region);
  const parse = (text: string) => {
    const oh = new OpeningHours(
      text,
      place as never,
      { locale: locale.split("-")[0] ?? "en", mode: 0 } as never,
    );
    // (the calendar is looked up only now)
    oh.getStateString(now, true);
    return oh;
  };
  let oh: ReturnType<typeof parse>;
  try {
    oh = parse(value);
  } catch (error) {
    if (!/\b(?:PH|SH)\b/.test(value)) throw error;
    oh = parse(withoutHolidays(value));
  }
  let nights: Interval[] | undefined;
  try {
    nights = openNights(oh, parse, midnight(now), HORIZON_DAYS + 1);
  } catch {
    // the library's own answers, then
  }
  return { oh, nights };
}

type Hours = Awaited<ReturnType<typeof parseHours>>;

const HORIZON_DAYS = 8;

const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate());

/** Open or not, and until when, in the coming eight days. */
function stateAt({ oh, nights }: Hours, now: Date): OpenState & { comment?: string } {
  const horizon = new Date(now.getTime() + HORIZON_DAYS * 86_400_000);
  const theirs = oh.getStateString(now, true);
  let state: OpenState["state"] = theirs;
  let next = nights ? undefined : oh.getNextChange(now, horizon);
  let comment = oh.getComment(now);
  if (nights) {
    const current = nights.find(([from, to]) => from <= now && now < to);
    state = !current ? "closed" : current[2] ? "unknown" : "open";
    next = current ? current[1] : nights.find(([from]) => from > now)?.[0];
    // another remark ("Christmas Day", until midnight) is no change
    if (current)
      for (const [from, to, unknown] of nights)
        if (+from === Number(next) && unknown === current[2]) next = to;
    if (next && next >= horizon) next = undefined;
    if (current) comment = current[3];
    // (a night that wasn't has nothing to say)
    else if (theirs !== "closed") comment = undefined;
  }
  return { state, at: now, ...(next ? { nextChange: next } : {}), ...(comment ? { comment } : {}) };
}

/**
 * Evaluates an OSM `opening_hours` value. Simple values are read here; for the rest the parser
 * library (~1 MB, with holiday calendars) is loaded, only when a place needs it.
 */
export async function evaluateOpeningHours(
  value: string,
  lngLat: LngLat,
  region?: HolidayRegion,
): Promise<OpeningInfo | undefined> {
  const zoneAt = await loadZones([lngLat]);
  const simple = simpleSchedule(value);
  if (simple) return simpleInfo(simple, placeNow(Date.now(), zoneAt(lngLat)));
  const OpeningHours = await loadParser();
  const now = placeNow(Date.now(), zoneAt(lngLat));
  const hours = await parseHours(OpeningHours, value, now, lngLat, region).catch(() => undefined);
  if (!hours) return undefined;
  const info: OpeningInfo = { ...stateAt(hours, now), week: [] };

  const start = midnight(now);
  for (let d = 0; d < 7; d++) {
    // calendar days, not 24 h steps: the week the clocks change has a 23 h and a 25 h day
    const from = new Date(start);
    from.setDate(start.getDate() + d);
    const to = new Date(from);
    to.setDate(from.getDate() + 1);
    const intervals =
      hours.nights?.filter(([a, b]) => a < to && b > from) ?? hours.oh.getOpenIntervals(from, to);
    const ranges = intervals
      .map(([begins, ends, unknown]) => {
        const a = begins < from ? from : begins;
        const b = ends > to ? to : ends;
        const end = b.getTime() >= to.getTime() - 60_000 ? "24:00" : formatTime(b);
        return `${formatTime(a)}–${end}${unknown ? "?" : ""}`;
      })
      .join(", ");
    info.week.push({ label: formatWeekday(from), ranges: ranges || "–", today: d === 0 });
  }
  return info;
}

export interface OpenState {
  state: "open" | "closed" | "unknown";
  /** Time of evaluation and the next change, both on the place's clock. */
  at: Date;
  nextChange?: Date;
}

/**
 * Open/closed + next change for a list, all at the same instant. If we need the parser,
 * give the caller a snapshot of the answers we already have before waiting for it.
 */
export async function evaluateOpenStates(
  items: Array<{ id: string; value: string; lngLat: LngLat; region?: HolidayRegion }>,
  at = new Date(),
  onPending?: (known: Map<string, OpenState>) => void,
): Promise<Map<string, OpenState>> {
  const zones = loadZones(items.map((item) => item.lngLat));
  const zoneAt = zones instanceof Promise ? await zones : zones;
  const clocks = new Map<string, Date>();
  const nowAt = (lngLat: LngLat) => {
    const zone = zoneAt(lngLat);
    const now = clocks.get(zone) ?? placeNow(at, zone);
    clocks.set(zone, now);
    return now;
  };
  const out = new Map<string, OpenState>();
  // most values are simple: only load the library for the others
  const rest: typeof items = [];
  for (const item of items) {
    const week = simpleSchedule(item.value);
    if (!week) {
      rest.push(item);
      continue;
    }
    out.set(item.id, simpleState(week, nowAt(item.lngLat)));
  }
  if (!rest.length) return out;
  if (!parser) onPending?.(new Map(out));
  // Offline or an old tab after a deploy: the simple schedules still hold.
  const OpeningHours = await loadParser().catch(() => undefined);
  if (!OpeningHours) return out;
  for (const item of rest) {
    const now = nowAt(item.lngLat);
    try {
      const hours = await parseHours(OpeningHours, item.value, now, item.lngLat, item.region);
      const { comment: _comment, ...state } = stateAt(hours, now);
      out.set(item.id, state);
    } catch {
      // unparseable opening_hours: leave out
    }
  }
  return out;
}

import { type Core, loadCore, loadedCore } from "../engine/core.ts";
import { Writer } from "../engine/wire.ts";
import { formatTime, formatWeekday, HOUR, sameDay } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { locale, t } from "../lib/i18n.ts";
import { loadCountryAt } from "../lib/region.ts";
import { loadZones } from "../lib/zone.ts";
import type { Place } from "../search/photon.ts";

/*
 * What an OSM `opening_hours` value means is decided in Rust, for both apps
 * (engine/crates/owm-core/src/hours). Here: the clock of the place, the country for its holidays,
 * and the answers in the user's language.
 */

/** Where a place is, for its public and school holidays: country, and the state if known. */
export interface HolidayRegion {
  country?: string;
  state?: string;
}

/** An `opening_hours` value and where it applies. */
export interface PlaceHours {
  value: string;
  lngLat: LngLat;
  region?: HolidayRegion;
}

export interface OpenState {
  state: "open" | "closed" | "unknown";
  /** Time of evaluation and the next change, both on the place's clock. */
  at: Date;
  nextChange?: Date;
}

export interface OpeningInfo extends OpenState {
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

const QUARTER_MS = 15 * 60_000;
/** Milliseconds ahead of UTC, by the quarter of an hour: the clocks of our time only change between two of them. */
const offsets = new Map<string, number>();

/** As asking Intl each time, which takes longer than everything else here together. */
function offsetMs(at: number, timeZone: string): number {
  const quarter = Math.floor(at / QUARTER_MS);
  const key = `${quarter} ${timeZone}`;
  let offset = offsets.get(key);
  if (offset === undefined) {
    const p = placeParts(quarter * QUARTER_MS, timeZone);
    const local = Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day, p.hour, p.minute);
    offset = local - quarter * QUARTER_MS;
    // (a page that stays open for weeks)
    if (offsets.size >= 1000) offsets.clear();
    offsets.set(key, offset);
  }
  return offset;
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
  const local = new Date(+now + offsetMs(+now, timeZone));
  return new Date(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
    local.getUTCHours(),
    local.getUTCMinutes(),
    local.getUTCSeconds(),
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

const MINUTE = 60_000;
const DAY = 86_400_000;
/** As the Rust code numbers them; it says 3 for a value that can't be read. */
const STATES = ["closed", "open", "unknown"] as const;
/** The days whose clock the request names: today and the eight looked ahead. */
const CLOCK_DAYS = 9;

/** The time at a place: its day, the minute, and how far it is ahead of UTC on the next days. */
function writeClock(w: Writer, at: Date, timeZone: string) {
  const now = at.getTime() + offsetMs(at.getTime(), timeZone);
  const day = Math.floor(now / DAY);
  w.i32(day);
  w.i32(Math.floor((now - day * DAY) / MINUTE));
  for (let d = 0; d < CLOCK_DAYS; d++) {
    const noon = (day + d + 0.5) * DAY;
    w.i32(offsetMs(noon, timeZone) / MINUTE);
  }
}

export interface HoursAnswer {
  state: OpenState["state"];
  /** When that changes, in minutes from the midnight today began with. */
  next: number | undefined;
  /** From today on, if asked for: from, to (minutes after midnight), and whether that is sure. */
  week: Array<Array<{ from: number; to: number; sure: boolean }>>;
}

/** Whether these places are open at a moment. Undefined for a value that can't be read. */
export function askHours(
  core: Core,
  places: Array<PlaceHours & { timeZone: string }>,
  at: Date,
  week = false,
): Array<HoursAnswer | undefined> {
  const zones = [...new Set(places.map((p) => p.timeZone))];
  const w = new Writer();
  w.i32(zones.length);
  for (const zone of zones) writeClock(w, at, zone);
  w.i32(places.length);
  for (const { value, lngLat, region, timeZone } of places) {
    w.i32(zones.indexOf(timeZone));
    w.text(region?.country ?? "");
    w.text(region?.state ?? "");
    w.f64(lngLat[0]);
    w.f64(lngLat[1]);
    w.text(value);
    w.u8(week ? 1 : 0);
  }
  const r = core.call("hours", w.bytes());
  return places.map(() => {
    const state = STATES[r.u8()];
    if (!state) return undefined;
    const next = r.i32();
    const range = () => ({ from: r.i32(), to: r.i32(), sure: r.u8() === 1 });
    return {
      state,
      next: next < 0 ? undefined : next,
      week: Array.from({ length: week ? 7 : 0 }, () => r.list(range)),
    };
  });
}

/** Holidays depend on the country. Its borders are only loaded for a value that needs them. */
function withCountry(place: PlaceHours): PlaceHours | Promise<PlaceHours> {
  if (place.region?.country || !/\b(?:PH|SH)\b|ferien|feiertag/i.test(place.value)) return place;
  return loadCountryAt().then((countryAt) => {
    const country = countryAt?.(place.lngLat);
    return country ? { ...place, region: { ...place.region, country } } : place;
  });
}

/** So many minutes after the midnight `now`'s day began with. */
function minutesInto(now: Date, minutes: number): Date {
  const t = new Date(now);
  t.setHours(0, minutes, 0, 0);
  return t;
}

// End the day at 24:00 (24.00 in Danish) on a 24-hour clock. On a 12-hour
// clock, distinguish midnight from the start of the day without mixing clocks.
const time = { hour: HOUR, minute: "2-digit" } as const;
const endOfDay = new Intl.DateTimeFormat(locale, time).resolvedOptions().hour12
  ? undefined
  : new Date(0).toLocaleTimeString(locale, { ...time, hourCycle: "h24", timeZone: "UTC" });

// Wall-clock minutes have no date, so no change to summer time.
const clock = (minutes: number) => formatTime(minutes * MINUTE, "UTC");

function formatRange({ from, to, sure }: HoursAnswer["week"][number][number]): string {
  if (!endOfDay && sure && from === 0 && to === 24 * 60) return t("open24h");
  const end = to === 24 * 60 ? (endOfDay ?? t("hoursMidnight")) : clock(to);
  return `${clock(from)}–${end}${sure ? "" : "?"}`;
}

/** Evaluates an OSM `opening_hours` value for a place's card. */
export async function evaluateOpeningHours(
  value: string,
  lngLat: LngLat,
  region: HolidayRegion = {},
): Promise<OpeningInfo | undefined> {
  const [core, zoneAt, place] = await Promise.all([
    loadCore(),
    loadZones([lngLat]),
    withCountry({ value, lngLat, region }),
  ]);
  const timeZone = zoneAt(lngLat);
  const at = new Date();
  const [answer] = askHours(core, [{ ...place, timeZone }], at, true);
  if (!answer) return undefined;
  const now = placeNow(at, timeZone);
  return {
    state: answer.state,
    at: now,
    ...(answer.next !== undefined && { nextChange: minutesInto(now, answer.next) }),
    week: answer.week.map((ranges, d) => ({
      label: formatWeekday(minutesInto(now, (d * 24 + 12) * 60)),
      ranges: ranges.map(formatRange).join(", ") || "–",
      today: d === 0,
    })),
  };
}

export function placesWithHours(places: Place[]) {
  const items = [];
  for (const { id, tags, lngLat, country, state } of places) {
    const value = tags?.opening_hours;
    if (!value) continue;
    const region = { ...(country ? { country } : {}), ...(state ? { state } : {}) };
    items.push({ id, value, lngLat, region });
  }
  return items;
}

/**
 * Open/closed + next change for a list, all at the same instant. `onPending` is called when the
 * answers have to wait for a download. Places whose hours can't be read are left out.
 */
export async function evaluateOpenStates(
  items: Array<PlaceHours & { id: string }>,
  at = new Date(),
  onPending?: () => void,
): Promise<Map<string, OpenState>> {
  if (!items.length) return new Map();
  if (!loadedCore()) onPending?.();
  const [core, zoneAt, places] = await Promise.all([
    loadCore(),
    loadZones(items.map((item) => item.lngLat)),
    Promise.all(items.map(withCountry)),
  ]);
  const zoned = places.map((place) => ({ ...place, timeZone: zoneAt(place.lngLat) }));
  const clocks = new Map(zoned.map(({ timeZone }) => [timeZone, placeNow(at, timeZone)]));
  const out = new Map<string, OpenState>();
  askHours(core, zoned, at).forEach((answer, i) => {
    const item = items[i];
    const now = clocks.get(zoned[i]?.timeZone ?? "");
    if (!answer || !item || !now) return;
    const { state, next } = answer;
    out.set(item.id, {
      state,
      at: now,
      ...(next !== undefined && { nextChange: minutesInto(now, next) }),
    });
  });
  return out;
}

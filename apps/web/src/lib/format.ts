import { locale, speechLocale, t, tn } from "./i18n.ts";

const numberFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const integerFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });

/** 3.46 → "3.5" / "3,5" depending on the language (one decimal at most). */
export function formatDecimal(n: number): string {
  return numberFmt.format(n);
}

const percentFmt = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });

/** 20 → "20%" / "20 %" depending on the language. */
export function formatPercent(n: number): string {
  return percentFmt.format(n / 100);
}

const priceFmt = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });

/** 1160 (cents) → "€11.60" / "11,60 €" depending on the language. */
export function formatPrice(cents: number): string {
  return priceFmt.format(cents / 100);
}

/** 104831 → "104,831" / "104.831" depending on the language. */
export function formatCount(n: number): string {
  return integerFmt.format(n);
}
/** "09:00" in German and Dutch, "9:00 AM" in English (not "09:00 AM"). */
export const HOUR: "numeric" | "2-digit" = locale.startsWith("en") ? "numeric" : "2-digit";

export type DistanceUnits = "kilometres" | "miles";

/** Match Android's distance rounding. Route data, thresholds and shared links stay metric. */
function distances(units: DistanceUnits) {
  const miles = units === "miles";
  const kmPerUnit = miles ? 1.609344 : 1;
  const small = miles ? "foot" : "meter";
  const large = miles ? "mile" : "kilometer";
  // Keep the number even in languages where the singular unit can stand alone.
  const symbol = (unit: string, fallback: string) =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" })
      .formatToParts(1)
      .find((p) => p.type === "unit")?.value ?? fallback;
  const short = symbol(small, miles ? "ft" : "m");
  const long = symbol(large, miles ? "mi" : "km");
  const spoken = (unit: string) =>
    new Intl.NumberFormat(speechLocale, {
      style: "unit",
      unit,
      unitDisplay: "long",
      maximumFractionDigits: 1,
      useGrouping: false,
    });
  const spokenSmall = spoken(small);
  const spokenLarge = spoken(large);

  function format(meters: number, voice: boolean) {
    // Feet up to a quarter mile, metres until rounding would show "1000 m".
    if (meters < (miles ? 402.336 : 975)) {
      const value = miles ? meters / 0.3048 : meters;
      const step = value < 100 ? 10 : 50;
      const rounded = Math.round(value / step) * step;
      return voice ? spokenSmall.format(rounded) : `${rounded} ${short}`;
    }
    const value = meters / (kmPerUnit * 1000);
    if (voice) return spokenLarge.format(value < 10 ? value : Math.round(value));
    return `${value < 10 ? numberFmt.format(value) : Math.round(value)} ${long}`;
  }

  const thousandths = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
  const precise = (meters: number) => `${miles ? Math.round(meters / 0.3048) : meters} ${short}`;
  return {
    units,
    kmPerUnit,
    symbol: long,
    formatShortDistance: precise,
    formatDistance: (meters: number) => format(meters, false),
    formatSpokenDistance: (meters: number) => format(meters, true),
    // Keep single metres between close turns so a short stretch never reads "0 m".
    formatManeuverDistance: (meters: number) =>
      meters < 10 ? precise(meters) : format(meters, false),
    // The ruler keeps single metres or feet, so you can aim for a particular distance.
    formatMeasuredDistance(meters: number) {
      const value = Math.round(miles ? meters / 0.3048 : meters);
      return (miles ? meters < 402.336 : value < 1000)
        ? `${value} ${short}`
        : `${thousandths.format(meters / (kmPerUnit * 1000))} ${long}`;
    },
  };
}

export const kilometres = distances("kilometres");
export const miles = distances("miles");

export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  // "23 min", "23 Min.", "23 min"
  const min = t("minAbbr");
  if (minutes < 60) return `${minutes} ${min}`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  // "2 h 23 min", "2 Std. 23 Min.", "2 u 23 min"
  const unit = t("hourAbbr");
  return m ? `${h} ${unit} ${m} ${min}` : `${h} ${unit}`;
}

const TIME = { hour: HOUR, minute: "2-digit" } as const;
const DAY_TIME = { weekday: "short", day: "numeric", month: "short", ...TIME } as const;
const DATE = { dateStyle: "short" } as const;
const LONG_DATE = { weekday: "long", day: "numeric", month: "long" } as const;
const DAY_YEAR_TIME = { ...DAY_TIME, year: "numeric" } as const;

const formats = new Map<unknown, Map<string | number, Intl.DateTimeFormat>>();
/** One formatter per kind and zone (the device's without one): making one is slow. */
function dateFormat(options: Intl.DateTimeFormatOptions, timeZone?: string): Intl.DateTimeFormat {
  const byZone = formats.get(options) ?? new Map<string | number, Intl.DateTimeFormat>();
  formats.set(options, byZone);
  // a formatter keeps the zone it was made in, a phone on a ferry doesn't
  const key = timeZone ?? new Date().getTimezoneOffset();
  let format = byZone.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { ...options, ...(timeZone && { timeZone }) });
    byZone.set(key, format);
  }
  return format;
}

/** The time on the device's clock, or on the clock of a zone (`zoneAt`). */
export function formatTime(date: Date | number, timeZone?: string): string {
  return dateFormat(TIME, timeZone).format(date);
}

/** "Monday, November 12" / "Montag, 12. November", on the device's calendar or a zone's. */
export function formatDate(date: Date | number, timeZone?: string): string {
  return dateFormat(LONG_DATE, timeZone).format(date);
}

/** "Mon, Nov 12, 10:00"; with the year when it isn't this year ("until Mon, Nov 12, 2029"). */
export function formatDateTime(iso: string | number, now = new Date(), timeZone?: string): string {
  const date = new Date(iso);
  const thisYear = date.getFullYear() === now.getFullYear();
  return dateFormat(thisYear ? DAY_TIME : DAY_YEAR_TIME, timeZone).format(date);
}

/** Whether the clocks of a zone show another time than the device's at that moment. */
export function isElsewhere(at: Date | number, timeZone: string): boolean {
  return formatDateTime(+at, new Date(at), timeZone) !== formatDateTime(+at, new Date(at));
}

/**
 * How many minutes a zone's clocks are ahead of the device's at that moment; negative: behind.
 * Both are read as if they were UTC, so that neither clock's change hour gets in the way.
 */
export function minutesAhead(at: Date | number, timeZone: string): number {
  const clock = (zone?: string) => {
    const format = new Intl.DateTimeFormat("sv", {
      ...(zone && { timeZone: zone }),
      dateStyle: "short",
      timeStyle: "short",
    });
    // Swedish writes "2026-12-25 14:05"
    return Date.parse(`${format.format(at).replace(" ", "T")}Z`);
  };
  return (clock(timeZone) - clock()) / 60_000;
}

/** The time where it happens: "18:40", and "18:40 local time" where the device's clock differs. */
export function formatTimeAt(at: Date | number, timeZone: string): string {
  const time = formatTime(at, timeZone);
  return isElsewhere(at, timeZone) ? t("localTime", { time }) : time;
}

/** `formatDateTime` where it happens (unknown: on the device's clock), marked like `formatTimeAt`. */
export function formatDateTimeAt(iso: string | number, timeZone?: string): string {
  const time = formatDateTime(iso, undefined, timeZone);
  return timeZone && isElsewhere(new Date(iso), timeZone) ? t("localTime", { time }) : time;
}

/**
 * From a departure to an arrival, each on the clock of its place: "09:00–18:40 local time".
 * `dated`: with the day of the departure.
 */
export function formatSpan(
  [start, from]: [at: number, timeZone: string],
  [end, to]: [at: number, timeZone: string],
  dash = " – ",
  dated = false,
): string {
  const departure = dated ? formatDateTime(start, undefined, from) : formatTime(start, from);
  const time = `${departure}${dash}${formatTime(end, to)}`;
  return isElsewhere(start, from) || isElsewhere(end, to) ? t("localTime", { time }) : time;
}

/** Whether two moments, each on the clock of its place, fall on the same date. */
export function sameDay(
  [a, zoneA]: [at: number, timeZone?: string],
  [b, zoneB]: [at: number, timeZone?: string],
): boolean {
  const day = (at: number, timeZone?: string) => dateFormat(DATE, timeZone).format(at);
  return day(a, zoneA) === day(b, zoneB);
}

export function formatAgo(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return t("justNow");
  if (minutes < 60) return t("minutesAgo", { n: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 36) return t("hoursAgo", { n: hours });
  const days = Math.round(hours / 24);
  return days < 2 ? t("dayAgo") : tn("daysAgo", days);
}

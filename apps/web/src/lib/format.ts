import { locale, speechLocale, t, tn } from "./i18n.ts";

const numberFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const integerFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });

/** 3.46 → "3.5" / "3,5" depending on the language (one decimal at most). */
export function formatDecimal(n: number): string {
  return numberFmt.format(n);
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
const timeFmt = new Intl.DateTimeFormat(locale, { hour: HOUR, minute: "2-digit" });
const dateTimeFmt = new Intl.DateTimeFormat(locale, {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: HOUR,
  minute: "2-digit",
});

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

export function formatTime(date: Date): string {
  return timeFmt.format(date);
}

const dateFmt = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" });

/** "Monday, November 12" / "Montag, 12. November". */
export function formatDate(date: Date): string {
  return dateFmt.format(date);
}

const dateTimeYearFmt = new Intl.DateTimeFormat(locale, {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: HOUR,
  minute: "2-digit",
});

/** "Mon, Nov 12, 10:00"; with the year when it isn't this year ("until Mon, Nov 12, 2029"). */
export function formatDateTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  return (date.getFullYear() === now.getFullYear() ? dateTimeFmt : dateTimeYearFmt).format(date);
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

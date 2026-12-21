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

/** "km" and "m" as the language writes them: the same in Latin-script languages, "كم" in Arabic. */
function unitsOf(tag: string): { km: string; m: string } {
  const unit = (name: string, fallback: string) =>
    new Intl.NumberFormat(tag, { style: "unit", unit: name, unitDisplay: "short" })
      .formatToParts(1)
      .find((p) => p.type === "unit")?.value ?? fallback;
  return { km: unit("kilometer", "km"), m: unit("meter", "m") };
}
const UNITS = unitsOf(locale);
const SPEECH_UNITS = unitsOf(speechLocale);

export function formatDistance(meters: number, units = UNITS): string {
  // from 975 m on, "1 km" (not "1000 m")
  if (meters < 975) {
    const rounded = meters < 100 ? Math.round(meters / 10) * 10 : Math.round(meters / 50) * 50;
    return `${rounded} ${units.m}`;
  }
  const km = meters / 1000;
  return `${km < 10 ? numberFmt.format(km) : Math.round(km)} ${units.km}`;
}

/** The ruler keeps metre precision so you can aim for a particular distance. */
const measuredKm = new Intl.NumberFormat(locale, {
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
});
export function formatMeasuredDistance(meters: number): string {
  const m = Math.round(meters);
  return m < 1000 ? `${m} ${UNITS.m}` : `${measuredKm.format(m / 1000)} ${UNITS.km}`;
}

/** Keep Valhalla's single metres between close turns so a short stretch never reads "0 m". */
export function formatManeuverDistance(meters: number): string {
  return meters < 10 ? `${meters} ${UNITS.m}` : formatDistance(meters);
}

/** `formatDistance` for what the voice says (in `speechLanguage`, English for Arabic). */
export const formatSpokenDistance = (meters: number): string =>
  formatDistance(meters, SPEECH_UNITS);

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

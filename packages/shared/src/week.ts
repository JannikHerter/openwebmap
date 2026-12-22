/**
 * Hours of the week in the region's local time. Germany, the Netherlands, Belgium and
 * Luxembourg share one time zone, so "Saturday 14:00" means the same everywhere.
 */
export const REGION_TIME_ZONE = "Europe/Berlin";

const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    });
    formats.set(timeZone, format);
  }
  return format;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Weekday (0 = Monday), hour (0–23) and date ("2026-12-06") at `ms` in local time, the region's by default. */
export function weekHour(
  ms: number,
  timeZone = REGION_TIME_ZONE,
): { day: number; hour: number; date: string } {
  const p: Record<string, string> = {};
  for (const { type, value } of formatFor(timeZone).formatToParts(ms)) p[type] = value;
  return {
    day: Math.max(0, WEEKDAYS.indexOf(p.weekday ?? "")),
    hour: Number(p.hour) % 24,
    date: `${p.year}-${p.month}-${p.day}`,
  };
}

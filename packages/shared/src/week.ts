/**
 * The clock of the seven countries we started with (they share it), for what has no place of
 * its own. Where something has a place, take that one's zone (zone.ts).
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

/** Weekday (0 = Monday), hour (0–23) and date ("2026-12-06") at `ms` on the clock of a zone. */
export function weekHour(
  ms: number,
  timeZone: string,
): { day: number; hour: number; date: string } {
  const p: Record<string, string> = {};
  for (const { type, value } of formatFor(timeZone).formatToParts(ms)) p[type] = value;
  return {
    day: Math.max(0, WEEKDAYS.indexOf(p.weekday ?? "")),
    hour: Number(p.hour) % 24,
    date: `${p.year}-${p.month}-${p.day}`,
  };
}

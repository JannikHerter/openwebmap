import { formatDateTime, formatTime, isElsewhere, sameDay } from "./format.ts";
import { t } from "./i18n.ts";

/**
 * From a departure to an arrival, each on the clock of its place: "09:00–18:40 local time".
 * Show both days across midnight. `dated` also dates a same-day departure.
 */
export function formatSpan(
  [start, from]: [at: number, timeZone: string],
  [end, to]: [at: number, timeZone: string],
  dash = " – ",
  dated = false,
): string {
  const overnight = !sameDay([start, from], [end, to]);
  const departure =
    dated || overnight ? formatDateTime(start, undefined, from) : formatTime(start, from);
  const arrival = overnight ? formatDateTime(end, undefined, to) : formatTime(end, to);
  const time = `${departure}${dash}${arrival}`;
  return isElsewhere(start, from) || isElsewhere(end, to) ? t("localTime", { time }) : time;
}

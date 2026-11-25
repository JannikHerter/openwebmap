/**
 * The common, simple `opening_hours` values ("Mo-Fr 08:00-18:00; Sa 09:00-14:00", "24/7")
 * evaluated without the full parser library (111 kB gzipped, with holiday calendars). Anything
 * else — public holidays, months, weeks, overnight ranges, comments, "+", additional-rule
 * commas — returns undefined and goes to the library. Times are local, like the library's.
 */

const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;
const DAY = "(?:Mo|Tu|We|Th|Fr|Sa|Su)";
const DAY_SELECTOR = new RegExp(`^${DAY}(?:-${DAY})?(?:,${DAY}(?:-${DAY})?)*$`);
const RANGE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-4]):([0-5]\d)$/;

/** Minutes after midnight, [from, to) per weekday, Monday first. */
export type WeekSchedule = Array<Array<[number, number]>>;

function daysOf(selector: string): number[] | undefined {
  if (!DAY_SELECTOR.test(selector)) return undefined;
  const out = new Set<number>();
  for (const part of selector.split(",")) {
    const [a, b] = part.split("-") as [string, string | undefined];
    const from = DAYS.indexOf(a as (typeof DAYS)[number]);
    const to = b === undefined ? from : DAYS.indexOf(b as (typeof DAYS)[number]);
    // "Fr-Mo" wraps over the weekend
    for (let i = 0; i < 7; i++) {
      const d = (from + i) % 7;
      out.add(d);
      if (d === to) break;
    }
  }
  return [...out];
}

function rangesOf(times: string): Array<[number, number]> | undefined {
  if (times === "off" || times === "closed") return [];
  const out: Array<[number, number]> = [];
  for (const part of times.split(",")) {
    const m = RANGE.exec(part.trim());
    if (!m) return undefined;
    const from = Number(m[1]) * 60 + Number(m[2]);
    const to = Number(m[3]) * 60 + Number(m[4]);
    if (to > 24 * 60 || to <= from) return undefined; // overnight: the library knows the rules
    out.push([from, to]);
  }
  return out;
}

/** The weekly schedule of a simple value, or undefined if the library has to evaluate it. */
export function simpleSchedule(value: string): WeekSchedule | undefined {
  const v = value.trim();
  if (v === "24/7") return DAYS.map(() => [[0, 24 * 60]]);
  if (!v || v.length > 300) return undefined;
  const week: WeekSchedule = DAYS.map(() => []);
  let any = false;
  for (const rawRule of v.split(";")) {
    const rule = rawRule.trim();
    if (!rule) continue;
    const space = rule.indexOf(" ");
    const head = space === -1 ? rule : rule.slice(0, space);
    const hasDays = /^(Mo|Tu|We|Th|Fr|Sa|Su)/.test(head);
    const days = hasDays ? daysOf(head) : [0, 1, 2, 3, 4, 5, 6];
    const ranges = rangesOf(hasDays ? rule.slice(space + 1).trim() : rule);
    if (!days || !ranges || (hasDays && space === -1)) return undefined;
    // a later rule replaces the earlier ones for the days it names
    for (const d of days) week[d] = ranges.map((r) => [r[0], r[1]] as [number, number]);
    any = true;
  }
  return any ? week : undefined;
}

const weekday = (date: Date) => (date.getDay() + 6) % 7;
const minuteOf = (date: Date) => date.getHours() * 60 + date.getMinutes();

export function openAt(week: WeekSchedule, at: Date): boolean {
  const m = minuteOf(at);
  return (week[weekday(at)] ?? []).some(([a, b]) => m >= a && m < b);
}

/** The next time within `days` days at which the place opens or closes. */
export function nextChange(week: WeekSchedule, now: Date, days = 8): Date | undefined {
  const open = openAt(week, now);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  for (let d = 0; d <= days; d++) {
    const day = new Date(start);
    day.setDate(start.getDate() + d);
    const boundaries = (week[weekday(day)] ?? []).flatMap(([a, b]) => [a, b]).sort((x, y) => x - y);
    for (const minute of boundaries) {
      const t = new Date(day);
      t.setHours(0, minute, 0, 0);
      if (t <= now) continue;
      if (openAt(week, t) !== open) return t;
    }
  }
  return undefined;
}

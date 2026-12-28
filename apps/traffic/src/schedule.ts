/**
 * Parses the German validity texts used by the Autobahn GmbH feeds, e.g.
 *   "19.11.26 von 07:00 bis 16:00 Uhr"
 *   "19.11.26 20:00 bis zum 21.11.26 05:00 Uhr."
 *   "Jeden Montag, Dienstag und Freitag zwischen dem 17.11.26 und dem 28.11.26 von 20:00 bis 05:00 Uhr."
 *   "Beginn: 19.11.26 um 13:08 Uhr" / "Ende: 19.11.26 um 18:00 Uhr"
 * All times are local German time (Europe/Berlin).
 */

const TZ = "Europe/Berlin";

export interface TimeWindow {
  start: number;
  end: number;
}

export interface RecurringWindow {
  /** First and last local date (UTC ms of local midnight) the rule applies to. */
  fromDay: number;
  toDay: number;
  /** 0 = Sunday ... 6 = Saturday */
  weekdays: Set<number>;
  startMinute: number;
  endMinute: number;
}

export interface Schedule {
  windows: TimeWindow[];
  recurring: RecurringWindow[];
  startsAt?: number;
  endsAt?: number;
}

const WEEKDAYS: Record<string, number> = {
  sonntag: 0,
  montag: 1,
  dienstag: 2,
  mittwoch: 3,
  donnerstag: 4,
  freitag: 5,
  samstag: 6,
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The wall clock at `t`, German time unless another zone is given. */
export function localParts(t: number, timeZone = TZ): LocalParts {
  const p: Record<string, string> = {};
  for (const part of partsFormatter(timeZone).formatToParts(new Date(t))) p[part.type] = part.value;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    weekday: SHORT_WEEKDAYS.indexOf(p.weekday ?? ""),
  };
}

function offsetMs(t: number, zone: string): number {
  const p = localParts(t, zone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return asUtc - Math.floor(t / 60_000) * 60_000;
}

/**
 * Converts a wall clock time (by default German time) to a UTC timestamp. Minutes past the end of the day are clock
 * times of the next one (29 * 60 is 05:00), also when the clocks change in between.
 */
export function germanTime(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  zone = TZ,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess - offsetMs(guess, zone);
  const corrected = guess - offsetMs(t, zone);
  if (corrected !== t) t = corrected;
  return t;
}

const DATE = String.raw`(\d{2})\.(\d{2})\.(\d{2,4})`;
const TIME = String.raw`(\d{1,2}):(\d{2})`;

function year(y: string | undefined): number {
  const n = Number(y);
  return n < 100 ? 2000 + n : n;
}

/** The minute a daily window ends, counted from its first day's midnight: overnight past 24 h. */
const endOfWindow = (from: number, to: number) => (to <= from ? to + 24 * 60 : to);

const reSingleDay = new RegExp(`^${DATE} von ${TIME} bis ${TIME} Uhr`);
const reRange = new RegExp(`^${DATE},? ${TIME}(?: Uhr)? bis zum ${DATE},? ${TIME} Uhr`);
const reRecurring = new RegExp(
  `^Jeden (.+?) zwischen dem ${DATE} und dem ${DATE} von ${TIME} bis ${TIME} Uhr`,
);
const reBegin = new RegExp(`^Beginn: ${DATE} um ${TIME} Uhr`);
const reEnd = new RegExp(`^Ende: ${DATE} um ${TIME} Uhr`);

export function parseSchedule(lines: string[]): Schedule {
  const schedule: Schedule = { windows: [], recurring: [] };
  for (const raw of lines) {
    const line = raw.trim();
    const single = reSingleDay.exec(line);
    const range = single ? null : reRange.exec(line);
    const recurring = single || range ? null : reRecurring.exec(line);
    const begin = reBegin.exec(line);
    const endMatch = reEnd.exec(line);
    if (single) {
      const m = single;
      const [, d, mo, y, h1, mi1, h2, mi2] = m.map(String);
      const from = Number(h1) * 60 + Number(mi1);
      const to = Number(h2) * 60 + Number(mi2);
      schedule.windows.push({
        start: germanTime(year(y), Number(mo), Number(d), 0, from),
        end: germanTime(year(y), Number(mo), Number(d), 0, endOfWindow(from, to)),
      });
    } else if (range) {
      const m = range;
      const [, d1, mo1, y1, h1, mi1, d2, mo2, y2, h2, mi2] = m.map(String);
      schedule.windows.push({
        start: germanTime(year(y1), Number(mo1), Number(d1), Number(h1), Number(mi1)),
        end: germanTime(year(y2), Number(mo2), Number(d2), Number(h2), Number(mi2)),
      });
    } else if (recurring) {
      const m = recurring;
      const [, days, d1, mo1, y1, d2, mo2, y2, h1, mi1, h2, mi2] = m.map(String);
      const weekdays = new Set<number>();
      if (/^Tag$/i.test((days ?? "").trim())) for (let i = 0; i < 7; i++) weekdays.add(i);
      else
        for (const name of (days ?? "").split(/,\s*|\s+und\s+/)) {
          const day = WEEKDAYS[name.trim().toLowerCase()];
          if (day !== undefined) weekdays.add(day);
        }
      schedule.recurring.push({
        fromDay: Date.UTC(year(y1), Number(mo1) - 1, Number(d1)),
        toDay: Date.UTC(year(y2), Number(mo2) - 1, Number(d2)),
        weekdays,
        startMinute: Number(h1) * 60 + Number(mi1),
        endMinute: Number(h2) * 60 + Number(mi2),
      });
    } else if (begin) {
      const m = begin;
      const [, d, mo, y, h, mi] = m.map(String);
      schedule.startsAt = germanTime(year(y), Number(mo), Number(d), Number(h), Number(mi));
    } else if (endMatch) {
      const m = endMatch;
      const [, d, mo, y, h, mi] = m.map(String);
      schedule.endsAt = germanTime(year(y), Number(mo), Number(d), Number(h), Number(mi));
    }
  }

  // Derive overall start/end for display when not stated explicitly
  const starts = schedule.windows.map((w) => w.start);
  const ends = schedule.windows.map((w) => w.end);
  for (const r of schedule.recurring) {
    const from = new Date(r.fromDay);
    const to = new Date(r.toDay);
    starts.push(
      germanTime(
        from.getUTCFullYear(),
        from.getUTCMonth() + 1,
        from.getUTCDate(),
        0,
        r.startMinute,
      ),
    );
    ends.push(
      germanTime(
        to.getUTCFullYear(),
        to.getUTCMonth() + 1,
        to.getUTCDate(),
        0,
        endOfWindow(r.startMinute, r.endMinute),
      ),
    );
  }
  if (schedule.startsAt === undefined && starts.length) schedule.startsAt = Math.min(...starts);
  if (schedule.endsAt === undefined && ends.length) schedule.endsAt = Math.max(...ends);
  return schedule;
}

/** Whether a recurring rule is active at local day `dayUtc` (local midnight as UTC ms). */
function ruleCovers(
  rule: RecurringWindow,
  dayUtc: number,
  weekday: number,
  minute: number,
): boolean {
  if (dayUtc < rule.fromDay || dayUtc > rule.toDay || !rule.weekdays.has(weekday)) return false;
  if (rule.endMinute > rule.startMinute) {
    return minute >= rule.startMinute && minute < rule.endMinute;
  }
  // overnight rule starting on this day
  return minute >= rule.startMinute;
}

function ruleCoversOvernightTail(
  rule: RecurringWindow,
  prevDayUtc: number,
  prevWeekday: number,
  minute: number,
): boolean {
  if (rule.endMinute > rule.startMinute) return false;
  if (prevDayUtc < rule.fromDay || prevDayUtc > rule.toDay || !rule.weekdays.has(prevWeekday)) {
    return false;
  }
  return minute < rule.endMinute;
}

/**
 * Returns whether the schedule is active at `now`, or undefined if the texts did not contain
 * any machine-readable time information.
 */
export function scheduleActive(schedule: Schedule, now: number): boolean | undefined {
  const hasRules = schedule.windows.length > 0 || schedule.recurring.length > 0;
  if (!hasRules) {
    if (schedule.startsAt === undefined && schedule.endsAt === undefined) return undefined;
    return (
      (schedule.startsAt === undefined || schedule.startsAt <= now) &&
      (schedule.endsAt === undefined || now < schedule.endsAt)
    );
  }
  if (schedule.windows.some((w) => w.start <= now && now < w.end)) return true;
  if (schedule.recurring.length) {
    const p = localParts(now);
    const day = Date.UTC(p.year, p.month - 1, p.day);
    const minute = p.hour * 60 + p.minute;
    const prevDay = day - 24 * 3600_000;
    const prevWeekday = (p.weekday + 6) % 7;
    for (const rule of schedule.recurring) {
      if (ruleCovers(rule, day, p.weekday, minute)) return true;
      if (ruleCoversOvernightTail(rule, prevDay, prevWeekday, minute)) return true;
    }
  }
  return false;
}

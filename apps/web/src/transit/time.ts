/** Transit times in the local time zone of each stop and the journey planner's time field. */

/** A moment on the clock of its place. */
export type Clock = [at: number, timeZone: string];

/** Now, rounded up to the next 5 minutes (a nicer default in the time field). */
export function roundedNow(): number {
  const step = 5 * 60_000;
  return Math.ceil(Date.now() / step) * step;
}

const pad = (n: number) => String(n).padStart(2, "0");

const formats = new Map<string, Intl.DateTimeFormat>();

/** What the clocks of a zone show, as if it were UTC. */
function wallClock(ms: number, timeZone: string): number {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("sv-SE", {
      timeZone,
      dateStyle: "short",
      timeStyle: "medium",
    });
    formats.set(timeZone, format);
  }
  return Date.parse(`${format.format(ms).replace(" ", "T")}Z`);
}

/** Epoch ms → "2026-11-20T08:15" on the clocks of a zone, without one on the browser's. */
export function toLocalInput(ms: number, timeZone?: string): string {
  if (timeZone) return new Date(wallClock(ms, timeZone)).toISOString().slice(0, 16);
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * "2026-11-20T08:15" (local time) → epoch ms; undefined for empty/invalid input. Like `Date`, it
 * takes the first of two in autumn, and the time an hour later for one the spring skips.
 * While a year is typed the field says "0202": not a time yet.
 */
export function fromLocalInput(value: string, timeZone?: string): number | undefined {
  const m = /^([1-9]\d{3})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return undefined;
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  if (timeZone && Number.isFinite(wall)) {
    // the offsets of the day before and the day after: they differ when the clocks change between
    const [before, after] = [-1, 1].map((day) => {
      const near = wall + day * 86_400_000;
      return wall - (wallClock(near, timeZone) - near);
    }) as [number, number];
    return wallClock(before, timeZone) !== wall && wallClock(after, timeZone) === wall
      ? after
      : before;
  }
  const ms = new Date(y, mo - 1, d, h, mi).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

/** Whole minutes between two instants, for "transfer 6 min". */
export function minutesBetween(a: number, b: number): number {
  return Math.max(0, Math.round((b - a) / 60_000));
}

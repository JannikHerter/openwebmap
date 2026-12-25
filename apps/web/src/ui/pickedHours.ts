/**
 * Opening hours picked in a report or for a missing place (ui/HoursPicker.tsx), and the
 * `opening_hours` value for the note (ADR 0006): a volunteer pastes it into OpenStreetMap as it
 * is, so it must say what was picked and nothing else. Android ports this file
 * (core/text/PickedHours.kt), with the same cases (packages/shared/src/fixtures/picked-hours.tsv).
 */

/** Minutes after midnight. A night ends after 24:00: until two is 26 * 60. */
export type Span = [from: number, to: number];
/** Monday to Sunday, then public holidays. No spans: closed. Undefined: nobody said. */
export type Week = Array<Span[] | undefined>;

const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su", "PH"];
export const HOLIDAYS = 7;
export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
const DAY_MIN = 24 * 60;

const clock = (minutes: number) =>
  [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, "0")).join(":");

const timesOf = (spans: Span[]) =>
  spans.map(([a, b]) => `${clock(a)}-${clock(b > DAY_MIN ? b - DAY_MIN : b)}`).join(",") || "off";

/** "Mo-We,Fr". */
function daysText(days: number[]): string {
  const runs: number[][] = [];
  for (const d of days) {
    const run = runs.at(-1);
    if (run && d < HOLIDAYS && run.at(-1) === d - 1) run.push(d);
    else runs.push([d]);
  }
  return runs
    .map((run) => [...new Set([run[0], run.at(-1)])].map((d) => DAYS[d ?? 0]).join("-"))
    .join(",");
}

/** The value in its usual form, days with the same hours together; "" when nobody said a day. */
export function writeHours(week: Week): string {
  const holidays = week[HOLIDAYS] && timesOf(week[HOLIDAYS]);
  const groups = new Map<string, number[]>();
  for (const d of WEEKDAYS) {
    const spans = week[d];
    if (spans) groups.set(timesOf(spans), [...(groups.get(timesOf(spans)) ?? []), d]);
  }
  const always = "00:00-24:00";
  if (groups.get(always)?.length === 7 && (holidays ?? always) === always) return "24/7";

  // Does somebody's night run into this day?
  const nightInto = (d: number) => (week[(d + 6) % 7] ?? []).some(([, to]) => to > DAY_MIN);
  const closed = groups.get("off");
  groups.delete("off");
  const rules = [...groups].map(([times, days]) => ({ times, days, joint: "; " }));
  if (closed) {
    // A rule replaces its whole calendar day, also what the rules before it left of the evening
    // before. So a closed day after a night comes first, and hours after one are added (",").
    const off = { times: "off", days: closed, joint: "; " };
    if (closed.some(nightInto)) rules.unshift(off);
    else rules.push(off);
  }
  const written = new Set<number>();
  for (const rule of rules) {
    if (rule.days.some((d) => nightInto(d) && written.has((d + 6) % 7))) rule.joint = ", ";
    for (const d of rule.days) written.add(d);
  }
  if (holidays) {
    // last, or the weekday's rule would replace it
    const last = rules.at(-1);
    if (last?.times === holidays && last.joint === "; ") last.days = [...last.days, HOLIDAYS];
    else rules.push({ times: holidays, days: [HOLIDAYS], joint: "; " });
  }
  return rules
    .map((rule, i) => `${i ? rule.joint : ""}${daysText(rule.days)} ${rule.times}`)
    .join("");
}

/** Whether hours of a day run into each other, or a night into the next day's. */
function overlaps(week: Week): boolean {
  return week.some((spans, d) =>
    spans?.some(([, to], i) => {
      const next = spans[i + 1];
      if (next) return to > next[0];
      const morning = d < HOLIDAYS ? week[(d + 1) % 7]?.[0] : undefined;
      return !!morning && to - DAY_MIN > morning[0];
    }),
  );
}

const inOrder = (spans: Span[]) => [...spans].sort((a, b) => a[0] - b[0]);

const DAY = `(?:${DAYS.join("|")})`;
const TIMES = String.raw`\d{1,2}:\d\d\s*-\s*\d{1,2}:\d\d`;
const RULE = new RegExp(
  String.raw`^(?:(${DAY}(?:\s*[-,]\s*${DAY})*)\s+)?(24/7|off|closed|${TIMES}(?:\s*,\s*${TIMES})*)\s*(;|,|$)\s*`,
);

function readDays(text: string): number[] | undefined {
  const days: number[] = [];
  for (const part of text.split(",")) {
    const [from = -1, to = from, more] = part.split("-").map((day) => DAYS.indexOf(day.trim()));
    if (more !== undefined || (from !== to && (from === HOLIDAYS || to === HOLIDAYS))) return;
    // "Fr-Mo" goes on over the weekend
    for (let d = from; ; d = (d + 1) % 7) {
      days.push(d);
      if (d === to) break;
    }
  }
  return days;
}

function readTimes(text: string): Span[] | undefined {
  if (text === "24/7") return [[0, DAY_MIN]];
  if (text === "off" || text === "closed") return [];
  const spans: Span[] = [];
  for (const part of text.split(",")) {
    const [h1 = 0, m1 = 0, h2 = 0, m2 = 0] = (part.match(/\d+/g) ?? []).map(Number);
    const from = h1 * 60 + m1;
    const to = h2 * 60 + m2;
    const end = to < from ? to + DAY_MIN : to;
    if (from >= DAY_MIN || m1 > 59 || m2 > 59 || end === from || end - from > DAY_MIN) return;
    spans.push([from, end]);
  }
  return spans;
}

/**
 * The week of a value the picker can show completely. Undefined for everything else (seasons,
 * sunset, comments, school holidays, rules that mean something else than they seem to). A night
 * belongs to the day it begins on, also where a later rule would cut it at midnight (ADR 0006).
 */
export function readHours(value: string): Week | undefined {
  const week: Week = Array(8).fill(undefined);
  let rest = value.trim();
  let added = false;
  do {
    const [rule, days, times = "", joint] = RULE.exec(rest) ?? [];
    if (rule === undefined || (days && times === "24/7")) return undefined;
    const on = days ? readDays(days) : WEEKDAYS;
    const spans = readTimes(times);
    if (!on || !spans) return undefined;
    const holiday = on.includes(HOLIDAYS);
    // a weekday's rule after the holidays' counts on a holiday too, and hours after a comma are
    // added to the weekday's
    if (week[HOLIDAYS] && !holiday) return undefined;
    if (added && (!days || (holiday && spans.length))) return undefined;
    for (const d of on)
      week[d] = inOrder(added && spans.length ? [...(week[d] ?? []), ...spans] : spans);
    added = joint === ",";
    rest = rest.slice(rule.length);
  } while (rest || added);
  return overlaps(week) ? undefined : week;
}

/** Days with the same hours, as the picker shows and changes them. A day is in one block at most. */
export interface Block {
  id: number;
  days: number[];
  kind: "open" | "closed" | "always";
  /** Times of day as picked: "until 02:00" is 120. */
  spans: Array<[from: number | undefined, to: number | undefined]>;
}

/** One more, empty block at the end. */
export const withBlock = (blocks: Block[]): Block[] => [
  ...blocks,
  {
    id: Math.max(0, ...blocks.map((b) => b.id)) + 1,
    days: [],
    kind: "open",
    spans: [[undefined, undefined]],
  },
];

/** The blocks to start with: the hours the map has, if they can be shown, else an empty one. */
export function blocksOf(value: string | undefined): Block[] {
  const week = value ? readHours(value) : undefined;
  if (!week) return withBlock([]);
  const blocks = new Map<string, Block>();
  week.forEach((spans, d) => {
    if (!spans) return;
    const times = timesOf(spans);
    const block = blocks.get(times);
    if (block) block.days.push(d);
    else
      blocks.set(times, {
        id: blocks.size + 1,
        days: [d],
        kind: times === "off" ? "closed" : times === "00:00-24:00" ? "always" : "open",
        spans: spans.length
          ? spans.map(([from, to]) => [from, to % DAY_MIN])
          : [[undefined, undefined]],
      });
  });
  return [...blocks.values()];
}

/** These days for this block. They leave the others, and a block without its last day goes. */
export const withDays = (blocks: Block[], id: number, days: number[]): Block[] =>
  blocks.flatMap((block) => {
    if (block.id === id) return [{ ...block, days }];
    const left = block.days.filter((d) => !days.includes(d));
    return left.length || !block.days.length ? [{ ...block, days: left }] : [];
  });

/** A break in the last hours: "08:00-18:00" becomes "08:00-?, ?-18:00". */
export function withBreak(spans: Block["spans"]): Block["spans"] {
  const [from, to] = spans.at(-1) ?? [];
  return [...spans.slice(0, -1), [from, undefined], [undefined, to]];
}

/** The hours before and after a break as one again; `i`: those after it. */
export const withoutBreak = (spans: Block["spans"], i: number): Block["spans"] =>
  spans.flatMap((span, k) => (k === i ? [] : k === i - 1 ? [[span[0], spans[i]?.[1]]] : [span]));

export interface PickedHours {
  /** The new `opening_hours`; "" when nothing was picked or it's what the map has. */
  value: string;
  /** Weekdays nobody said anything about: a note names them, they aren't closed. */
  unknown: number[];
  /** Why the blocks aren't a week yet. */
  problem?: "incomplete" | "overlap";
}

export function pickedHours(blocks: Block[], before?: string): PickedHours {
  const none = { value: "", unknown: [] };
  const week: Week = Array(8).fill(undefined);
  for (const { days, kind, spans } of blocks) {
    const times = kind === "open" ? spans : [];
    const empty = kind === "open" && times.every(([a, b]) => a === undefined && b === undefined);
    if (empty && !days.length) continue;
    const hours: Span[] = kind === "always" ? [[0, DAY_MIN]] : [];
    for (const [from, to] of times) {
      if (from === undefined || to === undefined) return { ...none, problem: "incomplete" };
      // from midnight to midnight is all day, from eight to eight a mistake
      if (from === to && from) return { ...none, problem: "overlap" };
      hours.push([from, to <= from ? to + DAY_MIN : to]);
    }
    if (!days.length) return { ...none, problem: "incomplete" };
    // (not sorted: after 20:00-00:30, "01:00-04:00" is meant for the next day, not this morning)
    for (const d of days) week[d] = hours;
  }
  if (overlaps(week)) return { ...none, problem: "overlap" };
  const value = writeHours(week);
  const known = before ? readHours(before) : undefined;
  if (!value || (known && writeHours(known) === value)) return none;
  return { value, unknown: WEEKDAYS.filter((d) => !week[d]) };
}

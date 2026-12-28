import { type AskTime, WEEKDAYS } from "@openwebmap/shared/ask";
import OpeningHours from "opening_hours";

/**
 * Is it open then? OSM's opening hours for a question's time. All dates are local ones, so the
 * process runs in the region's time zone (`TZ`, main.ts); the clock comes from the caller.
 */

/** A span to be open in: all of it, or at some moment of it. */
export interface Span {
  from: Date;
  to: Date;
  all: boolean;
}

/** A day's evening ends in the small hours: "open until 2" on Friday is Friday. */
const DAY_ENDS_H = 5;

const at = (day: Date, clock: string) => {
  const [h = 0, m = 0] = clock.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
};
const plusDays = (day: Date, n: number) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + n);
const earlier = (a: Date, b: Date) => (a.getTime() < b.getTime() ? a : b);
const later = (a: Date, b: Date) => (a.getTime() < b.getTime() ? b : a);
const plusMinutes = (d: Date, n: number) => new Date(d.getTime() + n * 60_000);

/** Nobody is done with the stop before in less than that, if nobody says when it ends. */
const STAY_MIN = 60;
/** The stop before this one: when it begins, or when it ends. */
export type After = { begins: string } | { ends: string };

/**
 * The spans a question's time can mean; open in one of them is enough. `after`: the stop before
 * ("the cinema at eight, then a bar"), for a stop that names no hour of its own.
 */
export function spansOf(time: AskTime, now: Date, after?: After, back?: string): Span[] {
  // before five in the morning "today" is still the evening that began yesterday
  const today = plusDays(now, now.getHours() < DAY_ENDS_H ? -1 : 0);
  const days: Date[] = [];
  if (time.day === "today") days.push(today);
  else if (time.day === "tomorrow") days.push(plusDays(today, 1));
  else {
    const wanted = time.day === "weekend" ? ["sa", "su"] : [time.day];
    for (let i = 0; i < 7; i++) {
      const day = plusDays(today, i);
      if (wanted.includes(WEEKDAYS[(day.getDay() + 6) % 7] as string)) days.push(day);
    }
  }
  return days.map((day) => {
    const clock = (c: string) => {
      const t = at(day, c);
      return t.getHours() < DAY_ENDS_H ? at(plusDays(day, 1), c) : t;
    };
    if (time.at === "now") {
      const to = time.until ? clock(time.until) : now;
      // (at ten in the evening "until five" is tomorrow morning)
      return {
        from: now,
        to: to < now ? at(plusDays(to, 1), time.until as string) : to,
        all: true,
      };
    }
    if (time.at) {
      const from = clock(time.at);
      const to = time.until ? clock(time.until) : from;
      // "from 22:00 to 6:00"
      return { from, to: to < from ? at(plusDays(to, 1), time.until as string) : to, all: true };
    }
    if (time.until) {
      const past = clock(time.until);
      const nextMorning = time.day === "today" && past < now && past.getHours() < 12;
      const to = nextMorning ? at(plusDays(past, 1), time.until) : past;
      return { from: plusMinutes(to, -30), to, all: true };
    }
    const from = at(day, `0${DAY_ENDS_H}:00`);
    const free = () => {
      if (!after) return from;
      if ("ends" in after) return clock(after.ends);
      return plusMinutes(after.begins === "now" ? now : clock(after.begins), STAY_MIN);
    };
    return {
      from: later(free(), now),
      to: back ? clock(back) : at(plusDays(day, 1), `0${DAY_ENDS_H}:00`),
      all: false,
    };
  });
}

/** The holidays to reckon with: a country, and a state where it has its own ("DE-BW"). */
export interface Holidays {
  country: string;
  state?: string;
}

/**
 * `Mo 07:00-07:30 "blood tests", 07:30-10:00`: for the library, what follows a comment is a rule
 * of its own, for every day. A mapper means the same days.
 */
const sameDays = (value: string) =>
  value
    .split(";")
    .map((rule) => {
      const days = /^\s*((?:[A-Z][a-z]\b|PH|SH|[\s,-])+)(?=\d\d:)/.exec(rule)?.[1]?.trim();
      return days ? rule.replace(/("[^"]*"\s*,\s*)(?=\d\d:)/g, `$1${days} `) : rule;
    })
    .join(";");

/** A day on which a menu "Monday to Friday, except on holidays" is served. */
export const isWorkday = (day: Date, { lon, lat }: { lon: number; lat: number }, h: Holidays) =>
  parse("Mo-Fr 00:00-24:00; PH off", lon, lat, h)?.getState(at(day, "12:00")) ?? false;

const KEPT = 5000;
const parsed = new Map<string, OpeningHours | undefined>();
/** ("sunrise-sunset" is another time in Hamburg than in Munich: by degrees, four minutes each) */
const keyOf = (value: string, lon: number, lat: number, h: Holidays) => {
  const sun = /sun(rise|set)|dawn|dusk/i.test(value);
  return `${h.country} ${h.state ?? ""} ${sun ? `${lon.toFixed(1)} ${lat.toFixed(1)}` : ""} ${value}`;
};

function parse(value: string, lon: number, lat: number, h: Holidays): OpeningHours | undefined {
  const key = keyOf(value, lon, lat, h);
  if (parsed.has(key)) return parsed.get(key);
  let hours: OpeningHours | undefined;
  try {
    hours = new OpeningHours(sameDays(value), {
      lat: String(lat),
      lon: String(lon),
      address: {
        country_code: h.country,
        ...(h.state ? { "ISO3166-2-lvl4": h.state } : {}),
      },
    } as unknown as ConstructorParameters<typeof OpeningHours>[1]);
  } catch {
    // a mapper's slip: nobody knows then
  }
  if (parsed.size >= KEPT) parsed.delete(parsed.keys().next().value as string);
  parsed.set(key, hours);
  return hours;
}

/** Where some states have holidays the others don't, by their codes (ISO 3166-2). */
const STATES: Record<string, string> = {
  de: "BW BY BE BB HB HH HE MV NI NW RP SL SN ST SH TH",
  ch: "AG AI AR BE BL BS FR GE GL GR JU LU NE NW OW SG SH SO SZ TG TI UR VD VS ZG ZH",
};
const regional = new Map<string, string | undefined>();
/** A state that has a holiday on that day when the whole country doesn't: "DE-BY" on 15 August. */
function holidayState(day: Date, { country }: Holidays): string | undefined {
  const states = STATES[country];
  if (!states) return undefined;
  const noon = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12);
  const key = `${country} ${noon.toDateString()}`;
  if (regional.has(key)) return regional.get(key);
  const isHoliday = (h: Holidays) => parse("PH", 10, 48, h)?.getState(noon) ?? false;
  const found = isHoliday({ country })
    ? undefined
    : states
        .split(" ")
        .map((s) => `${country.toUpperCase()}-${s}`)
        .find((state) => isHoliday({ country, state }));
  if (regional.size >= KEPT) regional.clear();
  regional.set(key, found);
  return found;
}

const hhmm = (d: Date) =>
  `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

export interface OpenThen {
  verdict: "yes" | "no" | "unknown";
  /** That day's hours: "11:00–14:00, 17:00–22:00". */
  hours?: string;
  /** The yes rests on hours that don't say when it closes. */
  openEnd?: true;
}

const DAY_MS = 86_400_000;
const WEEKS = 3;

/** Nobody gets in for the next weeks: an outdoor pool in winter, a shop that was given up. */
export function closedForNow(
  value: string,
  now: Date,
  place: { lon: number; lat: number },
  holidays: Holidays,
): boolean {
  // (hours that name no month or date are the same every week)
  if (
    !/off|closed|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|easter|summer|winter|week/i.test(
      value,
    )
  )
    return false;
  try {
    const hours = parse(value, place.lon, place.lat, holidays);
    return hours?.getOpenIntervals(now, plusDays(now, 7 * WEEKS)).length === 0;
  } catch {
    parsed.set(keyOf(value, place.lon, place.lat, holidays), undefined);
    return false;
  }
}

/** Later than that nobody begins with breakfast or brunch. */
const MORNING_ENDS = "15:00";
/** "17:00+" says when it opens, not when it closes: two hours are safe to assume. */
const OPEN_END_MIN = 120;
/** The library's own remark. Other vague hours ("by appointment") may be none at all. */
const OPEN_END = /^Specified as open end/;
/** `Su open "Notdienst"`: the one pharmacy on duty is, not each of them, and not for everybody. */
const ONLY_BY =
  /notdienst|notfall|emergenc|on duty|de garde|urgence|spoed|wachtdienst|termin|vereinbarung|absprache|anmeldung|appointment|request|reservation|rendez|\brdv\b|afspraak/i;

/** `morning`: for breakfast "on Saturday" it isn't enough to open in the evening ("open"), and a
 * day whose morning is over doesn't count if there is another one (both). */
export function openThen(
  value: string,
  time: AskTime,
  now: Date,
  place: { lon: number; lat: number },
  holidays: Holidays,
  after?: After,
  morning?: "open" | "day",
  back?: string,
): OpenThen {
  const said = openIn(value, time, now, place, holidays, after, morning, back);
  // 1 November is a holiday in half of Germany: where that changes the answer and nobody told us
  // the state, nobody knows
  if (holidays.state || !/PH/.test(value)) return said;
  for (const span of spansOf(time, now, after, back)) {
    const state = holidayState(span.from, holidays);
    if (
      state &&
      openIn(value, time, now, place, { ...holidays, state }, after, morning, back).verdict !==
        said.verdict
    )
      return { verdict: "unknown" };
  }
  return said;
}

type Interval = [from: Date, to: Date, vague: boolean, remark: string | undefined];
/** "18:00-02:00", "18:00-26:00", "20:00+" */
const PAST_MIDNIGHT = (value: string) =>
  [...value.matchAll(/(\d\d):(\d\d)\s*(?:-\s*(\d\d):(\d\d)|\+)/g)].some(
    ([, h, m, toH, toM]) => !toH || `${toH}${toM}` <= `${h}${m}` || `${toH}${toM}` > "2400",
  );

/**
 * "Fr 18:00-02:00; Sa 18:00-02:00": the night belongs to the day it begins on. For the library a
 * day with a rule of its own begins at midnight, so that Friday's guests would have to go at
 * twelve, and after "Mo-Su 18:00-02:00; Tu off" the bar opens on Wednesday at midnight.
 */
function nightsOf(
  oh: OpeningHours,
  value: string,
  from: Date,
  to: Date,
  read: (rule: string) => OpeningHours | undefined,
): Interval[] {
  const found = oh.getOpenIntervals(from, to) as Interval[];
  if (!/[;,|]/.test(value) || !PAST_MIDNIGHT(value)) return found;
  let out = found;
  for (let night = plusDays(from, 1); night < to; night = plusDays(night, 1)) {
    const [before, behind] = [plusMinutes(night, -1), plusMinutes(night, 1)];
    /** The hours over this midnight as the rule alone has them that holds at `at`. */
    const alone = (at: Date): Interval | undefined => {
      const rule = oh.getMatchingRule(at);
      if (rule === undefined) return undefined;
      const text = oh.prettifyValue({ rule_index: rule } as Parameters<
        OpeningHours["prettifyValue"]
      >[0]);
      const hours = read(text)?.getOpenIntervals(plusMinutes(night, -12 * 60), at12(night));
      return (hours as Interval[] | undefined)?.find(([a, b]) => a <= before && b >= behind);
    };
    const evening = out.find(([a, b]) => a <= before && b >= night);
    const morning = out.find(([a, b]) => a <= night && b >= behind);
    if (!evening && !morning) continue;
    const same = oh.getMatchingRule(before) === oh.getMatchingRule(behind);
    if (evening && morning && same) continue;
    // the evening goes on, and a night isn't opened by an evening there wasn't
    const until = (evening && alone(before)?.[1]) ?? night;
    const stray = morning && alone(behind)?.[1];
    out = out.flatMap((i): Interval[] => {
      const parts: Interval[] = [];
      if (i[0] < night) parts.push([i[0], earlier(i[1], night), i[2], i[3]]);
      const from = later(i[0], i === morning && stray ? later(stray, until) : until);
      if (i === evening && until > night) parts.push([night, until, i[2], i[3]]);
      if (i[1] > from) parts.push([from, i[1], i[2], i[3]]);
      return parts;
    });
    // (what goes on without a break is one)
    out = out.reduce<Interval[]>((all, i) => {
      const last = all.at(-1);
      if (last && last[2] === i[2] && last[3] === i[3] && +last[1] === +i[0])
        all[all.length - 1] = [last[0], i[1], i[2], i[3]];
      else all.push(i);
      return all;
    }, []);
  }
  return out;
}
const at12 = (day: Date) => at(day, "12:00");

function openIn(
  value: string,
  time: AskTime,
  now: Date,
  place: { lon: number; lat: number },
  holidays: Holidays,
  after?: After,
  morning?: "open" | "day",
  back?: string,
): OpenThen {
  const oh = parse(value, place.lon, place.lat, holidays);
  if (!oh) return { verdict: "unknown" };
  let best: OpenThen = { verdict: "no" };
  const spans = spansOf(time, now, after, back);
  const noonOf = (day: Date) => at(day, MORNING_ENDS);
  // (at four on Saturday "brunch at the weekend" is on Sunday)
  const toCome = morning ? spans.filter((s) => s.from < noonOf(s.from)) : [];
  for (const span of toCome.length ? toCome : spans) {
    // the day the span is in, for its hours and for what runs past midnight
    const day = plusDays(span.from, span.from.getHours() < DAY_ENDS_H ? -1 : 0);
    let intervals: Array<{ from: Date; to: Date; vague: boolean; openEnd: boolean }>;
    try {
      intervals = nightsOf(oh, value, day, at12(plusDays(day, 1)), (rule) =>
        parse(rule, place.lon, place.lat, holidays),
      ).map(([from, to, vague, remark]) => ({
        from,
        to,
        vague: !!vague || ONLY_BY.test(remark ?? ""),
        openEnd: !!vague && OPEN_END.test(remark ?? ""),
      }));
    } catch {
      // (school holidays of a country the library has none for: it logs an error each time)
      parsed.set(keyOf(value, place.lon, place.lat, holidays), undefined);
      return { verdict: "unknown" };
    }
    const next = plusDays(day, 1);
    const lasts = (i: (typeof intervals)[number]) => i.to.getTime() - i.from.getTime();
    const hours =
      intervals
        // ("by appointment" alone names no hours)
        .filter((i) => !i.vague || i.openEnd || lasts(i) < DAY_MS)
        // (until one in the morning, or "24:00+": that was the evening before)
        .filter(
          (i) =>
            i.from < next &&
            i.from >= day &&
            (i.from > day || (!i.openEnd && i.to > at(day, "05:00"))),
        )
        .map((i) => {
          if (i.openEnd) return `${hhmm(i.from)}+`;
          // "08:30-24:00+" are two for the library
          const goesOn = intervals.some((j) => j.openEnd && +j.from === +i.to) ? "+" : "";
          // (we look until noon of the next day: open round the clock goes on after that)
          return `${hhmm(i.from)}–${lasts(i) > DAY_MS ? "24:00" : hhmm(i.to)}${goesOn}`;
        })
        .join(", ") || undefined;
    const reaches = (i: (typeof intervals)[number], end: Date) =>
      !i.vague || (i.openEnd && end <= plusMinutes(i.from, OPEN_END_MIN));
    let verdict: OpenThen["verdict"] = "no";
    let known = false;
    for (const i of intervals) {
      const hit = span.all
        ? i.from <= span.from && (span.to > span.from ? i.to >= span.to : i.to > span.from)
        : i.from < span.to && i.to > span.from;
      if (!hit) continue;
      const sure = span.all ? reaches(i, span.to) : reaches(i, later(i.from, span.from));
      if (sure) {
        verdict = "yes";
        known ||= !i.openEnd || (span.all ? span.to : later(i.from, span.from)) <= i.from;
      } else if (verdict === "no") verdict = "unknown";
    }
    const isEarly = (i: (typeof intervals)[number]) =>
      i.from < noonOf(day) && i.to > at(day, `0${DAY_ENDS_H}:00`);
    if (morning === "open" && !span.all && verdict === "yes" && !intervals.some(isEarly))
      verdict = "no";
    const openEnd = verdict === "yes" && !known;
    const found = {
      verdict,
      ...(hours ? { hours } : {}),
      ...(openEnd ? { openEnd: true as const } : {}),
    };
    if (verdict === "yes") return found;
    if (verdict === "unknown" || !best.hours) best = found;
  }
  return best;
}

import type OpeningHours from "opening_hours";

/**
 * Nights belong to the day they begin on. After "Fr 18:00-01:00; Sa 18:00-02:00" the
 * `opening_hours` library closes on Friday at midnight: by OpenStreetMap's specification a later
 * rule replaces its whole calendar day, also what is left of the evening before. The
 * specification itself says of such an example that this "was probably not intended", but it is
 * how most bars are tagged. So here a rule replaces the hours that begin on its days, and "Tu off"
 * is about Tuesday's night, not Monday's. Android: core/text/SimpleHours.kt.
 */

/** As the library's getOpenIntervals: from, to, unknown (else open), comment. */
export type Interval = [from: Date, to: Date, unknown: boolean, comment: string | undefined];

const TIME = String.raw`(?:\d\d:\d\d|sunrise|sunset|dawn|dusk|\((?:sunrise|sunset|dawn|dusk)[^)]*\))`;
const UNQUOTED = '(?=(?:[^"]*"[^"]*")*[^"]*$)';
const SPAN = new RegExp(`(${TIME})(?:-(${TIME})(\\+?)|\\+)${UNQUOTED}`, "g");
const FIRST_TIME = new RegExp(TIME + UNQUOTED);

/** Minutes after midnight, to tell on which side of it a span ends. The sun's are rough. */
const minutes = (time: string, sunset: number) => {
  if (/sunset|dusk/.test(time)) return sunset;
  if (/sunrise|dawn/.test(time)) return sunset - 12 * 60;
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
};

/** The hours (as the library writes them) with every span cut off at midnight. */
export const withoutNights = (hours: string) =>
  hours.replace(SPAN, (span, from: string, to?: string, openEnd?: string) => {
    const end = to && !openEnd ? minutes(to, 24 * 60) : Number.POSITIVE_INFINITY;
    return end > 24 * 60 || end <= minutes(from, 12 * 60) ? `${from}-24:00` : span;
  });

const plusDays = (day: Date, n: number) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + n);
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

const earlier = (a: Date, b: Date) => new Date(Math.min(+a, +b));
const later = (a: Date, b: Date) => new Date(Math.max(+a, +b));

/** `top` where it says something, `below` elsewhere. Both in order; so is the result. */
function over(top: Interval[], below: Interval[]): Interval[] {
  const rest = top.reduce<Interval[]>(
    (parts, [a, b]) =>
      parts.flatMap(([from, to, ...state]): Interval[] => [
        ...(from < a ? [[from, earlier(to, a), ...state] as Interval] : []),
        ...(to > b ? [[later(from, b), to, ...state] as Interval] : []),
      ]),
    below,
  );
  return [...top, ...rest].sort((x, y) => +x[0] - +y[0]);
}

/**
 * The open (and unknown) times of `days` days from the local midnight `from` on, or undefined if
 * the library's own answers hold: no night that a rule for the next day could cut off.
 * `read` parses another value for the same place.
 */
export function openNights(
  oh: OpeningHours,
  read: (value: string) => OpeningHours,
  from: Date,
  days: number,
): Interval[] | undefined {
  const value = oh.prettifyValue();
  // rules after a comma add to the others, unless they close
  if (!/;|\|\||\b(?:off|closed)\b/.test(value)) return undefined;
  const cut = withoutNights(value);
  if (cut === value) return undefined;
  // A fallback with a night of its own ("07:00-24:00 || 07:00-01:00", a restaurant and its
  // drive-in) isn't the rule that holds at midnight: the library knows both.
  const fallback = value.split("||").slice(1).join("||");
  if (withoutNights(fallback) !== fallback) return undefined;
  const to = plusDays(from, days);
  const ruleAt = (at: number) => {
    const index = oh.getMatchingRule(new Date(at));
    return index === undefined ? "" : oh.prettifyValue({ rule_index: index });
  };

  const nights: Interval[] = [];
  for (let d = 0; d < days; d++) {
    const midnight = plusDays(from, d);
    const evening = ruleAt(+midnight - 60_000);
    const start = evening.search(FIRST_TIME);
    if (start < 0 || withoutNights(evening) === evening) continue;
    // "Tu 00:00-02:00 off" does mean Monday's night
    const morning = ruleAt(+midnight + 60_000);
    if (/\b(?:off|closed)\b/.test(morning) && FIRST_TIME.test(morning)) continue;
    // the evening's (last) rule for that one day: what it has after midnight is the night
    const day = plusDays(midnight, -1);
    const date = `${day.getFullYear()} ${MONTHS[day.getMonth()]} ${String(day.getDate()).padStart(2, "0")}`;
    nights.push(
      ...read(`${date} ${evening.slice(start)}`).getOpenIntervals(midnight, plusDays(midnight, 1)),
    );
  }
  // what begins on each day itself, in the library's words
  const begun = read(cut).getOpenIntervals(from, to);
  const own = oh
    .getOpenIntervals(from, to)
    .flatMap(([a, b, ...state]) =>
      begun
        .filter(([c, d]) => c < b && d > a)
        .map(([c, d]): Interval => [later(c, a), earlier(d, b), ...state]),
    );
  const open = nights.filter((i) => !i[2]);
  const unknown = nights.filter((i) => i[2]);
  return over(open, over(own, unknown)).reduce<Interval[]>((all, i) => {
    const last = all.at(-1);
    if (last && +last[1] === +i[0] && last[2] === i[2] && last[3] === i[3])
      all[all.length - 1] = [last[0], i[1], i[2], i[3]];
    else all.push(i);
    return all;
  }, []);
}

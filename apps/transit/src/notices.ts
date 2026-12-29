/**
 * Service alerts of rides and stops, as the apps show them. MOTIS passes on what the publishers
 * send: alerts for next May, each twice, as HTML, and the same holiday notice on every row. Here
 * and not in the apps, so that the web and Android apps can't differ.
 */

type Period = { start?: string; end?: string };

/** A service alert as MOTIS gives it: texts from the operators' feeds. */
export interface Alert {
  headerText?: string;
  descriptionText?: string;
  impactPeriod?: Period[];
  communicationPeriod?: Period[];
}

/** What the apps get instead (`notices`): plain text, only while it applies, each once. */
export interface Notice {
  title: string;
  /** What there is to say beyond the title. Lines are separated by "\n". */
  text?: string;
  /** The period it applies in; no `until`: until further notice. */
  from?: string;
  until?: string;
  /** Not about this ride but about many lines: shown once, apart from the rides. */
  general?: true;
}

interface Stop {
  alerts?: unknown[];
  notices?: Notice[];
  arrival?: string;
  departure?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
}

interface Ride {
  mode: string;
  displayName?: string;
  tripShortName?: string;
  agencyName?: unknown;
  alerts?: unknown[];
  notices?: Notice[];
}

interface Row extends Ride {
  place: Stop;
}

interface Leg extends Ride {
  tripId?: unknown;
  from: Stop & { name?: string };
  to: Stop & { name?: string };
  startTime: string;
  endTime: string;
  scheduledStartTime: string;
  scheduledEndTime: string;
  intermediateStops?: Stop[];
}

// ---- Text --------------------------------------------------------------------------------

/** Longer texts are cut. */
const MAX_LENGTH = 1500;
/** What released apps get as a headline: they show it whole, on the leg. */
const MAX_HEADLINE = 300;
/** Of the publisher's HTML no more is read: the patterns take long on very long texts. */
const MAX_HTML = 4000;

const LINK = /<a\b([^>]*)>[^<]*(?:<(?!\/a>)[^<]*)*<\/a>/gi;
const URL_TEXT = /(?:https?:\/\/|\bwww\.)[^\s<]*[^\s<.,;:!?)]/gi;
const ITEM = /<li\b[^>]*>/gi;
const BREAK = /<br\b[^>]*>|<\/(?:p|div|li|ul|ol|h\d)>/gi;
/** Only what is a tag for sure: "<Sperrung>" isn't. */
const TAG = /<\/?(?:p|br|span|div|b|strong|i|em|u|a|ul|ol|li|h\d|font)\b[^>]*>/gi;
const ENTITY: Record<string, string> = {
  "&nbsp;": " ",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&amp;": "&",
};

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const space = text.lastIndexOf(" ", max - 1);
  return `${text.slice(0, space > 0 ? space : max).replace(/[\s.,;:]+$/, "")} …`;
}

/** An operator's HTML as lines of text, without its links and the words that only lead to one. */
function plainText(html = ""): string {
  const text = html
    .slice(0, MAX_HTML)
    .replace(html.length > MAX_HTML ? /<[^>]*$/ : "", "") // a tag cut in two
    // (some feeds wrap their lines at 80 characters: only an empty line is a new paragraph)
    .replace(/\r?\n(?!\s*\n)/g, " ")
    .replace(LINK, (link, attributes: string) => (/\bhref\b/i.test(attributes) ? " " : link))
    .replace(URL_TEXT, " ")
    .replace(ITEM, "\n• ")
    .replace(BREAK, "\n")
    .replace(TAG, " ")
    .replace(/&(?:nbsp|lt|gt|quot|apos|amp|#39);/g, (e) => ENTITY[e] ?? e)
    .split("\n")
    .map((line) =>
      line
        .replace(/\s+/g, " ")
        .replace(/ (?=[.,)])/g, "")
        .trim(),
    )
    .filter((line) => line && line !== "•")
    .join("\n");
  // "… To find out more, click on:"
  return cut(text.replace(/[^.!?\n]*:$/, "").trim() || text, MAX_LENGTH);
}

function textsOf(alert: Alert): Pick<Notice, "title" | "text"> | undefined {
  const head = plainText(alert.headerText);
  const body = plainText(alert.descriptionText);
  if (!head || !body) return head || body ? { title: head || body } : undefined;
  // many headlines are the description again, whole or cut off ("Tram 26 stopt hier niet. Oorz…")
  if (body.startsWith(head.replace(/\s*(?:…|\.{3})$/, ""))) return { title: body };
  if (head.startsWith(body)) return { title: head };
  // SNCF's "Plus d'information :" says nothing without "Un vol de câble empêche …"
  return head.endsWith(":") ? { title: `${head} ${body}` } : { title: head, text: body };
}

/** Two notices that differ in spaces, capitals or punctuation are one. */
const wording = ({ title, text = "" }: Pick<Notice, "title" | "text">) =>
  (title + text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// ---- Time --------------------------------------------------------------------------------

/** An end of a period; feeds leave it out or write 0 (1970) for "open". */
function moment(iso?: string): number | undefined {
  const at = Date.parse(iso ?? "");
  return at > 0 ? at : undefined;
}

/** From the first to the last of these times: planned and expected, a delayed train has both. */
type Span = [first: number, last: number];
function span(...times: Array<string | undefined>): Span {
  const known = times.map(moment).filter((at) => at !== undefined);
  return [Math.min(...known), Math.max(...known)];
}

/** The notice if it applies at some time of the span. */
function noticeOf(alert: Alert, [first, last]: Span): Notice | undefined {
  const periods = alert.impactPeriod?.length ? alert.impactPeriod : alert.communicationPeriod;
  if (!periods?.length) return textsOf(alert);
  for (const { start, end } of periods) {
    const from = moment(start);
    const until = moment(end);
    if ((from ?? -Infinity) > last || (until ?? Infinity) < first) continue;
    const texts = textsOf(alert);
    return (
      texts && {
        ...texts,
        ...(from !== undefined && { from: new Date(from).toISOString() }),
        ...(until !== undefined && { until: new Date(until).toISOString() }),
      }
    );
  }
}

/** A power cut of two hours says more about a ride than a holiday timetable of three weeks. */
const lasts = ({ from, until }: Notice) =>
  from && until ? Date.parse(until) - Date.parse(from) : Number.POSITIVE_INFINITY;

type Notices = Map<string, Notice>;

/** The alerts that apply then, by their wording. */
function applying(alerts: unknown[] | undefined, when: Span): Notices {
  const found: Notices = new Map();
  for (const alert of (alerts ?? []) as Alert[]) {
    const notice = noticeOf(alert, when);
    if (!notice) continue;
    const key = wording(notice);
    const known = found.get(key);
    if (!known || lasts(notice) < lasts(known)) found.set(key, notice);
  }
  return found;
}

/** Those about the ride first, of them the shortest-lived. */
function sorted(notices: Notices): Notice[] {
  return [...notices.values()].sort(
    (a, b) => Number(a.general ?? 0) - Number(b.general ?? 0) || lasts(a) - lasts(b) || 0,
  );
}

// ---- Which are general --------------------------------------------------------------------

/** From this many lines on a notice isn't about one of them. */
const MANY_LINES = 3;

const fleetOf = ({ mode, agencyName }: Ride) => `${agencyName}|${mode}`;

/** "TGV 6607" is a train and not a line: three of them can have one closed track in common. */
function lineOf(ride: Ride): string {
  const { displayName: name = "", tripShortName } = ride;
  const number = / (\d+)$/.exec(name)?.[1];
  const isTrain = number && number === tripShortName?.replace(/^0+/, "");
  return `${fleetOf(ride)}|${isTrain ? name.slice(0, -number.length) : name}`;
}

/**
 * Marks the notices that say nothing about one line in particular. The feeds don't tell: an
 * operator's holiday notice names each of its lines and stops, as "tram 26 doesn't stop here"
 * names its own (and `effect` is unknown for both). So: one that three lines have and, on a board,
 * all of an operator's trams (metros, buses …) if those are of two lines or more. Not in a plan:
 * its few rides go the same way, so a closed track is on all of them. Returns their wordings.
 */
function markGeneral(
  rides: Array<{ ride: Ride; notices: Notices }>,
  on: "board" | "plan",
): Set<string> {
  const having = new Map<string, Ride[]>();
  const sizes = new Map<string, number>();
  for (const { ride, notices } of rides) {
    sizes.set(fleetOf(ride), (sizes.get(fleetOf(ride)) ?? 0) + 1);
    for (const key of notices.keys()) having.set(key, [...(having.get(key) ?? []), ride]);
  }
  const general = new Set<string>();
  for (const [key, those] of having) {
    const lines = new Set(those.map(lineOf)).size;
    const all = [...new Set(those.map(fleetOf))].reduce((n, f) => n + (sizes.get(f) ?? 0), 0);
    if (lines >= MANY_LINES || (on === "board" && lines > 1 && those.length === all))
      general.add(key);
  }
  for (const { notices } of rides) mark(notices, general);
  return general;
}

function mark(notices: Notices, general: Iterable<string>): void {
  for (const key of general) {
    const notice = notices.get(key);
    if (notice) notice.general = true;
  }
}

function put(at: Stop | Ride, notices: Notices): void {
  if (notices.size) at.notices = sorted(notices);
}

// ---- Boards and plans --------------------------------------------------------------------

/** Replaces the alerts of a departure board by `notices` on its rows. */
export function boardNotices(rows: Row[]): void {
  const rides = rows.map((ride) => {
    const { place } = ride;
    const when = span(
      place.scheduledArrival,
      place.arrival,
      place.scheduledDeparture,
      place.departure,
    );
    const notices = applying([...(ride.alerts ?? []), ...(place.alerts ?? [])], when);
    delete ride.alerts;
    delete place.alerts;
    return { ride, notices };
  });
  markGeneral(rides, "board");
  // one that every row has is said once too, also at a stop of a single line
  const everywhere = [...(rides[0]?.notices.keys() ?? [])].filter(
    (key) => rides.length > 1 && rides.every((r) => r.notices.has(key)),
  );
  for (const { ride, notices } of rides) {
    mark(notices, everywhere);
    put(ride, notices);
  }
}

/**
 * Replaces the alerts of a plan's rides by `notices`: on the ride, or on the stop where one gets
 * on or off if it is only about that one ("doesn't stop here"). Those of the stops on the way are
 * left out: they are for the people there.
 */
export function planNotices(itineraries: Array<{ legs: Leg[] }>): void {
  const legs = itineraries.flatMap((itinerary) => itinerary.legs);
  const rides = legs
    // (a walk has the alerts of the stops at its ends, which the rides there have too)
    .filter((leg) => leg.tripId)
    .map((ride) => {
      const { from, to } = ride;
      const leaves = span(ride.scheduledStartTime, ride.startTime);
      const arrives = span(ride.scheduledEndTime, ride.endTime);
      const whole: Span = [leaves[0], arrives[1]];
      const notices = applying(ride.alerts, whole);
      const atEnd = applying(to.alerts, whole);
      for (const [key, notice] of applying(from.alerts, whole))
        if (atEnd.has(key) && !notices.has(key)) notices.set(key, notice);
      const only = (stop: Stop, when: Span): Notices =>
        new Map([...applying(stop.alerts, when)].filter(([key]) => !notices.has(key)));
      return { ride, notices, atFrom: only(from, leaves), atTo: only(to, arrives) };
    });
  for (const { from, to, intermediateStops = [] } of legs)
    for (const stop of [from, to, ...intermediateStops]) delete stop.alerts;
  const general = markGeneral(rides, "plan");
  for (const { ride, notices, atFrom, atTo } of rides) {
    // (at one end of this ride, but all along others: its other end is another operator's stop)
    mark(atFrom, general);
    mark(atTo, general);
    // (also without any: the apps know then that `alerts` are only the released apps')
    ride.notices = sorted(notices);
    put(ride.from, atFrom);
    put(ride.to, atTo);
    const old = forReleasedApps(ride);
    if (old.length) ride.alerts = old;
    else delete ride.alerts;
  }
}

/** Android apps from before `notices` show the headlines of a ride's `alerts`, at most three. */
function forReleasedApps({ from, to, notices = [] }: Leg): Alert[] {
  const all = [
    // (they don't say which stop is "here")
    ...[from, to].flatMap(({ name, notices: at = [] }) =>
      at.map((n) => ({ ...n, title: `${name}: ${n.title}` })),
    ),
    ...notices,
  ];
  // general ones last, so that they don't take the place of another
  return [...all.filter((n) => !n.general), ...all.filter((n) => n.general)].map(({ title }) => ({
    headerText: cut(title.replace(/\n/g, " "), MAX_HEADLINE),
  }));
}

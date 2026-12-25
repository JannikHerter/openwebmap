import { germanTime } from "./schedule.ts";

/**
 * What the free text of a German road authority's "Vollsperrung" record says about how closed the
 * road is. The category alone is not enough: a record keeps it while only a footpath is closed,
 * after the closed phase is over, or for a crane that comes on some days. A road wrongly closed is
 * worse than a closure missed, so anything of the kind counts against closing.
 *
 * "hard": nothing speaks against it. "soft": through traffic can't pass, or probably can't, but
 * some traffic may, or the closed part moves along the site. "none": the road is, or may be, open.
 */
export type Closing = "hard" | "soft" | "none";

/** The road can be driven on, or one direction of it. */
const OPEN = new RegExp(
  [
    /\bbefahrbar\b|\bpassierbar\b|(?<!tr)ampel(n|\b|anlage|regel|schalt)|Lichtsignal/,
    /\b(ein|linker|rechter|mittlerer) Fahrstreifen\b/,
    /halbseitig|wechselseitig|einspurig|einstreifig|\bver?engt|\beingeengt|Einbahn(straße|regel)/,
    /\b(Durchfahrt|Richtung)\b[^.!]*\bfrei\b(?! für)/,
    // ("Zufahrt bis Baustelle frei" stands at a road that is closed)
    /\bZufahrt\b(?![^.!]*\bbis\b)[^.!]*\bfrei\b(?! für)/,
    /Durchfahrt\b[^.!]{0,20}\bmöglich|Teilfreigabe|(provisorische|örtliche) Umfahrung|Behelfsfahrbahn/,
    /\bunberührt\b|sperr[^.!]{0,30}\b(in|der|einer) (Fahrt)?richtung(sfahrbahn)?\b/,
    /\b(Fahrt)?richtung\b[^.!,]{0,40}\bgesperrt/,
  ]
    .map((r) => r.source)
    .join("|"),
  "i",
);

/** Closed to lorries only. */
const LORRIES =
  /sperr[^.!;,]{0,40}\bfür\b[^.!;,]{0,20}(Lkw|Lastkraft|Schwer(last)?verkehr)|(Lkw|Schwer(last)?verkehr)\b[^.!;,]{0,20}\bgesperrt|(?<![a-zäöüß])(über|ab) \d+([.,]\d+)? ?(t|to|Tonnen)\b/i;

/** Over: "aufgehoben", "seit dem 18.12.2026 wieder frei". */
const OVER =
  /\baufgehoben\b|\bbeendet\b|\bwieder\b[^.!]{0,30}(\bfrei|\boffen\b|geöffnet)|(?<![a-zäöüß-])Verkehr freigegeben|\b(Straße|Fahrbahn|Brücke) (ist |wurde )?freigegeben/i;

/** Not all the time, or not yet, or not any more. */
const AT_TIMES =
  /temporär|zeitweise|zeitweilig|kurzzeitig|kurzfristig|stundenweise|tageweise|(nach|bei) Bedarf|\bjeweils\b|\bnachts\b|nächtlich|\bNacht(sperr|arbeit)|\bin (der Nacht|den Nächten)\b|Wochenend|tagsüber|täglich|werktags|Stunden\b|\(\d+ Tage?\)|\d{1,2}(:\d{2})?( Uhr)? ?(-|–|bis|und) ?\d{1,2}(:\d{2})? Uhr|Winterpause|\bim Anschluss\b|anschließend|\bKran(einsatz|stellung)?\b|Betonpumpe|Anlieferung/i;

/** Something beside the road, or no public road. */
const NOT_THE_ROAD =
  /Vollsperrung (des|der) (Rad|Geh|Fuß|Park|Stadtpark|Privat)|(Rad|Geh|Fuß)weg|Privatstraße|Parkplatz|Parkfläche/i;

/** … unless it names the road as well. */
const THE_ROAD =
  /(sperrung|sperrt)[^.]{0,12} (der|von) (Fahrbahn|Straße)|Fahrbahn\b|Straßenausbau/i;

/** The closed part moves, or is one of several. */
const IN_PARTS =
  /Wanderbaustelle|abschnitt(s)?weise|Abschnitten\b|in \d+ (Bauabschnitten|Bauphasen)|mehreren (Bauabschnitten|Bauphasen)|verschied\w* Bauabschnitte/i;

/** Residents and the like may pass, or a building site needs the space. */
const LOCAL =
  /(Anlieger|Anwohner|Verkehr)[^.!]{0,20} frei\b|Baustelleneinrichtung|Baustellenreinrichtung|Sondernutzung|\bBE-Fläche|Baustellen(zufahrt|ausfahrt)/i;

/** `signedDetour`: over other classified roads, so the road itself is what is closed. */
export function closingOf(text: string, signedDetour = false): Closing {
  if ([OPEN, LORRIES, OVER, AT_TIMES].some((says) => says.test(text))) return "none";
  if (NOT_THE_ROAD.test(text) && !THE_ROAD.test(text) && !signedDetour) return "none";
  if (/Privatstraße/i.test(text)) return "none";
  return IN_PARTS.test(text) || LOCAL.test(text) ? "soft" : "hard";
}

/** When a text says the road is closed; NaN where it doesn't. */
export interface TextDates {
  /** Epoch ms. `end` is the first moment after the last day. */
  start: number;
  end: number;
  /** A date with only a start or an end, or one that can't be read. */
  unsure: boolean;
}

const DATE = String.raw`(\d{1,2})\. ?(\d{1,2})\. ?(\d{4}|\d{2})(?!\d)`;
/** "12.10.2026 - 23.10.2026", "12.10.26 bis 23.10.26", "14.12. bis zum 16.12.2026", "14. bis 16.12.26" */
const RANGE = new RegExp(
  String.raw`(?<!\d)(\d{1,2})\.(?: ?(\d{1,2})\.(?: ?(\d{4}|\d{2})(?!\d))?)?\s*(?:bis(?: zum)?|-|–)\s*${DATE}`,
  "g",
);
const SINCE = new RegExp(String.raw`\b(?:ab|seit)(?: dem| zum)? ${DATE}`, "gi");
const UNTIL = new RegExp(
  String.raw`\bbis(?: zum| voraussichtlich| einschließlich)*:? ${DATE}`,
  "gi",
);
const UNREAD =
  /(?<!\d)\d{1,2}\. ?\d{1,2}\.|\b(ab|seit|bis)\b[^.\n]{0,20}\b(Anfang|Mitte|Ende|KW|Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Frühjahr|Sommer|Herbst|Winter)\b/i;

/** Midnight before or (`end`) after the day; NaN for a day that doesn't exist. */
function dayOf(d: string | undefined, m: string | undefined, year: number, end = false): number {
  const [day, month] = [Number(d), Number(m)];
  if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12)) return Number.NaN;
  return germanTime(year, month, day, end ? 24 : 0);
}
const yearOf = (y: string | undefined) => Number(y) + ((y ?? "").length === 2 ? 2000 : 0);

/** The dates in a text, from the first start to the last end. */
export function datesIn(text: string): TextDates {
  const starts: number[] = [];
  const ends: number[] = [];
  let rest = text.replace(RANGE, (all, d1, m1, y1, d2, m2, y2) => {
    const year = yearOf(y2);
    const month = m1 ?? m2;
    const start = dayOf(d1, month, y1 ? yearOf(y1) : Number(month) > Number(m2) ? year - 1 : year);
    const end = dayOf(d2, m2, year, true);
    if (!(start < end)) return all;
    starts.push(start);
    ends.push(end);
    return " ";
  });
  const whole = starts.length > 0;
  let single = false;
  const one = (into: number[], end: boolean) => (all: string, d: string, m: string, y: string) => {
    const at = dayOf(d, m, yearOf(y), end);
    if (Number.isNaN(at)) return all;
    single = true;
    if (!whole) into.push(at);
    return " ";
  };
  rest = rest.replace(SINCE, one(starts, false)).replace(UNTIL, one(ends, true));
  return {
    start: starts.length ? Math.min(...starts) : Number.NaN,
    end: ends.length ? Math.max(...ends) : Number.NaN,
    unsure: single || UNREAD.test(rest),
  };
}

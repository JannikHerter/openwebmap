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
    /\b(ein(e[rsn]?)?|linke[rsn]?|rechte[rsn]?|mittlere[rsn]?) (Fahrstreifens?|(Fahr|Fahrbahn)?spur|Fahrbahn(seite|hälfte)?|Straßenseite)\b/,
    /spur(en)?\b[^.!]{0,20}\b(frei|offen|befahrbar)\b|einseitig[^.!,;]{0,20}sperr/,
    /(stadt|land|orts)(ein|aus)wärts/,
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
  /temporär|zeitweise|zeitweilig|kurzzeitig|kurzfristig|stundenweise|tageweise|(nach|bei) Bedarf|\bjeweils\b|\bnachts\b|nächtlich|\bNacht(sperr|arbeit)|\bin (der Nacht|den Nächten)\b|Wochenend|tagsüber|täglich|werktags|\b(Mon|Diens|Donners|Frei|Sams|Sonn|Feier)tag(s|en?)?\b|\bMittwochs?\b|\bSonnabends?\b|\bMo\.? ?(-|–|bis) ?(Do|Fr|Sa)\b|ferien\b|Stunden\b|\(\d+ Tage?\)|\d{1,2}(:\d{2})?( Uhr)? ?(-|–|bis|und) ?\d{1,2}(:\d{2})? Uhr|Winterpause|\bim Anschluss\b|anschließend|\bKran(einsatz|stellung)?\b|Betonpumpe|Anlieferung/i;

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

/** Epoch ms; `end` is the first moment after the last day. NaN where the text doesn't say. */
export interface Period {
  start: number;
  end: number;
}

/** When a text says the road is closed. */
export interface TextDates {
  /** In order, apart from each other. */
  periods: Period[];
  /** Some of it isn't understood: a closure by these dates mustn't be a hard one. */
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
/** What stands between two periods of one closure: "… und vom …". Anything else may be about other works. */
const JOINED = /^[\s,;.:&+()-]*((und|sowie|vom|von|Vollsperrung)\b[\s,;.:&+()-]*)*$/i;

const MONTH = String.raw`(Jan(uar)?|Feb(ruar)?|März?|Mrz|Apr(il)?|Mai|Juni?|Juli?|Aug(ust)?|Sept?(ember)?|Okt(ober)?|Nov(ember)?|Dez(ember)?)\b`;
/** Any other word about time. (Not "TA 2.5.", a part of the works, or "Straße des 9. November".) */
const UNREAD = new RegExp(
  [
    String.raw`(?<!\d|\b(TA|BA|Nr\.?|Los|Pos\.?) ?)\d{1,2}\. ?\d{1,2}\.`,
    String.raw`\b(am|vom|ab|seit|bis|zum|den) \d{1,2}\.\d{1,2}(?![\d.,]| ?(m|t|km|cm)\b)`,
    String.raw`\b20\d\d-\d\d-\d\d\b|(?<!\d)\d{1,2}[./-]20\d\d\b`,
    String.raw`\b(ab|seit|bis|im|in|Anfang|Mitte|Ende)\b[^.\n]{0,20}\b(${MONTH}|Frühjahr|Frühling|Sommer|Herbst|Winter|20\d\d\b)`,
    // (not the August-Bebel-Straße)
    String.raw`(?<!\bdes \d{1,2}\. ?)\b(Januar|Februar|März|April|Juni|Juli|September|Oktober|November|Dezember)\b(?!-)`,
    String.raw`(?<!\bdes )\b\d{1,2}\. ?${MONTH}|\b${MONTH}\.? 20\d\d\b`,
    String.raw`\bKW\b|Kalenderwoche|Weihnacht|Silvester|Neujahr|\b(Ostern|Pfingsten)\b|Jahres(wechsel|ende)`,
    String.raw`\b(Anfang|Mitte|Ende) (des Jahres|des Monats|der Woche)|(nächste|kommende)[nrsm]? (Woche|Monat|Jahr)`,
    String.raw`\b(\d+|ein\w*|zwei|drei|vier|fünf|sechs|wenige\w*|mehrere\w*) ?(Tage?n?|Wochen?|Monate?n?)\b`,
    String.raw`demnächst|in Kürze|\bnoch nicht\b|\bspäter\b`,
  ].join("|"),
  "i",
);

/** Midnight before or (`end`) after the day; NaN for a day that doesn't exist. */
function dayOf(d: string | undefined, m: string | undefined, year: number, end = false): number {
  const [day, month] = [Number(d), Number(m)];
  if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12)) return Number.NaN;
  return germanTime(year, month, day, end ? 24 : 0);
}
const yearOf = (y: string | undefined) => Number(y) + ((y ?? "").length === 2 ? 2000 : 0);

/**
 * The periods in a text. Without one from day to day, a lone "ab …" or "bis …" is a period with
 * one end; only a lone "bis …" is sure, as far as it doesn't contradict the record's own dates
 * (`closedWithin`).
 */
export function datesIn(text: string): TextDates {
  let unsure = false;
  const ranges: Array<Period & { from: number; to: number }> = [];
  let rest = text.replace(RANGE, (all, d1, m1, y1, d2, m2, y2, from: number) => {
    const year = yearOf(y2);
    const month = m1 ?? m2;
    const start = dayOf(d1, month, y1 ? yearOf(y1) : Number(month) > Number(m2) ? year - 1 : year);
    const end = dayOf(d2, m2, year, true);
    if (!(start < end)) return all;
    ranges.push({ start, end, from, to: from + all.length });
    return " ";
  });
  const periods: Period[] = [];
  ranges.forEach(({ start, end, from }, i) => {
    // (the same dates once more say nothing new)
    if (ranges.slice(0, i).some((r) => r.start === start && r.end === end)) return;
    const before = ranges[i - 1];
    if (before && !JOINED.test(text.slice(before.to, from))) unsure = true;
    periods.push({ start, end });
  });
  periods.sort((a, b) => a.start - b.start);
  for (let i = 1; i < periods.length; i++) {
    const [a, b] = [periods[i - 1], periods[i]] as [Period, Period];
    if (a.end < b.start) continue;
    // one within the other: which of them is the closure's?
    if (a.end > b.start) unsure = true;
    a.end = Math.max(a.end, b.end);
    periods.splice(i--, 1);
  }

  const [starts, ends]: [number[], number[]] = [[], []];
  const one = (into: number[], end: boolean) => (all: string, d: string, m: string, y: string) => {
    const at = dayOf(d, m, yearOf(y), end);
    if (Number.isNaN(at)) return all;
    into.push(at);
    return " ";
  };
  rest = rest.replace(SINCE, one(starts, false)).replace(UNTIL, one(ends, true));
  if (starts.length || ends.length > 1 || (ends.length && periods.length)) unsure = true;
  if (!periods.length && starts.length + ends.length)
    periods.push({
      start: starts.length ? Math.min(...starts) : Number.NaN,
      end: ends.length ? Math.max(...ends) : Number.NaN,
    });
  return { periods, unsure: unsure || UNREAD.test(rest) };
}

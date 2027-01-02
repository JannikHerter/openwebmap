import { MAX_TEXT } from "./closure-text.ts";
import { germanTime } from "./schedule.ts";

/**
 * When a German road authority's text says that its road is closed. It may as well say when the
 * road is open, when other works are, or how long something takes, in any words. So a few forms
 * that say for certain when the road is closed are read, and anything else about time makes the text
 * `unsure`: then nobody may be kept off the road by it (`closedWithin`). That is any number not known
 * to be something else, and the words in `TIME`: a word missing there goes unnoticed.
 *
 * The forms: a closure with one period or a list of them in the same clause ("Vollsperrung auf der
 * L 30 vom … bis … und vom … bis …", "Vom … bis … Vollsperrung"), the record's own period, and
 * "bis …" on its own. Only one of them: of two periods in two places, one may be another street's.
 */
export interface TextDates {
  /** In order, apart from each other; NaN for an end that isn't given. */
  periods: Period[];
  /** Something about time isn't one of the forms: a closure by this text mustn't be a hard one. */
  unsure: boolean;
}

/** Epoch ms; `end` is the first moment after the last day. */
export interface Period {
  start: number;
  end: number;
}

const DATE = String.raw`(\d{1,2})\. ?(\d{1,2})\. ?(\d{4}|\d{2})(?![\d:])`;
/** "12.10.2026 - 23.10.2026", "12.10.26 bis 23.10.26", "14.12. bis zum 16.12.2026", "14. bis 16.12.26" */
const RANGE = String.raw`(?<!\d)(\d{1,2})\.(?: ?(\d{1,2})\.(?: ?(\d{4}|\d{2})(?!\d))?)?\s*(?:bis(?: zum)?|-|–)\s*${DATE}`;
/** Periods with nothing but "und vom" between them, on one line. */
const LIST = new RegExp(
  String.raw`(?:(?:im Zeitraum|in der Zeit)\s+)?(?:\bvo[mn]\s+)?${RANGE}(?:[^\S\n]*[,;]?[^\S\n]*(?:(?:und|sowie)[^\S\n]+)?(?:vom[^\S\n]+)?${RANGE})*`,
  "gi",
);
const SINCE = String.raw`\b(?:ab|seit)(?: dem| zum)? ${DATE}`;
const UNTIL = String.raw`\b(?:(?:voraussichtlich|vstl\.?)\s+)?bis(?: zum| voraussichtlich| einschließlich)*:? ${DATE}`;

/** Not "Sperrung der Bushaltestelle". */
const CLOSED = String.raw`(?:Vollsperrung|voll gesperrt)\b`;
/** … and what follows it up to the dates; at the start of its clause: not "keine Sperrung". */
const CLOSED_BEFORE = new RegExp(
  String.raw`^[\s\S]*(?:^|[.;:!>,\n])\s*(?:Die )?${CLOSED}([\s\S]*)$`,
  "i",
);
/** The dates start the clause: "Vom … bis … Vollsperrung", "3. Bauabschnitt vom … bis …\n> VOLLSPERRUNG". */
const NOTHING_BEFORE = /(?:^|[.;!>,\n])\s*(?:\d\. ?(?:Bauabschnitt|Bauphase|BA):?\s+)?$/i;
/** … and no line above them that they may belong to: "Vorarbeiten\n01.12. bis …\nVollsperrung". */
const OWN_PARAGRAPH = /(?:^|[.;!>]|\n\s*\n)\s*(?:\d\. ?(?:Bauabschnitt|Bauphase|BA):?\s+)?$/i;
const CLOSED_AFTER = new RegExp(String.raw`^\s*:?\s*>?\s*${CLOSED}([\s\S]*)$`, "i");

/** Small words between the names of a place. */
const PLACE_WORDS =
  /^(auf|der|die|das|des|dem|den|zwischen|und|sowie|ab|bis|zum|zur|von|vom|im|in|am|an|beim|über)$/;
/** A name that isn't one of a place, but of what is done, or not. */
const NO_PLACE =
  /(ung|ungen|arbeit|arbeiten|bau|pause|gabe|nahme|verkehr|betrieb|montage|richtung)$|^(außer|ohne|keine?|nicht|rest)$/i;

/** Whether it only says where: "auf der L 30, Strausberger Straße, zwischen A und B". */
function isPlace(text: string): boolean {
  // (another paragraph or sentence)
  if (/\n\s*\n|[.\n]\s*\p{Lu}|[;:!>]/u.test(text.replace(/(str|bzw|zw)\. /gi, "$1 "))) return false;
  const words = text.match(/[\p{L}\d]+/gu) ?? [];
  if (words[0] && !PLACE_WORDS.test(words[0])) return false;
  return words.every((w) => PLACE_WORDS.test(w) || (/^[\p{Lu}\d]/u.test(w) && !NO_PLACE.test(w)));
}

/** Whether the clause ends after the dates, or goes on with the place. */
function endsAfter(rest: string, list: boolean): boolean {
  if (/^\s*($|[.;!\n])/.test(rest)) return true;
  // ("…, vom … bis …, Restarbeiten": are all of them the closure's?)
  if (/^\s*,/.test(rest)) return !list;
  const [clause = ""] = rest.split(/[;!,\n]|\.(?=\s|$)/);
  return /^\s*(ab|auf|der|des|zwischen|in|im)\s/.test(clause) && isPlace(clause);
}

const MONTHS =
  "Januar|Jänner|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember";
/** Everything else about time, and that the road is open or the works rest. */
const TIME = new RegExp(
  [
    // (not the August-Bebel-Straße)
    String.raw`\b(${MONTHS})(?![\p{L}-])|\b(Jan|Feb|Mrz|Apr|Jun|Jul|Aug|Sept?|Okt|Nov|Dez)\b(?!-)`,
    String.raw`\b(Winter|Sommer|Herbst|Frühling|Frühjahr)(s|halbjahr|pause)?\b`,
    String.raw`(?<!e)tags?\b|(?<!mon|e)tage[ns]?\b|tägig|täglich|woche|monat|jahr(?!markt)|quartal|\bKW|\bUhr\b|stunde|minute|(?<!\p{L})h(?!\p{L})`,
    String.raw`mittag|\b(über)?morgens?\b|übermorgen|\babends?\b|nachts?\b|nächt|\bfrüh|spät|hälfte|\bzum Ende\b`,
    String.raw`weihnacht|\bOstern|pfingst|silvester|dreikönig|karneval|fasching|advent|himmelfahrt|heiligabend|ferien|saison|frostperiode`,
    String.raw`punktuell|\bteilw|zum Teil\b|phasenw|witterung|\bje nach\b|veranstaltung|\btemp\b|zweitweise|werkt\b`,
    // (not "nicht möglich", "nicht mehr gegeben")
    String.raw`\bnicht (voll )?gesperrt|\bnicht mehr\b(?! gegeben)|\bnicht vor\b|\bohne\b|entfällt|entfallen|verschoben|abgesagt|geplant|geräumt|ausgesetzt|storniert`,
    String.raw`\b(danach|dann|darauf|anschließend|zuvor|vorher|vorab|zunächst|zuerst|erst|während|solange|sobald|bevor|nachdem|sofort|weiteres|demnächst|heute|derzeit|momentan|aktuell|vorerst|vorübergehend|noch|bereits|schon|bald|voraussichtlich|vstl|ca|circa)\b|\bseit\b|in Kürze`,
    String.raw`\b(bau|sperr|gesamt|rest)?dauer\b|\bzeit|zeit(en|raum)?\b|termin|datum|beginn|fertig|abschluss|abgeschlossen|beendet`,
    String.raw`(?<!\p{L})offen\b|öffn|\bfrei\b|freigabe|freigegeben|pause|unterbr[eo]ch|\bruh(en|t)\b|außer\b|ausgenommen|\bkeine?\b|aufheb|aufgehob`,
  ].join("|"),
  "iu",
);

/** "nur Di und Do", "Sa/So", "am WE": in capitals only, "so" is a word. */
const WEEKDAYS = /(?<!\p{L})(M[oO]|D[iI]|M[iI]|D[oO]|F[rR]|S[aA]|S[oO]|WE)(?!\p{L})/u;

/** Sentences with such words that say nothing about when the road is closed. */
const SAYS_NOTHING = [
  /\b[01] - (nicht )?frei fuer Blaulichtfahrzeuge|\bkein Winterdienst\b/gi,
  /\bdas Enddatum ist technisch bedingt und sagt nichts über die tatsächliche Verkehrsfreigabe aus\b/gi,
  new RegExp(String.raw`${SINCE} ist die \p{L}+ für den (Fußgänger|Rad)verkehr freigegeben`, "giu"),
  /\bDie Verkehrsführung wird je nach Baufortschritt angepasst\b/gi,
  /\bDa der (Geh|Rad|Geh- und Rad)weg teilweise oder voll gesperrt wird\b/gi,
  /\bStraße (des|der) \d{1,2}\. ?\p{L}+/giu,
];

/** Numbers that are none of time: of roads, houses, parts of the works, lengths and weights, codes. */
const NUMBERS = new RegExp(
  [
    String.raw`\b[ABEKLSU] ?\d{1,4}[a-z]?(?![\d.:]*\d)`,
    String.raw`([Ss]tr\.|[Ss]traße|[Ww]eg|[Pp]latz|[Aa]llee|[Gg]asse|[Rr]ing|(?<!\p{L})(Haus-?|Hs)?([Nn]r|nummer)\.?|\bHG) ?\d{1,3}[a-c]?( ?([-/]|und|bis) ?\d{1,3}[a-c]?)?(?![\d.:]*\d| ?([a-z]|Uhr)\b)`,
    String.raw`\b\d{1,3}[abc]\b|\b\d{5}(?= \p{Lu})`,
    String.raw`\b\d{1,2}\. ?(BA|TA|\p{L}*([Aa]bschnitt|[Pp]hase))(?!\p{L})|\b\d{1,2} \p{L}*([Aa]bschnitt|[Pp]hase)en\b`,
    String.raw`\b(BA|TA|Bauphase|Bauabschnitt) \d{1,2}(\.\d{1,2})?\b\.?(?!\d)`,
    String.raw`\b\d+([.,]\d+)? ?(m|km|cm|mm|lfm|t|[Kk]V)\b`,
    String.raw`\b(?!(AB|AM|VOM|VON|BIS|ZUM|UM|IM|IN|MO|DI|MI|DO|FR|SA|SO|UND|CA|NUR|KW|VOR|NACH|SEIT|ENDE) ?\d)\p{Lu}{2,4} ?(20\d\d-\d+|(?!20\d\d)\d{1,4})(?![\d.:/-]*\d| ?(h|[Uu]hr|UHR)\b)`,
  ].join("|"),
  "gu",
);

/** Midnight before or (`end`) after the day; NaN for a day that doesn't exist. */
function dayOf(d: string | undefined, m: string | undefined, year: number, end = false): number {
  const [day, month] = [Number(d), Number(m)];
  if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12)) return Number.NaN;
  return germanTime(year, month, day, end ? 24 : 0);
}
const yearOf = (y: string | undefined) => Number(y) + ((y ?? "").length === 2 ? 2000 : 0);

type Found = Period & { at: number; to: number };

/** The periods of a list, with their places in it. */
function periodsOf(list: string): Found[] {
  return [...list.matchAll(new RegExp(RANGE, "gi"))].map((r) => {
    const [all, d1, m1, y1, d2, m2, y2] = r;
    const year = yearOf(y2);
    const month = m1 ?? m2;
    const start = dayOf(d1, month, y1 ? yearOf(y1) : Number(month) > Number(m2) ? year - 1 : year);
    return { start, end: dayOf(d2, m2, year, true), at: r.index, to: r.index + all.length };
  });
}

const DAY_MS = 86_400_000;

/** How much of a list is the closure's: all of it, the first ones or none. */
function closurePeriods(found: readonly Found[], before: string, after: (to: number) => string) {
  const last = found.at(-1);
  if (!last || !found.every((p) => p.start < p.end)) return [];
  const place = CLOSED_BEFORE.exec(before)?.[1];
  const behind = CLOSED_AFTER.exec(after(last.to))?.[1];
  const start = /^[^\S\n]*\n/.test(after(last.to)) ? OWN_PARAGRAPH : NOTHING_BEFORE;
  if (behind !== undefined && start.test(before) && endsAfter(behind, false)) return found;
  if (place === undefined || !isPlace(place)) return [];
  for (let n = found.length; n > 0; n--)
    if (endsAfter(after((found[n - 1] as Found).to), n > 1)) return found.slice(0, n);
  return [];
}

/** `own`: the record's period, which the text may repeat. */
export function datesIn(text: string, own?: Period): TextDates {
  const periods: Period[] = [];
  let unsure = text.length > MAX_TEXT;
  let rest = SAYS_NOTHING.reduce((t, re) => t.replace(re, " "), text.slice(0, MAX_TEXT));
  let told: string | undefined;
  rest = rest.replace(LIST, (list, ...args) => {
    const [at, all] = [args.at(-2), args.at(-1)] as [number, string];
    const found = periodsOf(list);
    const mine = closurePeriods(found, all.slice(0, at), (to) => all.slice(at + to));
    if (mine.length) {
      const once = mine.map(({ start, end }) => `${start}-${end}`).join();
      if (told !== undefined && told !== once) unsure = true;
      told = once;
    }
    periods.push(...mine.map(({ start, end }) => ({ start, end })));
    const [only] = found;
    const same = (a: number, b = Number.NaN) => Math.abs(a - b) < DAY_MS;
    if (found.length === 1 && only && same(only.start, own?.start) && same(only.end, own?.end))
      return " ";
    return ` ${list.slice(mine.at(-1)?.to ?? 0)}`;
  });

  // one end only: in the closure's clause, or on a line of its own
  const lone = (re: string, end: boolean) => {
    rest = rest.replace(new RegExp(re, "gi"), (all, d, m, y, at: number, whole: string) => {
      const [before, after] = [whole.slice(0, at), whole.slice(at + all.length)];
      const place = CLOSED_BEFORE.exec(before)?.[1];
      const alone = /(^|\n)\s*$/.test(before);
      const day = dayOf(d, m, yearOf(y), end);
      const mine = alone || (place !== undefined && isPlace(place));
      if (Number.isNaN(day) || !mine || !endsAfter(after, false)) return all;
      if (periods.length || !end) unsure = true;
      periods.push(end ? { start: Number.NaN, end: day } : { start: day, end: Number.NaN });
      return " ";
    });
  };
  lone(SINCE, false);
  lone(UNTIL, true);

  unsure ||= TIME.test(rest) || WEEKDAYS.test(rest) || /\d/.test(rest.replace(NUMBERS, " "));
  return { ...apart(periods), ...(unsure ? { unsure } : {}) };
}

/** In order and without those told twice; unsure when one lies within another. */
function apart(found: Period[]): TextDates {
  if (found.some((p) => Number.isNaN(p.start) || Number.isNaN(p.end))) {
    // (several with one end each: whatever they say, it isn't one of the forms)
    const start = Math.min(...found.map((p) => p.start).filter(Number.isFinite));
    const end = Math.max(...found.map((p) => p.end).filter(Number.isFinite));
    const known = (ms: number) => (Number.isFinite(ms) ? ms : Number.NaN);
    return { periods: [{ start: known(start), end: known(end) }], unsure: found.length > 1 };
  }
  let unsure = false;
  const periods: Period[] = [];
  for (const p of found.toSorted((a, b) => a.start - b.start || a.end - b.end)) {
    const last = periods.at(-1);
    if (!last || last.end < p.start) periods.push({ ...p });
    else if (last.start !== p.start || last.end !== p.end) {
      if (last.end > p.start) unsure = true;
      last.end = Math.max(last.end, p.end);
    }
  }
  return { periods, unsure };
}

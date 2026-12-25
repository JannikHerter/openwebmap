import type { Doc } from "../crawl/site.ts";
import { type Fact, quote } from "../facts.ts";

/**
 * Opening and kitchen hours out of a page's text, as OSM `opening_hours`. Only what reads as a
 * plain weekly table is taken; a text about Christmas or the summer season is left alone. Pure.
 */

const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;

const DAY_WORDS: Array<[string, number]> = [
  ["montags?|monday|mon|maandag|lundi|mo|ma", 0],
  ["dienstags?|tuesday|tues?|dinsdag|mardi|di|tu", 1],
  ["mittwochs?|wednesday|wed|woensdag|mercredi|mi|wo|we", 2],
  ["donnerstags?|thursday|thu(?:rs)?|donderdag|jeudi|do|th", 3],
  ["freitags?|friday|fri|vrijdag|vendredi|fr|vr", 4],
  ["samstags?|sonnabends?|saturday|sat|zaterdag|samedi|sa|za", 5],
  ["sonn(?:tags?)?|sunday|sun|zondag|dimanche|so|zo|su", 6],
];
const DAY = DAY_WORDS.map(([w]) => w).join("|");
/** A word's end; "Sonntag10:00" is one too, pages lose the space between two columns. */
const END = "(?!\\p{L})";
const DAILY = "t[äa]glich|daily|every day|dagelijks|tous les jours|7 tage die woche|jeden tag";
/** ("werktags" is with or without Saturday, depending on whom one asks) */
const WEEKDAYS = "unter der woche|on weekdays|weekdays|doordeweeks|op werkdagen|en semaine";
const WEEKEND =
  "(?:am |an )?wochenenden?|(?:at |on )?(?:the )?weekends?|in het weekend|le week-?end";
const HOLIDAY = "feiertags?|feiertagen?|public holidays?|holidays|feestdagen|jours f[ée]ri[ée]s";
const TO = "\\s*(?:-|–|—|bis|to|until|till|tot|t/m|à|au)\\s*";
/** (as words of their own: there is an "en" in "appointment") */
const AND = "\\s*(?:&|\\+|,|/|(?<!\\p{L})(?:und|and|en|et|sowie)(?!\\p{L}))\\s*";
const TIME =
  "(2[0-4]|[01]?\\d)(?!\\d)(?:\\s?[:.]\\s?([0-5]\\d))?(?:\\s*h([0-5]\\d)?)?\\s*(?:uhr|h|am(?!\\s+(?:abend|nach|vor|wochen|feier|mo|di|mi|do|fr|sa|so))|pm|u)?\\.?";

const TOKENS = new RegExp(
  [
    `(?<daily>${DAILY})`,
    `(?<weekdays>\\s*\\b(?:${WEEKDAYS})${END})`,
    `(?<weekend>\\s*\\b(?:${WEEKEND})${END})`,
    `(?<from>\\b(?:${DAY})${END}\\.?)${TO}(?<to>(?:einschl(?:ie(?:ß|ss)lich|\\.)\\s*)?\\b(?:${DAY})${END}\\.?)`,
    `(?<day>\\b(?:${DAY})${END}\\.?)`,
    `(?<holiday>\\b(?:${HOLIDAY})\\b)`,
    `(?<range>(?:(?:von|from|ab)\\s+)?(?<![\\d.,]|(?<!\\p{L}):)${TIME}${TO}${TIME}(?![\\d%€]))`,
    `(?<open>\\b(?:ab|from|vanaf|dès)\\s+${TIME}(?![\\d%€]))`,
    `(?<until>\\b(?:bis|until|tot|jusqu'à)\\s+${TIME}(?![\\d%€]))`,
    // (no \b behind an "é": it isn't a letter to it)
    "(?<off>\\b(?:geschlossen|ruhetage?|closed|gesloten|ferm[ée]e?|dicht)(?!\\p{L}))",
    "(?<kitchen>k[üu]che(?:n(?:zeit(?:en)?|schluss))?|kitchen|keuken|cuisine)",
    `(?<and>${AND})`,
  ].join("|"),
  "giu",
);

const HEADING =
  /[öo]ffnungs?zeiten|ge[öo]ffnet|opening (hours|times)|business hours|openingstijden|horaires|k[üu]chenzeiten|warme k[üu]che|wir sind f[üu]r sie da/i;
/** Not this week's ordinary table. */
const SPECIAL =
  /weihnacht|silvester|neujahr|heilig|advent|oster|pfingst|urlaub|ferien|betriebsruhe|sommer|winter|saison|abweichend|sonder|feiertags-|christmas|new year|\b\d{1,2}\.\s?(\d{1,2}\.|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)/i;
/** "Montag Ruhetag, sonst 11-22 Uhr": all the days not named. */
const ELSE =
  /(?<!\p{L})(sonst|ansonsten|übrigen?|restlichen?|allen? anderen|anderen tagen?|other days|rest of the week|otherwise|autres jours|sinon|overige|andere dagen)(?!\p{L})/iu;
/** "täglich außer Montag": the day behind it is the one that is not meant. */
const EXCEPT =
  /(?<!\p{L})(au(ß|ss)er|ausgenommen|except|excluding|sauf|behalve|uitgezonderd|nicht)(?!\p{L})(?! (an |auf |on |op |les )?(gesetzlichen? |public |bank )?(feiertag|holiday|feestdag|jours f))/iu;
/** "Jeden 1. Sonntag im Monat", "alle 14 Tage": not every week. */
const NOT_WEEKLY =
  /(im|des) monats?(?!\p{L})|of (the|each|every) month|van de maand|du mois|alle (14|vierzehn|zwei) (tage|wochen)|every (other|second)|(jede[nrs]?|every) (ersten?|zweiten?|dritten?|vierten?|letzten?|first|second|third|last|\d\.)(?!\p{L})|(un)?gerade[nr]? (wochen|kw)/iu;
/** A table for some months: the other months have one of their own, or none. */
const MONTHS =
  "januar|februar|märz|maerz|april|juni|juli|august|september|oktober|november|dezember|january|february|march|june|july|october|december|januari|februari|maart|augustus|janvier|février|avril|juin|juillet|août|septembre|octobre|novembre|décembre";
const SEASON = new RegExp(
  `(?<!\\p{L})(ab|seit|im|in|bis|from|since|until|till|vanaf|tot|dès|en|jusqu'en|von|van|de) (ende |anfang |mitte |end of |early |late )?(mai|may|mei)(?!\\p{L})|(?<!\\p{L})(${MONTHS})(?!\\p{L})|(?<!\\p{L})(mai|may|mei|mars) ?(-|–|bis|to|until|till|tot|à|au) |(-|–|bis|to|until|till|tot|à|au) ?(mai|may|mei|mars)(?!\\p{L})|hochsaison|nebensaison|high season|low season`,
  "iu",
);
/** "Neue Öffnungszeiten ab Januar 2026" are for good, and hold once that month is there. */
const SINCE = new RegExp(
  `(?<!\\p{L})(?:ab|seit|from|since|as of|vanaf|sinds|dès|depuis|stand:?)(?: dem)? (?:(\\d{1,2})\\.? ?)?(${MONTHS}|mai|may|mei|mars) (20\\d\\d)(?! ?(?:-|–|bis|to|until|till|tot|à|au) )`,
  "giu",
);
const MONTH = [
  /^jan/,
  /^(feb|fév)/,
  /^(m[äa]r|maer|maart)/,
  /^(apr|avr)/,
  /^(mai|may|mei)/,
  /^(jun|juin)/,
  /^(jul|juil)/,
  /^(aug|août)/,
  /^sep/,
  /^o[kc]t/,
  /^nov/,
  /^d[eé][zc]/,
];
/** "… bis 20:30 Uhr und die kalte Küche bis 21:30 Uhr": who asks for the kitchen wants a warm one. */
const COLD =
  /(?:,|\bund|\band)?\s*(?:die |unsere |the )?(?:kalte k[üu]che|cold (?:kitchen|dishes))[^\d,.;]{0,30}\d{1,2}(?:[:.]\d\d)?(?:\s*uhr)?/giu;
/** "Di . bis Do." */
const APART = /\b(Mo|Di|Mi|Do|Fr|Sa|So) \.(?=\s)/g;
/** The text without when its hours began; `day`: when it was read, "2026-12-24". */
const byNow = (text: string, day: string) =>
  text.replace(SINCE, (all, date: string | undefined, month: string, year: string) => {
    const m = MONTH.findIndex((re) => re.test(month.toLowerCase())) + 1;
    const two = (n: number | string) => String(n).padStart(2, "0");
    return `${year}-${two(m)}-${two(date ?? 1)}` <= day ? "" : all;
  });
/** "Heute geöffnet 10-18 Uhr": today's hours are no table. */
const TODAY = /(?<!\p{L})(heute|morgen|today|tomorrow|tonight|vandaag|aujourd['’]hui)(?!\p{L})/iu;
/** One week or one day, and not every one. */
const ONCE = new RegExp(
  `(?<!\\p{L})(?:diese[nmrs]?|(?:über)?nächste[nmrs]?|kommende[nmrs]?|verlängerte[nmrs]?|this|next|coming|(?:a |the )?long|bank holiday|dit|deze|volgende?|komende?|aanstaande|lang|cet?|cette|prochaine?) (?:woche|wochenende|week|week-?end|semaine|${DAY})(?!\\p{L})|(?<!\\p{L})(?:week-?end|semaine|${DAY}) (?:prochaine?|aanstaande)(?!\\p{L})`,
  "iu",
);
/** Whether a line says from when to when, or that it is closed. */
const saysWhen = (line: string | undefined) =>
  [...(line ?? "").matchAll(TOKENS)].some(
    ({ groups: g }) => g?.range || g?.open || g?.until || g?.off,
  );
const saysDay = (line: string | undefined) =>
  [...(line ?? "").matchAll(TOKENS)].some(
    ({ groups: g }) => g?.from || g?.day || g?.daily || g?.weekdays || g?.weekend || g?.holiday,
  );
/** Hours in words that we don't read. */
const IN_WORDS =
  /\d|rund um die uhr|around the clock|round the clock|24\s?\/\s?7|jour et nuit|dag en nacht/i;
const DATED = new RegExp(`\\d\\. ?(?:\\d{1,2}\\.|${MONTHS}|mai)|(?<!\\d)20\\d\\d(?!\\d)`, "i");
/** Monday to Friday, or to Saturday? */
const WORKDAYS = /(?<!\p{L})(werktags|an werktagen|werktäglich)(?!\p{L})/iu;
/** "Mittwoch Nachmittag geschlossen": half a day. */
const HALF =
  /(?<!\p{L})(vor|nach)?mittags?(?!\p{L})|(?<!\p{L})(morgens?|abends?|mornings?|afternoons?|evenings?|ochtends?|middags?|avonds?|matin|apr[èe]s-midi|soir)(?!\p{L})/iu;
/** The same in one word. */
const DAY_HALF =
  /(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)(vor|nach)?(mittag|abend|morgen)s?(?!\p{L}).*(geschlossen|ruhetag|dicht)/iu;
/** Hours of something else than the place. */
const OTHER =
  /telefon|hotline|sekretariat|verwaltung|parkhaus|parkplatz|parken|tarif|parking|b[üu]ro|rezeption|check-?in|sprechzeit|reservierung|liefer|abhol|happy|mittag(stisch|smen|skarte)|lunch|fr[üu]hst[üu]ck|brunch|kasse|einlass|training|kurs|personal|studenten|erreichbar|\btel\b/i;

/** Between a day and the next one: "nach Vereinbarung", "n. V.", "zu", or "Mo: - Di: 9-17 Uhr". */
const SPOKEN = /\p{L}{3}|(?<!\p{L})(n\. ?[va]\b|nv\b|zu\b)|: ?[-–—]/iu;

type Span = [number, number | "+"];
/** Mo–Su, then public holidays; undefined: nothing said. */
type Week = Array<Span[] | undefined>;

const dayOf = (word: string): number => {
  const w = word
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^einschl(ie(ß|ss)lich|\.)?\s*/, "");
  return DAY_WORDS.find(([re]) => new RegExp(`^(?:${re})$`, "iu").test(w))?.[1] ?? -1;
};

function minutes(h: string | undefined, m: string | undefined, m2: string | undefined) {
  return Number(h) * 60 + Number(m ?? m2 ?? 0);
}

function times(text: string): number[] {
  const out: number[] = [];
  const re = new RegExp(TIME, "giu");
  const halves: Array<"am" | "pm" | undefined> = [];
  for (const m of text.matchAll(re)) {
    let t = minutes(m[1], m[2], m[3]);
    const half = /pm/i.test(m[0]) ? "pm" : /am/i.test(m[0]) ? "am" : undefined;
    if (half === "pm" && t < 720) t += 720;
    if (half === "am" && t >= 720) t -= 720;
    out.push(t);
    halves.push(half);
  }
  const [a, b] = out;
  if (a !== undefined && b !== undefined) {
    // "5-11pm" begins in the afternoon, too, and "9am-5" ends there
    if (!halves[0] && halves[1] === "pm" && a < 720 && a + 720 < b) out[0] = a + 720;
    if (halves[0] === "am" && !halves[1] && b <= a) out[1] = b + 720;
  }
  return out;
}

interface Block {
  open: Week;
  kitchen: Week;
  text: string;
}

/**
 * Reads one block of lines; undefined if something in it doesn't fit a weekly table, "unclear" if
 * it is one with an exception that we can't place: then no other table of the page is sure either.
 */
export function readBlock(lines: string[], read = ""): Block | "unclear" | undefined {
  const open: Week = Array(8).fill(undefined);
  const kitchen: Week = Array(8).fill(undefined);
  /** With how many others a day got its hours. */
  const together: number[] = Array(8).fill(0);
  let days: number[] = [];
  let joined = false;
  let timed = false;
  let inKitchen = false;
  let kitchenAbove = false;
  let any = false;
  let rows = 0;
  const used: string[] = [];
  let misses = 0;
  /** Something stood between the last times and these: "Weinstube", and then its own table. */
  let apart = false;
  /** What was read last is that these days are closed. */
  let shut = false;
  table: for (const [at, written] of lines.entries()) {
    // ("ab 1. Januar 2026" isn't "from one o'clock")
    const line = byNow(written, read).replace(COLD, "").replace(APART, "$1.");
    const hasTokens = [...line.matchAll(TOKENS)].filter((m) => !m.groups?.and);
    const rest = line.replace(TOKENS, "").replace(/[^\p{L}\d]+/gu, "");
    if (!hasTokens.length || rest.length > 45) {
      // a line in between ("Restaurant", "durchgehend"); two of them end the table
      if (any && (++misses > 1 || rest.length > 45)) break;
      continue;
    }
    if (OTHER.test(line) && !/k[üu]che/i.test(line)) {
      if (any) break;
      continue;
    }
    if (TODAY.test(line) && !hasTokens.some((m) => m.groups?.from || m.groups?.day)) {
      if (any) break;
      continue;
    }
    if (ONCE.test(line)) {
      // ("Dieses Wochenende mit Live-Musik" says nothing about the hours)
      const next = lines[at + 1];
      if (saysWhen(line) || (saysWhen(next) && !saysDay(next))) return "unclear";
      if (any && ++misses > 1) break;
      continue;
    }
    if (
      EXCEPT.test(line) ||
      NOT_WEEKLY.test(line) ||
      DAY_HALF.test(line) ||
      (WORKDAYS.test(line) &&
        /\d/.test(line) &&
        !hasTokens.some((m) => m.groups?.from || m.groups?.day))
    )
      return "unclear";
    apart ||= misses > 0;
    misses = 0;
    // "Küchenzeiten:" stands above its times
    inKitchen = kitchenAbove;
    // (but "Regionale Küche mit internationalen Einflüssen" is about what one gets)
    const besides = line.replace(/\p{L}*k[üu]che\p{L}*/giu, "").match(/\p{L}+/gu) ?? [];
    kitchenAbove = /k[üu]che/i.test(line) && !/\d/.test(line) && besides.length < 3;
    let afterAnd = false;
    const hasDay = hasTokens.some(({ groups: g }) =>
      [g?.from, g?.day, g?.daily, g?.weekdays, g?.weekend].some(Boolean),
    );
    // the kitchen's times under a whole table are for every day of it
    if (!hasDay && rows > 1 && /k[üu]che/i.test(`${used.at(-1)} ${line}`) && !kitchen.some(Boolean))
      days = open.flatMap((spans, d) => (spans?.length ? [d] : []));
    /** ... with times that we could read. */
    let hasTimes = false;
    let end = 0;
    /** Words since the last day named: "nach Vereinbarung". */
    let spoke = false;
    for (const m of line.matchAll(TOKENS)) {
      const g = m.groups ?? {};
      // ("Montag nach Vereinbarung, Dienstag 9-17 Uhr": the comma doesn't join the two days)
      const words = SPOKEN.test(line.slice(end, m.index));
      const end0 = end;
      end = m.index + m[0].length;
      // ("Montag: - Freitag: 9-17 Uhr": from Monday, or not on Mondays?)
      const dash = /^\s*:\s*[-–—]\s*$/.test(line.slice(end0, m.index));
      if (dash && g.day && days.length && !timed && dayOf(g.day) !== ((days.at(-1) ?? 0) + 1) % 7)
        return undefined;
      spoke ||= words;
      if (g.and) {
        afterAnd = !words;
        continue;
      }
      // days one below the other without times: their times are elsewhere (a picture, a column)
      const isDay = g.daily || g.from || g.day || g.weekdays || g.weekend;
      if (m.index === 0 && isDay && days.length && !timed && !joined) return undefined;
      if (isDay || g.holiday) shut = false;
      const add = (list: number[]) => {
        // new days after times start a new row; "Mo & Di" and a day alone on its line add up
        // (and "Mo Di Do 9-18 Uhr", but not "Montag nach Vereinbarung Dienstag 9-17 Uhr"
        // or "Täglich: Montag bis Freitag 11-14 Uhr, …")
        if (
          timed ||
          (!joined && !afterAnd && days.length && !lineStart && (spoke || days.length === 7))
        )
          days = [];
        days = timed ? list : [...new Set([...days, ...list])];
        timed = false;
        joined = false;
        spoke = false;
      };
      const lineStart = m.index === 0;
      if (g.daily) add([0, 1, 2, 3, 4, 5, 6]);
      else if (g.weekdays) add([0, 1, 2, 3, 4]);
      else if (g.weekend) add([5, 6]);
      else if (g.from && g.to) {
        const a = dayOf(g.from);
        const b = dayOf(g.to);
        if (a < 0 || b < 0) return undefined;
        const list: number[] = [];
        for (let d = a; ; d = (d + 1) % 7) {
          list.push(d);
          if (d === b) break;
        }
        add(list);
      } else if (g.day) {
        const d = dayOf(g.day);
        if (d < 0) return undefined;
        add([d]);
      } else if (g.holiday) add([7]);
      else if (g.kitchen) inKitchen = true;
      else {
        // (that a kitchen cooks until nine is said of every day it is open)
        // the times behind "Montag Ruhetag" are the other days'
        // (but "Küche 11:30-21:30 Uhr" below it is about the days above)
        if (shut && !g.off && (!inKitchen || days.every((d) => !open[d]?.length))) {
          if (!ELSE.test(line)) break table;
          days = [0, 1, 2, 3, 4, 5, 6].filter((d) => !open[d]);
          timed = false;
        }
        shut = !!g.off && !inKitchen;
        const target = days.length ? days : inKitchen && !any ? [0, 1, 2, 3, 4, 5, 6] : [];
        if (!target.length) return undefined;
        const week = inKitchen ? kitchen : open;
        let span: Span[] | undefined;
        if (g.off && HALF.test(line)) {
          // "9-12 Uhr, nachmittags geschlossen" says it already; else we'd have to know when
          if (timed) continue;
          return "unclear";
        }
        if (g.off) span = [];
        else {
          const [a, b] = times(m[0].replace(/^(von|from|ab|vanaf|dès)\s+/i, ""));
          if (g.range && a !== undefined && b !== undefined) {
            if (a === b) return undefined;
            // "9 to 5" ends in the afternoon, and nobody is open for twenty hours
            const bare = !/[:.h]\s?\d|uhr|\d\s*(h|u|am|pm)(?!\p{L})/iu.test(m[0]);
            if (b <= a && ((bare && a < 720) || b + 1440 - a > 19 * 60)) return undefined;
            span = [[a, b <= a ? b + 1440 : b]];
          } else if (g.open && a !== undefined) span = [[a, "+"]];
          else if (g.until && inKitchen && a !== undefined) {
            // "Küche bis 21 Uhr": from when the place opens
            for (const d of target) {
              const from = open[d]?.[0]?.[0];
              if (from !== undefined && from < a) kitchen[d] = [[from, a]];
            }
            used.push(written);
            hasTimes = true;
            continue;
          } else if (g.until && a !== undefined) {
            // "Freitag und Samstag bis 1 Uhr": from the same time as the other days
            const from = open.findLast((spans) => spans?.length)?.[0]?.[0];
            if (from === undefined || timed) continue;
            // ("Täglich 10-22 Uhr", then "Sonntag bis 20 Uhr")
            if (days.some((d) => open[d])) return "unclear";
            span = [[from, a <= from ? a + 1440 : a]];
          } else continue;
        }
        // a day with these times already: a second table (another area, another season); lunch
        // for Tuesday to Friday and dinner for Tuesday to Saturday are one
        const again = !timed && target.some((d) => overlap(week[d], span));
        // ("Täglich 10-22 Uhr", then "Dienstag Ruhetag": the one day is the exception)
        const except =
          again && g.off && target.every((d) => week[d]?.length && (together[d] ?? 0) > 1);
        // ("Täglich 11-23 Uhr", then "Montag 17-23 Uhr": which of them holds on Mondays?)
        const fewer = target.every((d) => (together[d] ?? 0) > target.length);
        if (again && !except && !apart && fewer) return "unclear";
        if (again && !except) break table;
        if (!timed) for (const d of target) together[d] = target.length;
        for (const d of target) {
          const old = week[d];
          week[d] = span?.length && old?.length ? [...old, ...span] : span;
        }
        any = true;
        hasTimes = true;
        apart = false;
        if (!timed) rows++;
        timed = true;
      }
      afterAnd = false;
    }
    // "Mo-Fr von 7 Uhr morgens bis 18 Uhr", "Mo-Fr 24 Stunden": its days aren't the next line's
    if (hasDay && !hasTimes && IN_WORDS.test(line)) {
      if (!DATED.test(line) && !days.every((d) => open[d])) return "unclear";
      // "Neueröffnung am Mittwoch, den 07.01.2026" is news
      if (any) break;
      days = [];
      continue;
    }
    // "Dienstags bis samstags für Sie geöffnet", and then the table
    if (hasDay && !hasTimes && !any && HEADING.test(line) && saysDay(lines[at + 1])) {
      days = [];
      continue;
    }
    // "Montag und", then "Dienstag" on the next line
    // (a table of columns: "Mo Di Mi", and three times below)
    const ranges = [...(lines[at + 1] ?? "").matchAll(TOKENS)].filter((m) => m.groups?.range);
    // (but "Freitag und Samstag" and "11:30-14 Uhr und 17-23 Uhr" are one)
    const heads = [...line.matchAll(TOKENS)];
    const columns = heads.some((m) => m.groups?.and && !/^\s*[,|/]?\s*$/.test(m[0]))
      ? 0
      : heads.filter((m) => m.groups?.day).length;
    if (!hasTimes && columns > 1 && columns === ranges.length && !saysDay(lines[at + 1]))
      return undefined;
    joined = afterAnd && !/\p{L}{3}/u.test(line.slice(end));
    used.push(written);
  }
  return any ? { open, kitchen, text: used.join(" · ") } : undefined;
}

const overlap = (old: Span[] | undefined, more: Span[]) =>
  old !== undefined &&
  (!old.length ||
    !more.length ||
    old.some(([a, b]) =>
      more.some(([c, d]) => c < (b === "+" ? 1440 : b) && a < (d === "+" ? 1440 : d)),
    ));

const clock = (t: number) =>
  `${String(Math.floor(t / 60) % 24).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;

/** The week as OSM writes it: "Tu-Fr 11:30-14:00,17:00-22:00; Sa 17:00-22:00; Su off". */
export function toOsm(week: Week): string | undefined {
  const text = week.map((spans) =>
    spans === undefined
      ? undefined
      : spans.length
        ? [...spans]
            .sort((a, b) => a[0] - b[0])
            .map(([a, b]) =>
              b === "+" ? `${clock(a)}+` : `${clock(a)}-${b === 1440 ? "24:00" : clock(b)}`,
            )
            .join(",")
        : "off",
  );
  const rules: string[] = [];
  for (let d = 0; d < 7; d++) {
    const t = text[d];
    if (t === undefined) continue;
    let e = d;
    while (e < 6 && text[e + 1] === t) e++;
    rules.push(`${e > d ? `${DAYS[d]}-${DAYS[e]}` : DAYS[d]} ${t}`);
    d = e;
  }
  if (!rules.length) return undefined;
  if (text[7] !== undefined) rules.push(`PH ${text[7]}`);
  return rules.join("; ");
}

/** Plausible for a place people go to: not 1.5 hours a week, no overlapping spans. */
function sane(week: Week): boolean {
  let total = 0;
  for (const spans of week.slice(0, 7)) {
    const sorted = [...(spans ?? [])].sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < sorted.length; i++) {
      const [a, b] = sorted[i] as Span;
      const end = b === "+" ? a + 180 : b;
      const next = sorted[i + 1];
      if (next && next[0] < end) return false;
      total += end - a;
    }
  }
  return total >= 4 * 60;
}

/** A page's hours when it has an exception we can't place: no other page's are sure, either. */
export const UNCLEAR = "";

export function extractHours(doc: Doc): Fact[] {
  const lines = doc.text.split("\n");
  const base = { url: doc.url, seen: doc.fetchedAt.slice(0, 10) };
  const read = base.seen;
  const found: Block[] = [];
  let unclear = false;
  let kitchenOnly: { value: string; text: string } | undefined;
  lines.forEach((line, i) => {
    if (!HEADING.test(line) || line.length > 160) return;
    const around = byNow(lines.slice(Math.max(0, i - 1), i + 2).join(" "), read);
    if (
      SPECIAL.test(around) ||
      SEASON.test(around) ||
      (OTHER.test(line) && !/k[üu]che/i.test(line))
    )
      return;
    const block = readBlock(lines.slice(i, i + 24), read);
    if (block === "unclear") unclear = true;
    if (!block || block === "unclear") return;
    // (the months may stand in a line of their own, above a table or between two)
    const end = lines.findIndex((l, k) => k >= i && block.text.endsWith(l));
    const table = byNow(lines.slice(i, end + 2).join("\n"), read);
    if (SEASON.test(table) || NOT_WEEKLY.test(table)) return;
    if (
      /k[üu]chenzeiten|warme k[üu]che/i.test(line) &&
      !/\d/.test(line) &&
      !/[öo]ffnung/i.test(line)
    ) {
      // (two tables below it, and none says that it is about something else)
      if (block.kitchen.some(Boolean)) return;
      const value = sane(block.open) ? toOsm(block.open) : undefined;
      if (value) kitchenOnly ??= { value, text: block.text };
      return;
    }
    if (SPECIAL.test(byNow(block.text, read)) || !sane(block.open)) return;
    found.push(block);
  });
  // the fullest table of the page; a second one that says something else makes both doubtful
  const score = (b: Block) => b.open.filter(Boolean).length;
  const best = [...found].sort((a, b) => score(b) - score(a))[0];
  const out: Fact[] = [];
  if (unclear) out.push({ type: "hours", value: UNCLEAR, quote: "", ...base });
  else if (best) {
    const value = toOsm(best.open);
    const other = found.some((b) => score(b) === score(best) && toOsm(b.open) !== value);
    if (value && !other) {
      out.push({ type: "hours", value, quote: quote(best.text), ...base });
      const k = toOsm(best.kitchen);
      if (k) {
        const at = best.text.search(/k[üu]che|kitchen/i);
        out.push({ type: "kitchen", value: k, quote: quote(best.text, at, at + 40), ...base });
      }
    }
  }
  if (kitchenOnly && !out.some((f) => f.type === "kitchen"))
    out.push({
      type: "kitchen",
      value: kitchenOnly.value,
      quote: quote(kitchenOnly.text),
      ...base,
    });
  return out;
}

/**
 * On which days a page promises live music. Only a few plain forms count, with the days right beside
 * the music: "Jeden Freitag Live-Musik", "live music on Fridays from 8 pm", "Fri & Sat: live music".
 * In "Pub quiz on Tuesdays and live music on Fridays" Tuesday belongs to the quiz, and "Friday 13
 * March", "every other Friday" and "some Fridays" are no promise for this one. Pure.
 */

const DAYS = [
  ...["montag|monday|mon|maandag|lundi", "dienstag|tuesday|tues?|dinsdag|mardi"],
  ...["mittwoch|wednesday|wed|woensdag|mercredi", "donnerstag|thursday|thurs?|donderdag|jeudi"],
  ...["freitag|friday|fri|vrijdag|vendredi", "samstag|sonnabend|saturday|sat|zaterdag|samedi"],
  "sonntag|sunday|sun|zondag|dimanche",
];
const DAY = `(?:${DAYS.join("|")})(?:s|(?:abend|nacht|avond)s?| (?:evening|night|soir)s?)?(?!\\p{L})`;
const WEEKEND = "(?:wochenenden?|weekends?|week-ends?)(?!\\p{L})";
const TO = "\\s*(?:-|–|bis|to|until|till|t/m|tot|à|au)\\s*";
const AND = "\\s*(?:,|&|\\+|/|,?\\s(?:und|and|et|en|sowie))\\s*(?:(?:am|on|op|le) )?";
const EVERY =
  "(?:täglich|allabendlich|jeden (?:tag|abend)|every (?:day|night|evening)|nightly|daily|dagelijks|elke (?:dag|avond)|tous les (?:jours|soirs))(?!\\p{L})";
const DAY_LIST = `(?:${DAY}|${WEEKEND})(?:(?:${TO}|${AND})(?:${DAY}|${WEEKEND}))*`;
/** "jeden Freitag" is a promise anywhere, "Freitag" where a part of the sentence begins. */
const EACH = "(?:immer|jeden|jedes|every|each|elke|iedere|chaque|tous les)\\s+";
const ON = "(?:am|on|at|on the|at the|op|in het|le|les|immer|always)\\s+";
const CLOCK = "\\d{1,2}(?:[.:h]\\d\\d)?\\s?(?:uhr|uur|h|am|pm|p\\.m\\.)?";
const HOURS = `(?:ab|von|um|from|at|vanaf|van|dès|à partir de|à|de)?\\s*(?<h>${CLOCK})(?:\\s*(?:-|–|bis|to|until|tot|à)\\s*(?<e>${CLOCK}))?`;
const MUSIC =
  "(?:live[- ]?(?:musik|music|muziek|bands?|konzerte?|concerts?|jazz|acts?|sessions?)|(?:musique|concerts?|konzerte?|jazz)[- ]live|(?:jazz[- ])?jam(?:[- ]sessions?)?)(?!\\p{L})";
const IS = "(?:gibt es|gibt's|ist|is|haben wir|spielt eine|there is|we have|mit|with|avec|met)";

const named = (n: string) =>
  `(?:(?<each${n}>${EACH})(?:am\\s+)?|(?<on${n}>${ON})?)(?<days${n}>${EVERY}|${DAY_LIST})`;
/** "Freitags ab 20 Uhr: Live-Musik" */
const BEFORE = new RegExp(
  `(?<front>^|.*?\\P{L})${named("")}(?:\\s+${HOURS})?\\s*(?:[:–-]\\s*|${IS}\\s+)?${MUSIC}(?<rest>.*)$`,
  "iu",
);
/** "Live-Musik (jeden Freitag ab 20 Uhr)" */
const BEHIND = new RegExp(
  `(?<!\\p{L})${MUSIC}\\s*(?:[,:(–-]\\s*|${IS}\\s+)?${named("")}(?<rest>.*)$`,
  "iu",
);
/** What may follow the days: the end, a time, or another part of the sentence. */
const ENDS = new RegExp(
  `^\\s*(?:$|[.,;:!)|·•–-]|(?:und|and|et|en|mit|with|avec|met|in|im|at|bei|au|bij)(?!\\p{L})|${HOURS}(?!\\d))`,
  "iu",
);
const BEGINS = /(?:^|[.,;:!(|·•]|(?:^|\s)(?:und|and|et|en|[–-]))\s*$/iu;
const ALMOST =
  /(?<!\p{L})(fast|nahezu|nicht|nie|beinahe|almost|nearly|not|never|bijna|niet|presque|pas|außer|ausser|except|behalve|sauf)\s*$/iu;

/** Not every week, not any more, or on one date only. */
const NOT_WEEKLY =
  /(?<!\p{L})(jan|januar[yi]?|janvier|feb|februar[yi]?|février|m[äa]rz|march|maart|mars|apr|april|avril|mai|may|mei|jun[ei]?|juin|jul[iy]?|juillet|aug|august|augustus|août|sept?|septemb(er|re)|o[ck]t|o[ck]tob(er|re)|nov|novemb(er|re)|de[cz]|de[cz]emb(er|re)|décembre|monats?|months?|monthly|monatlich|maand|mois|(im|in|en|de|the) (sommer|winter|frühling|herbst|summer|spring|autumn|zomer|été|hiver|saison)|sommers|gelegentlich|manchmal|teilweise|ab und zu|hin und wieder|unregelmäßig|oft|häufig|meist(ens)?|occasional(ly)?|sometimes|often|usually|some|selected|ausgewählte[nr]?|soms|vaak|parfois|souvent|außer|ausser|except|behalve|sauf|kein(e|en)?|no|geen|nicht|not|pas|leider|hatten|waren|gab|had|were|zweiwöchentlich|alle (zwei|drei|vier|\d)|every (other|second|\d)|\d+(st|nd|rd|th))(?!\p{L})|(?<!\d)(0?[1-9]|[12]\d|3[01])[./]\s?(0?[1-9]|1[0-2])(\.|\/|(?!\d|\s?(uhr|uur|h)))(?!\d\d\s?(uhr|uur|h))|(?<!\d)20\d\d(?!\d)|\d\.\s?(mon|diens|mitt|donn|frei|sams|sonn)/iu;

function daysOf(said: string): Set<number> {
  const out = new Set<number>();
  if (new RegExp(EVERY, "iu").test(said)) return new Set([0, 1, 2, 3, 4, 5, 6]);
  const each = new RegExp(`(?<!\\p{L})(?:${DAYS.map((d) => `(${d})`).join("|")})`, "giu");
  const all = [...said.matchAll(each)].map((m) => ({
    day: m.slice(1).findIndex(Boolean),
    at: m.index,
  }));
  const range = new RegExp(`(?:^\\p{L}+(?: (?:evening|night|soir)s?)?)${TO}$`, "iu");
  for (const [i, { day, at }] of all.entries()) {
    out.add(day);
    const next = all[i + 1];
    if (!next || !range.test(said.slice(at, next.at))) continue;
    for (let d = day; d !== next.day; d = (d + 1) % 7) out.add(d);
  }
  if (new RegExp(WEEKEND, "iu").test(said)) for (const d of [5, 6]) out.add(d);
  return out;
}

const hourOf = (clock: string, evening = false) => {
  const h = Number.parseInt(clock, 10);
  return /p/i.test(clock) || evening ? (h % 12) + 12 : h;
};
/** "tonight" is asked before it begins, and nobody plays longer than five hours. */
function isThen(at: string, from?: string, to?: string): boolean {
  if (!from) return true;
  const asked = Number.parseInt(at, 10);
  const begins = hourOf(from, !!to && /p/i.test(to) && !/a/i.test(from));
  let ends = to ? hourOf(to) : begins + 5;
  if (ends <= begins) ends += 24;
  return asked >= begins - 3 && asked < ends;
}

/** Whether `quote` promises live music on one of these days (0 = Monday), at "20:00". */
export function isMusicOn(quote: string, days: number[], at?: string): boolean {
  if (quote.length > 400 || NOT_WEEKLY.test(quote)) return false;
  const said = (groups: Record<string, string | undefined> | undefined, front?: string) => {
    if (!groups?.days) return false;
    if (front !== undefined && ALMOST.test(front)) return false;
    if (front !== undefined && !groups.each && !BEGINS.test(front)) return false;
    return (
      days.some((d) => daysOf(groups.days as string).has(d)) &&
      (!at || isThen(at, groups.h, groups.e))
    );
  };
  // (every part of a sentence that has the words, as they may come twice)
  for (const m of quote.matchAll(new RegExp(MUSIC, "giu"))) {
    const before = BEFORE.exec(quote.slice(0, m.index + m[0].length));
    if (before) {
      const later = new RegExp(`^\\s*[(,]?\\s*${HOURS}(?!\\d)`, "iu").exec(
        quote.slice(m.index + m[0].length),
      );
      const time = before.groups?.h ? before.groups : { ...before.groups, ...later?.groups };
      if (said({ ...before.groups, ...time }, before.groups?.front)) return true;
    }
    const behind = BEHIND.exec(quote.slice(m.index));
    const rest = behind?.groups?.rest ?? "";
    if (behind?.index === 0 && ENDS.test(rest)) {
      const time = new RegExp(`^\\s*${HOURS}(?!\\d)`, "iu").exec(rest)?.groups;
      if (said({ ...behind.groups, ...time })) return true;
    }
  }
  return false;
}

/**
 * The hours of a question. A bare "8 Uhr" is eight in the morning unless the words right beside it
 * say otherwise ("heute Abend um 8 Uhr"). What isn't sure is handed back as not understood. Pure.
 */

import { IDEALLY as WORDS } from "./words.ts";

const IDEALLY = WORDS.replaceAll(" ", "\\P{L}+");
const IDEALLY_BEFORE = new RegExp(`(?<!\\p{L})(?:${IDEALLY})(?:\\P{L}+\\p{L}+){0,2}\\P{L}*$`, "iu");
const IDEALLY_AFTER = new RegExp(`^\\P{L}*(?:${IDEALLY})(?!\\p{L})\\P{L}*$`, "iu");
/** "ideally under €15", "unter 15 Euro, wenn möglich" (at the end: else it is about what follows). */
export const ideally = (before: string, after: string) =>
  IDEALLY_BEFORE.test(before) || IDEALLY_AFTER.test(after) ? { optional: true } : {};

export interface TakenClock {
  /** The question without its hours. */
  rest: string;
  at?: string;
  until?: string;
  /** "ideally at eight" */
  optional?: boolean;
  /** Where in the question the hours stand that were understood. */
  said: Array<{ index: number; text: string; as: "at" | "until" }>;
  /** Hours nobody can place: a second one, or an eight that an evening elsewhere may mean. */
  unsure: string[];
}

const CLOCK =
  /(?<![\d.,€])([01]?\d|2[0-4])(?:[:.h]([0-5]\d))?\s*(uhr|h\b|o'?clock|uur|heures?|am\b|pm\b|a\.m\.|p\.m\.)|(?<![\d.,€])([01]?\d|2[0-4]):([0-5]\d)/giu;
/** An hour without a unit is one only beside a part of the day. */
const BARE =
  /(?<=(?<!\p{L})(?:um|gegen|ab|bis|at|around|until|om|rond|tot|à|vers)\s+)(1[0-2]|[1-9])(?![\d:.,]*\d)(?!\s*(?:€|eur|\p{L}*personen|people|leute|kinder|min|km|m\b))/iu;
const UNTIL = /(bis|until|till|tot|jusqu'à|jusque)\s*$/i;
const FILLER =
  /(um|gegen|ab|nach|von|at|around|after|from|om|rond|na|van|vanaf|de|à|après|vers|so um|noch um)\s*$/i;
/** "7:00 to 9:30" */
const TO = /^\s*(?:to|und|and|en|et|à|-|–)\s*$/i;

type Part = "morning" | "afternoon" | "evening" | "night";
const PARTS: Record<Part, string> = {
  morning: "morgens|früh|vormittags?|morning|ochtends?|matin",
  afternoon:
    "nachmittags?|mittags?|mittagessen|mittagstisch|afternoon|lunch|namiddags?|middags?|après[ -]midi|midi|(?<!petit[ -])déjeuner",
  // (the English night begins with the evening)
  evening:
    "abends?|abendessen|abendbrot|evening|tonight|night|dinner|avonds?|vanavond|avondeten|soirs?|dîner",
  night: "nachts?|nuits?",
};
const DAY =
  "(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|sonnabend|(?:maan|dins|woens|donder|vrij|zater|zon)dag";
const PART = (Object.keys(PARTS) as Part[]).map((part) => `(?<${part}>${PARTS[part]})`).join("|");
/** "Abend", "Samstagabend", but not "Feierabend" */
const WORD = `(?<!\\p{L})(?:${DAY})?(?:${PART})(?!\\p{L})`;
const ANY = new RegExp(WORD, "giu");
/** "8 Uhr abends", "8:00 on Saturday evening", "8h du soir" */
const BEHIND = new RegExp(
  `^[\\s(]*(?:(?:heute|today|this|on|in the|at|am|in der|['’]?s|du|de la|ce|la|le|\\p{L}+(?:tag|day|dag|di))\\s+){0,2}${WORD}`,
  "iu",
);
/** Between "heute Abend" and "um 8": nothing, or where it is. */
const NOTHING = /^[\s,(:]*$/;
/** "heute Abend draußen um 8": a few words more, but none that brings an hour of its own. */
const FEW_WORDS =
  /^(?:\s+(?!(?:frühstück\p{L}*|breakfast|brunch|petit|ontbijt\p{L}*|und|and|en|et|dann|then|dan|daarna|puis|ensuite|danach|nach|after|après|na|vor|before|voor|avant|oder|or|ou|of|nicht|not|niet|pas|morgen|tomorrow|demain|\p{L}+(?:tag|day|dag|di))(?!\p{L}))[\p{L}'’-]+){1,4}\s*$/iu;
const WHERE =
  /^\s+(?:in|bei|near|à|am|im|nahe|around|rond|bij)\s+(?:(?:der|dem|den|the|de|het|la|le)\s+)?(?:\p{L}[\p{L}'’-]*|\p{Lu}[\p{L}'’-]*(?:\s\p{Lu}[\p{L}'’-]*){1,2})[\s,]*$/u;

/** Something late is spoken of, also in "Heiligabend". */
const LATE =
  /abend|nacht(?!isch|smarkt)|avond|evening|night(?!club)|soir|nuit|dinner|dîner|(?<!vor)mittag|middag|afternoon|lunch|midi|(?<!petit[ -])déjeuner/iu;
const LATE_DINER = /(?<!\p{L})diner (?:om|morgen|vandaag|op)(?!\p{L})/iu;
const BREAKFAST = /^\P{L}*(?:frühstück|breakfast|brunch|petit|ontbijt)/iu;
/** "Samstag" behind it makes it the German "am". */
const GERMAN_AM =
  /^\s+(?:\p{L}*(?:tag|abend|morgen|nacht|mittag)|mittwoch|wochenende)(?!\p{L})|^\s+(?!(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|[A-Z]+(?!\p{L}))\p{Lu}/u;
/** "Kinder ab 3" is an age. */
const AGE = /(?:kind(?:er[nes]*)?|kids?|children|kinderen|enfants?|bab(?:y|ys|ies))\s*$/i;

const partOf = (m: RegExpMatchArray): Part | undefined =>
  (Object.keys(PARTS) as Part[]).find((part) => m.groups?.[part]);

/** The part of the day an hour's own words name: the ones behind it say it best. */
function partBeside(before: string, after: string): Part | undefined {
  const behind = BEHIND.exec(after);
  if (behind) return partOf(behind);
  const last = [...before.matchAll(ANY)].at(-1);
  const gap = last && before.slice(last.index + last[0].length);
  return last && gap !== undefined && (NOTHING.test(gap) || WHERE.test(gap) || FEW_WORDS.test(gap))
    ? partOf(last)
    : undefined;
}

/** The hour on a 24 hour clock; undefined if nobody can say. */
function startHour(h: number, part: Part): number | undefined {
  const later = h === 12 ? 0 : h + 12;
  switch (part) {
    case "morning":
      return h === 12 ? undefined : h;
    case "afternoon":
      return h >= 10 ? h : h <= 6 ? h + 12 : undefined;
    case "evening":
      return h >= 5 ? later : h <= 3 ? h : undefined;
    case "night":
      return h <= 5 ? h : h >= 8 ? later : undefined;
  }
}
function endHour(h: number, part: Part): number | undefined {
  if (part === "evening") return h <= 6 ? h : h === 12 ? 0 : h + 12;
  if (part === "night") return h <= 9 ? h : h === 12 ? 0 : undefined;
  // "vormittags bis 1 Uhr"
  if (part === "morning") return h <= 4 ? h + 12 : h;
  return startHour(h, part);
}

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

/** `before`: the hour the talk was about, for "and at nine?". */
export function takeClock(text: string, talked?: string): TakenClock {
  const out: TakenClock = { rest: text, said: [], unsure: [] };
  const words = [...text.matchAll(ANY)];
  const all = [...text.matchAll(CLOCK)];
  const bare = BARE.exec(text);
  if (!all.length && bare && words.length) all.push(bare as unknown as RegExpExecArray);
  // (some other hour of the question is late: a bare eight may be too)
  const late = LATE.test(text) || LATE_DINER.test(text) || (talked ?? "") >= "17:00";
  let end = 0;
  for (const m of all) {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    const lead = UNTIL.exec(before) ?? FILLER.exec(before);
    const until = UNTIL.test(before) || (!!out.at && TO.test(before.slice(end)));
    const part = partBeside(before.slice(0, lead?.index), after);
    const typed = Number(m[1] ?? m[4]);
    let unit = (m[3] ?? "").toLowerCase().replace(/\./g, "");
    if (/^[ap]m$/.test(unit) && (typed > 12 || (m[3] === "am" && GERMAN_AM.test(after)))) unit = "";
    if (!unit && !m[2] && !m[4] && (!lead || AGE.test(before.slice(0, lead.index)))) continue;
    const minute = m[2] ?? m[5] ?? "00";
    const clock = (h: number) => `${String(h % 24).padStart(2, "0")}:${minute}`;
    let h: number | undefined = typed;
    if (/^[ap]m$/.test(unit)) h = (typed % 12) + (unit === "pm" ? 12 : 0);
    else if (typed >= 1 && typed <= 12) {
      const from = until && out.at ? minutes(out.at) : undefined;
      if (from !== undefined && !part) {
        // "from 9:00 to 5:00", "von 22 Uhr bis 6 Uhr": the first one after the start
        const wait = (c: number) => (minutes(clock(c)) - from + 1440) % 1440 || 1440;
        h = wait(typed) <= wait(typed + 12) ? typed : typed + 12;
      } else if (BREAKFAST.test(after)) h = typed;
      else if (part) h = (until ? endHour : startHour)(typed, part);
      else if (late && typed < 12) h = undefined;
    }
    Object.assign(out, ideally(before, after));
    // (the German "am" stays)
    const taken = m[3] && !unit ? m[0].slice(0, -m[3].length) : m[0];
    out.rest = out.rest.replace(`${lead?.[0] ?? ""}${taken}`, " ");
    end = m.index + m[0].length;
    if (h === undefined || (until ? out.until : (out.at ?? out.until)))
      out.unsure.push(m[0].trim());
    else if (until) {
      out.until = clock(h);
      // "heute Nacht bis 8 Uhr (morgens)": tomorrow's eight, so the night is in it
      const night = [...before.matchAll(ANY)].some((w) => /evening|night/.test(partOf(w) ?? ""));
      if (!out.at && night && h >= 5 && h < 12) out.at = "23:00";
    } else {
      out.at = clock(h);
    }
    if (h !== undefined && !out.unsure.includes(m[0].trim()))
      out.said.push({ index: m.index, text: m[0].trim(), as: until ? "until" : "at" });
  }
  return out;
}

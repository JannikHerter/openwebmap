/**
 * The hours of a question. A bare "8 Uhr" is eight in the morning unless the words right beside it
 * say otherwise ("heute Abend um 8 Uhr"). What isn't sure is handed back as not understood. Pure.
 */

import { IDEALLY as WORDS } from "./words.ts";

const IDEALLY = WORDS.replaceAll(" ", "\\P{L}+");
/** In front of it, but "vegan if possible, under €15" is about the vegan. */
const LEADS = `(?:(?<=(?:^|[,;])\\s*)(?:${IDEALLY})\\s*,|(?<!\\p{L})(?:${IDEALLY}))(?!\\p{L})`;
const IDEALLY_BEFORE = new RegExp(`${LEADS}[^\\p{L},;]*(?:\\p{L}+[^\\p{L},;]+)*$`, "iu");
/** Behind it, and nothing that it could be about instead. */
// ("de préférence en terrasse": the French "en" joins nothing)
const ENDS =
  "(?!\\p{L})(?=\\P{L}*$|\\s*[,;.!?]|\\s+(?:und|and|et|(?<!(?:pr[ée]f[ée]rence|possible|id[ée]alement)\\s+)en)\\s)";
const IDEALLY_AFTER = new RegExp(
  `^(?:[^\\p{L},;]*(?:${IDEALLY})${ENDS}|\\P{L}*(?:${IDEALLY})\\P{L}*$)`,
  "iu",
);
/** "ideally under €15", "unter 15 Euro wenn möglich, vegan"; "€15, if possible vegan" isn't. */
export const ideally = (before: string, after: string) =>
  IDEALLY_BEFORE.test(before) || IDEALLY_AFTER.test(after) ? { optional: true } : {};

/** Stands where a price or hours were, so that "ideally until ten, vegan" isn't "ideally vegan". */
export const TAKEN = "\u0001";
const ITS_IDEALLY = new RegExp(
  `${LEADS}[^\\p{L},;${TAKEN}]*(?=${TAKEN})|(?<=${TAKEN}[^\\p{L},;]*)(?:${IDEALLY})${ENDS}|(?<=${TAKEN}\\P{L}*)(?:${IDEALLY})(?=\\P{L}*$)`,
  "giu",
);
/** The "ideally" of a price or of hours goes with them: it doesn't ease the wish next to it. */
export const withoutIts = (rest: string) => rest.replace(ITS_IDEALLY, " ");

export interface TakenClock {
  /** The question without its hours. */
  rest: string;
  at?: string;
  until?: string;
  /** "ideally at eight" */
  optional?: boolean;
  /** The end was taken as typed, without knowing: "10 Uhr", not "22 Uhr" or "10 pm". */
  vague?: boolean;
  /** "nach zehn noch offen": 22:00 in a restaurant, for a bakery nobody knows. */
  still?: string;
  /** Where in the question the hours stand that were understood. */
  said: Array<{ index: number; text: string; as: "at" | "until" }>;
  /** Hours nobody can place: a second one, or an eight that an evening elsewhere may mean. */
  unsure: string[];
}

const CLOCK =
  /(?<![\d.,€])([01]?\d|2[0-4])(?:[:.h]([0-5]\d))?\s*(uhr|h\b|o'?clock|uur|heures?|am\b|pm\b|a\.m\.|p\.m\.)|(?<![\d.,€])([01]?\d|2[0-4])[:h]([0-5]\d)(?!\d)/giu;
/** An hour without a unit is one only beside a part of the day. */
const BARE =
  /(?<=(?<!\p{L})(?:um|gegen|ab|bis|at|around|until|om|rond|tot|à|vers)\s+)(1[0-2]|[1-9])(?![\d:.,]*\d)(?!\s*(?:€|eur|\p{L}*personen|people|leute|kinder|min|km|m\b))/iu;
const UNTIL = /(bis|until|till|tot|jusqu'à|jusque)\s*$/i;
const FILLER =
  /([àa] partir d[e'’]|past|um|gegen|ab|nach|von|at|around|after|from|om|rond|na|van|vanaf|de|à|après|vers|dès|so um|noch um)\s*$/i;
/** "7:00 to 9:30" */
const TO = /^\s*(?:to|und|and|en|et|à|-|–)\s*$/i;

type Part = "morning" | "midday" | "afternoon" | "evening" | "dinner" | "night";
const PARTS: Record<Part, string> = {
  morning: "morgens|früh|vormittags?|morning|ochtends?|vanochtend|vanmorgen|matin",
  midday: "mittags?|mittagessen|mittagstisch|lunch|midi|(?<!petit[ -])déjeuner",
  afternoon: "nachmittags?|afternoon|namiddags?|middags?|vanmiddag|après[ -]midi",
  // (the English night begins with the evening)
  evening: "abends?|evening|tonight|night|avonds?|vanavond|soirs?",
  dinner: "abendessen|abendbrot|dinner|avondeten|dîner",
  night: "nachts?|vannacht|nuits?",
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
  /^(?:\s+(?!(?:frühstück\p{L}*|breakfast|brunch|petit|ontbijt\p{L}*|und|and|en|et|(?:mit|with|avec|met)(?!\s+(?:kind|kids|child|enfant|freund|friend|ami|vriend|famil|hund|dog))|dann|then|dan|daarna|puis|ensuite|danach|nach|after|après|na|vor|before|voor|avant|oder|or|ou|of|nicht|not|niet|pas|morgen|tomorrow|demain|\p{L}+(?:tag|day|dag|di))(?!\p{L}))[\p{L}'’-]+){1,4}\s*$/iu;
const WHERE =
  /^\s+(?:in|bei|near|à|am|im|nahe|around|rond|bij)\s+(?:(?:der|dem|den|the|de|het|la|le)\s+)?(?:\p{L}[\p{L}'’-]*|\p{Lu}[\p{L}'’-]*(?:\s\p{Lu}[\p{L}'’-]*){1,2})[\s,]*$/u;

/** Something late is spoken of, also in "Heiligabend". */
const LATE =
  /abend|nacht(?!isch|smarkt)|avond|evening|night(?!club)|soir|nuit|dinner|dîner|(?<!vor)mittag|middag|afternoon|lunch|midi|(?<!petit[ -])déjeuner/iu;
const LATE_DINER = /(?<!\p{L})diner (?:om|morgen|vandaag|op)(?!\p{L})/iu;
const BREAKFAST = /^\P{L}*(?:frühstück|breakfast|brunch|petit[ -]déj|ontbijt)/iu;
const BRUNCH = /frühstück|breakfast|brunch|petit[ -]déj|ontbijt/iu;
const FORENOON = /(?<!\p{L})vormittags?\s*$/iu;
/** "um 8 am Samstag", "um 8 am Bahnhof": the German "am". */
const GERMAN_AM = /^\s+(?:\p{L}*(?:tag|abend|morgen|nacht|mittag)|mittwoch|wochenende)(?!\p{L})/iu;
const CAPITAL = /^\s+\p{Lu}/u;
const GERMAN = /(?<!\p{L})(?:um|gegen|ab|bis|von|nach)\s*$/iu;
/** "à 1h30 de Nantes en train" says how far, not when. */
const TRIP =
  /^\s*(?:en (?:train|voiture|bus|car|avion|bateau|tram|métro|vélo)(?!\p{L})|(?:de (?:la |l['’])?|d['’]|du )(?=\p{Lu}|ici))/u;
/** "un lac à 2 heures": how far, unless something says that it is a time. */
const FRENCH_TIME =
  /ouvert|soir|matin|midi|nuit|d[îi]ner|déjeuner|demain|aujourd|\p{L}{3,}di(?!\p{L})/iu;
/** "à 1h de metz", "à 2h de bus" (but "2h du matin"): nobody asks for five hours that way. */
const FROM =
  /^\s*(?:(?:de|du|en)\s|d['’])(?!\s*(?:matin|soir|la nuit|l['’]apr|préf|pref|terrasse|ville|famille|semaine|centre|soirée))/iu;
export const isFar = (lead: string, h: number, text: string, after: string) =>
  /(^|\s)[àa]\s*$/iu.test(lead) &&
  (TRIP.test(after) || (h < 5 && (FROM.test(after) || !FRENCH_TIME.test(text))));
/** "Kinder ab 3", "kids until 6" is an age, "Gruppen ab 6" a number of people. */
export const AGE =
  /(?:kind(?:er[nes]*)?|kids?|children|kinderen|enfants?|bab(?:y|ys|ies)|gruppen?|groups?|groep(?:en)?|groupes?|part(?:y|ies)|personen|people|leuten?)\s*(?:ab|von|from|vanaf|van|dès|à partir de|bis|until|till|tot|jusqu['’]à)\s*$/i;
/** "dinner for around ten": o'clock, or people? */
export const FOR_MANY =
  /(?<!\p{L})(?:for|für|voor|pour)\s+(?:um|gegen|etwa|around|about|rond|vers)\s*$/iu;
/** With one of these a twelve may be midnight. */
const EVENING = /abend|nacht(?!isch|smarkt)|avond|evening|night(?!club)|soir|nuit|dinner|dîner/iu;
/** Where another thought begins; behind "danach" it is about another place. */
const CLAUSE =
  /([,;!?]|[.:](?=\s)|(?<!\p{L})(?:danach|dann|anschließend|then|afterwards|daarna|dan|puis|ensuite)(?!\p{L}))/iu;
const THEN = /^\p{L}/u;
const STILL_OPEN =
  /(?<!\p{L})(?:noch|nog|still|encore)(?!\p{L}).*(?<!\p{L})(?:auf|offen\p{L}*|geöffnet|open|ouvert\p{L}*|warm|essen|eat|food|eten|manger|serv\p{L}*)(?!\p{L})/iu;
/** "das nach zehn noch offen hat", "where can I still eat after ten?" */
const STILL = /(?<!\p{L})(?:noch|nog|still|encore)(?!\p{L})/iu;
/** "noch ein Café", "und noch ein Museum": another one. (But "wo ist noch ein Café offen?".) */
const ANOTHER =
  /(?:^\s*|(?<!\p{L})(?:und|and|en|et)\s+)(?:noch|nog|still|encore)\s+(?:ein\p{L}*|an?|another|een|une?|ins?|zum|zur)(?!\p{L})/iu;
/** "am besten noch mit Terrasse", "still with a terrace": one more wish, if it stands apart. */
const ONE_MORE =
  /(?<!\p{L})(?:noch|nog|still|encore)\s+(?:mit|with|met|avec|ein\p{L}*|an?|een|une?|ins?|zum|zur|to)(?!\p{L})/iu;
const ASKS =
  /(?<!\p{L})(?:wo|welche\p{L}*|gibt|where|which|is|are|waar|welke?|où|quels?|quelles?|y a)(?!\p{L})/iu;
/** Whether the question says it's late: "no" is about something else, "maybe" nobody knows. */
function isStill(before: string, after: string): "yes" | "maybe" | "no" {
  if (!/(?<!\p{L})(nach|na|after|past|après)\s*$/iu.test(before) || BRUNCH.test(before + after))
    return "no";
  const [front, back] = [before.split(CLAUSE), after.split(CLAUSE)];
  const own = `${front.at(-1)} ${back[0]}`;
  if (STILL.test(own)) return ANOTHER.test(own) ? "no" : "yes";
  // ("Restaurant nach 11 Uhr, danach noch ein Museum": that isn't about the restaurant. But
  // "after ten, where can we still eat?" is)
  const apart = [front, back].flatMap((parts) =>
    parts.filter((part, i) => STILL.test(part) && !THEN.test(parts[i - 1] ?? "")),
  );
  if (!apart.length) return "no";
  if (apart.some((part) => STILL_OPEN.test(part))) return "yes";
  // ("after ten, where is there still a restaurant?")
  return apart.every((part) => ONE_MORE.test(part) && !ASKS.test(part)) ? "no" : "maybe";
}
/** Nothing is open from nine until five the next morning. */
const LONG_MIN = 16 * 60;

const partOf = (m: Pick<RegExpMatchArray, "groups">): Part | undefined =>
  (Object.keys(PARTS) as Part[]).find((part) => m.groups?.[part]);

/** The part of the day an hour's own words name, in front of it. */
function partBefore(before: string): Part | undefined {
  const last = [...before.matchAll(ANY)].at(-1);
  const gap = last && before.slice(last.index + last[0].length);
  return last && gap !== undefined && (NOTHING.test(gap) || WHERE.test(gap) || FEW_WORDS.test(gap))
    ? partOf(last)
    : undefined;
}

/**
 * Which of the twelve hours are after noon, and which are as typed, for each part of the day; the
 * others nobody can say ("lunch from 6:30", "heute Abend um 4").
 */
const HOURS: Record<
  Part,
  { start: [later: number[], typed: number[]]; end: [number[], number[]] }
> = {
  morning: {
    start: [[], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
    end: [[], [5, 6, 7, 8, 9, 10, 11, 12]],
  },
  midday: {
    start: [
      [1, 2, 3],
      [11, 12],
    ],
    end: [
      [1, 2, 3, 4],
      [11, 12],
    ],
  },
  afternoon: { start: [[1, 2, 3, 4, 5, 6], [12]], end: [[1, 2, 3, 4, 5, 6, 7], [12]] },
  evening: {
    start: [
      [5, 6, 7, 8, 9, 10, 11, 12],
      [1, 2, 3],
    ],
    end: [
      [7, 8, 9, 10, 11, 12],
      [1, 2, 3, 4, 5, 6],
    ],
  },
  dinner: {
    start: [[5, 6, 7, 8, 9, 10], []],
    end: [
      [8, 9, 10, 11, 12],
      [1, 2],
    ],
  },
  night: {
    start: [
      [8, 9, 10, 11, 12],
      [1, 2, 3, 4, 5],
    ],
    end: [[12], [1, 2, 3, 4, 5, 6, 7, 8, 9]],
  },
};

/** The hour on a 24 hour clock; undefined if nobody can say. */
function hourOf(h: number, part: Part, until: boolean): number | undefined {
  const [later, typed] = HOURS[part][until ? "end" : "start"];
  // (twelve in the evening is midnight)
  if (later.includes(h)) return h === 12 ? 0 : h + 12;
  return typed.includes(h) ? h : undefined;
}

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

/** Nobody means from eight in the evening until one the next afternoon. */
export const tooLong = (from: string, until: string, most = LONG_MIN) =>
  ((minutes(until) - minutes(from) + 1440) % 1440 || 1440) > most;
/** An end in the next morning that is too far off; until midnight is still today. */
const farOff = (from: string, until: string) =>
  until !== "00:00" && until <= from && tooLong(from, until);
/** Whether an end can't belong to the hour a question before was about. */
export const wrongEnd = (from: string, { until, vague }: Pick<TakenClock, "until" | "vague">) =>
  !!until && (vague ? tooLong(from, until, 12 * 60) : farOff(from, until));

/** `talked`: the hour the question before was about, for "and at nine?". */
export function takeClock(text: string, talked?: string): TakenClock {
  const out: TakenClock = { rest: text, said: [], unsure: [] };
  const words = [...text.matchAll(ANY)];
  const all = [...text.matchAll(CLOCK)];
  const bare = BARE.exec(text);
  if (!all.length && bare && words.length) all.push(bare as unknown as RegExpExecArray);
  // (some other hour of the question is late: a bare eight may be too)
  const late = LATE.test(text) || LATE_DINER.test(text) || (talked ?? "") >= "12:00";
  let end = 0;
  for (const m of all) {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    const lead = UNTIL.exec(before) ?? FILLER.exec(before);
    const until = UNTIL.test(before) || (!!out.at && TO.test(before.slice(end)));
    const behind = partOf(BEHIND.exec(after) ?? { groups: {} });
    const front = behind ? undefined : partBefore(before.slice(0, lead?.index));
    const part = behind ?? front;
    const said = m[1] ?? m[4] ?? "";
    const typed = Number(said);
    let unit = (m[3] ?? "").toLowerCase().replace(/\./g, "");
    const german =
      m[3] === "am" && (GERMAN_AM.test(after) || (GERMAN.test(before) && CAPITAL.test(after)));
    if (/^[ap]m$/.test(unit) && (typed > 12 || german)) unit = "";
    if (!unit && !m[2] && !m[4] && (!lead || AGE.test(before))) continue;
    // ("à 20h30", but "1h30 de marche")
    if (/^\d+h\d/i.test(m[0]) && (!lead || TRIP.test(after))) continue;
    const minute = m[2] ?? m[5] ?? "00";
    const clock = (h: number) => `${String(h % 24).padStart(2, "0")}:${minute}`;
    let h: number | undefined = typed;
    const still = isStill(before, after);
    if (/^[ap]m$/.test(unit)) h = (typed % 12) + (unit === "pm" ? 12 : 0);
    else if (typed >= 1 && typed <= 12) {
      const from = until ? (out.at ?? talked) : undefined;
      const wait = (c: number) => (minutes(clock(c)) - minutes(from ?? "") + 1440) % 1440 || 1440;
      if (said.startsWith("0")) {
        // "11:00 - 01:00" is a 24 hour clock, unless a part of the day can't mean that: the one
        // beside it, or any other if there is none
        const parts = part ? [part] : words.map((w) => partOf(w) as Part);
        if (behind !== "morning" && parts.some((p) => hourOf(typed, p, until) !== typed))
          h = undefined;
        if (until && from === undefined && typed < 5 && BRUNCH.test(text)) h = undefined;
        if (!part && from !== undefined && clock(typed) <= from)
          if (wait(typed) > LONG_MIN || BRUNCH.test(text)) h = undefined;
      } else if (from !== undefined && !part) {
        // "from 9:00 to 5:00", "von 22 Uhr bis 6 Uhr": the first one after the start
        h = wait(typed) <= wait(typed + 12) ? typed : typed + 12;
      } else if (BREAKFAST.test(after))
        h = (part && part !== "morning") || typed < 5 ? undefined : typed;
      else if (!until && !part && typed > 4 && typed < 12 && still !== "no") {
        h = still === "yes" ? typed + 12 : undefined;
        if (!EVENING.test(text) && (talked ?? "") < "18:00") out.still = m[0].trim();
      }
      // "4 Uhr morgens", but "vormittags bis 1 Uhr"
      else if (behind === "morning") h = typed < 12 ? typed : undefined;
      else if (until && typed < 5 && FORENOON.test(before.slice(0, lead?.index))) h = typed + 12;
      else if (part) h = hourOf(typed, part, until);
      else if (
        typed === 12
          ? EVENING.test(text) || (talked ?? "") >= "18:00"
          : late || (until && BRUNCH.test(before)) || (typed < 5 && BRUNCH.test(text))
      )
        h = undefined;
    }
    Object.assign(out, ideally(before, after));
    if (/^h(eures?)?$/.test(unit) && isFar(before, typed, text, after)) h = undefined;
    if (!unit && !m[2] && !m[4] && FOR_MANY.test(before)) h = undefined;
    // "before 6 am": from when, nobody said
    if (/(?<!\p{L})(vor|before|voor|avant)\s*$/iu.test(before)) h = undefined;
    // "mit Hund bis 13 Uhr" after an evening: nobody means the whole next morning
    if (until && !out.at && talked && h !== undefined) if (farOff(talked, clock(h))) h = undefined;
    // "12:00 - 2:00 am Bahnhof" or "12:00 - 2:00 am Near Me"
    if (m[3] === "am" && !german && /[-–]\s*$/.test(before) && CAPITAL.test(after))
      if (!/[ap]\.?m\.?\s*[-–]\s*$/i.test(before)) h = undefined;
    // (the German "am" stays)
    const taken = m[3] && !unit ? m[0].slice(0, -m[3].length) : m[0];
    out.rest = out.rest.replace(`${lead?.[0] ?? ""}${taken}`, ` ${TAKEN} `);
    end = m.index + m[0].length;
    if (h === undefined || (until ? out.until : (out.at ?? out.until)))
      out.unsure.push(m[0].trim());
    else if (until) {
      out.until = clock(h);
      // ("01:00" is a 24 hour clock)
      const typedOnly = /^([1-9]|1[0-2])$/.test(said) && !/^[ap]m$/.test(unit) && !part;
      if (typedOnly && !out.at && !talked) out.vague = true;
      // "heute Nacht bis 8 Uhr (morgens)": tomorrow's eight, so the night is in it
      const night = [...before.matchAll(ANY)].some((w) => /evening|night/.test(partOf(w) ?? ""));
      if (!out.at && night && h >= 5 && h < 12) out.at = "23:00";
    } else {
      out.at = clock(h);
    }
    if (h !== undefined && !out.unsure.includes(m[0].trim()))
      out.said.push({
        index: m.index,
        // (the German "am" isn't the hour's)
        text: (german ? taken : m[0]).trim(),
        as: until ? "until" : "at",
      });
  }
  out.rest = withoutIts(out.rest);
  return out;
}

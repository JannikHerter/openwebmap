import type { AskMode } from "@openwebmap/shared/ask";
import { TAKEN } from "./clock.ts";

/**
 * How far one can get: "at most an hour by train", "10 minutes on foot from the station", "back
 * home by 7 pm". Taken out of the question before its words are read one by one. Pure.
 */

const MODES: Array<[AskMode, string]> = [
  [
    "transit",
    "mit (?:dem |der |den |einem )?(?:zug|bahn|regionalbahn|s-?bahn|bus|tram|öpnv|öffis|öffentlichen(?: verkehrsmitteln)?|nahverkehr)|" +
      "by (?:train|rail|bus|tram|public transport(?:ation)?|public transit)|on the train|" +
      "met (?:de |het )?(?:trein|bus|tram|ov|openbaar vervoer)|en (?:train|bus|tram|transports en commun|transports publics)|" +
      "zugfahrt|bahnfahrt|train ride|train journey|train trip",
  ],
  [
    "bike",
    "mit (?:dem |den |einem )?(?:fahrrad|rad|rädern|fahrrädern|e-?bike|velo)|per (?:rad|fahrrad|fiets)|by (?:bike|bicycle)|" +
      "on (?:a |my |the |our )?bikes?|met de fiets|op de fiets|fietsen|[àa] v[ée]lo|en v[ée]lo|bike ride|cycling",
  ],
  [
    "walk",
    "zu fu(?:ß|ss)|fu(?:ß|ss)läufig|fu(?:ß|ss)weg|gehminuten|on foot|te voet|lopend|lopen|[àa] pied|walking distance|walking",
  ],
  [
    "car",
    "mit (?:dem |einem |meinem )?auto|autofahrt|by car|met de auto|en voiture|rijden met de auto|drive|driving",
  ],
];
/** Only with a time in front they say how one gets there: "a walk", "Fahrt". */
const WITH_TIME: Array<[AskMode, string]> = [
  ["walk", "walk|gehen|laufen|marche"],
  ["transit", "train|bus"],
  ["bike", "v[ée]lo"],
  ["car", "voiture|route"],
];

const COUNT: Record<string, number> = Object.fromEntries(
  [
    "1 a an one ein eine einer einem een une un",
    "1.5 anderthalb eineinhalb anderhalf",
    "2 two zwei twee deux",
    "3 three drei drie trois",
    "4 four vier quatre",
  ].flatMap((line) => {
    const [n, ...words] = line.split(" ");
    return words.map((w) => [w, Number(n)]);
  }),
);
const HOURS = "stunden?|std|hours?|hrs?|h|uur|uurtje|heures?";
const MINUTES = "minuten|minutes|minuut|minute|min|mn";
const HALF =
  "(?:half an hour|half hour|eine[rn]? halbe[rn]? stunde|halbe[rn]? stunde|een half ?uur|half ?uur|une demi-? ?heure|demi-? ?heure)";
const TIME = `(?:(?<h>\\d)h(?<m>[0-5]\\d)(?!\\d)|(?<min>\\d{1,3})[\\s-]*(?:${MINUTES})\\b\\.?|(?<hours>\\d(?:[.,]5)?|${Object.keys(COUNT).join("|")})[\\s-]*(?:${HOURS})\\b|(?<half>${HALF}))`;
// (in the patterns that repeat, every text can be read in one way only, and not too often:
// "1h de de de …" would keep the service busy for hours)
const AT_MOST =
  "(?:(?:in|innerhalb(?: von)?|binnen|höchstens|maximal|max\\.?|nicht (?:weiter|mehr) als|bis zu|unter|weniger als|" +
  "within|at most|no more than|not more than|less than|under|up to|about|around|" +
  "hooguit|hoogstens|maximaal|minder dan|moins d['’e]?|au maximum|en|[àa]|etwa|ca\\.?|rund|only|nur)\\s*){0,5}";
const BETWEEN =
  "(?:\\s*(?:,\\s*)?(?:entfernt|away|weg|erreichbar|reachable|fahrt|ride|journey|or less|max\\.?|maximal|with|de|d['’])){0,4}";
const AFTER =
  "(?:\\s*(?:at most|at the most|at max|tops|au maximum|hooguit|hoogstens|maximaal|entfernt|weg|away|erreichbar|zu erreichen|erreichen|reachable|fahrt|or less|from here|von hier|d['’]ici|hiervandaan|van hier|bereikbaar|maximal|maximum|max\\.?|höchstens)(?![\\p{L}\\p{N}])){0,4}";
const EDGE = "(?<![\\p{L}\\p{N}])";
const END = "(?![\\p{L}\\p{N}])";
const anyMode = [...MODES, ...WITH_TIME].map(([, words]) => words).join("|");
const TIMED = [
  new RegExp(`${EDGE}${AT_MOST}${TIME}${BETWEEN}\\s*(?<mode>${anyMode})${END}${AFTER}`, "iu"),
  new RegExp(
    `${EDGE}(?<mode>${anyMode})${BETWEEN}\\s*${AT_MOST}${TIME}(?![\\p{L}\\p{N}])${AFTER}`,
    "iu",
  ),
];
const MODE = new RegExp(`${EDGE}(?<mode>${MODES.map(([, w]) => w).join("|")})${END}`, "iu");
const REACHABLE =
  /^\s*(?:gut |leicht |schnell |easily )?(?:erreichbar|zu erreichen|erreichen|reachable|accessible|bereikbaar|te bereiken)/iu;

const modeOf = (words: string): AskMode =>
  [...MODES, ...WITH_TIME].find(([, w]) => new RegExp(`^(?:${w})$`, "iu").test(words))?.[0] ??
  "transit";

const LONG_FOR = /(?<!\p{L})(?:for|für|voor|pour)\s+(?:(?:an?|eine?n?|een|une?)\s+)?$/iu;
const LONG_CAN = /^\s*(?:kann|können|könnte|will|möchte|kan|kunnen|lang|long)(?!\p{L})/iu;

/** "a 30 minute walk in the park", not "within 30 minutes on foot in Ulm" */
const LIMIT =
  /^(?:in|innerhalb|binnen|höchstens|max|nicht|bis|unter|weniger|within|at most|no|not|less|under|up|only|nur|hooguit|hoogstens|minder|moins|au|en|à)(?!\p{L})/iu;
const LONG_IN = /^\s*(?:in|im|durch|through|along|around|door|dans)(?!\p{L})/iu;

export interface Reach {
  rest: string;
  mode?: AskMode;
  minutes?: number;
  /** "with the train": the words, if they turn out to mean nothing here. */
  words?: string;
  /** A time that says something else than how far. */
  unsure?: string;
}

export function takeReach(text: string): Reach {
  for (const re of TIMED) {
    const m = re.exec(text);
    if (!m?.groups?.mode) continue;
    const { h, m: past, min, hours, half } = m.groups;
    const minutes = h
      ? Number(h) * 60 + Number(past)
      : min
        ? Number(min)
        : half
          ? 30
          : Math.round(
              (COUNT[(hours ?? "").toLowerCase()] ?? Number((hours ?? "").replace(",", "."))) * 60,
            );
    if (!(minutes >= 1 && minutes <= 480)) continue;
    // "a park for a 30 minute walk", "wo man 30 Minuten laufen kann": how long, not how far
    const [front, behind] = [text.slice(0, m.index), text.slice(m.index + m[0].length)];
    const mode = modeOf(m.groups.mode);
    const through = mode === "walk" && !LIMIT.test(m[0].trim()) && LONG_IN.test(behind);
    if (LONG_FOR.test(front) || LONG_CAN.test(behind) || through)
      return { rest: `${front} , ${behind}`, unsure: m[0].trim() };
    return {
      rest: text.replace(m[0], ` ${TAKEN}, `),
      mode,
      minutes,
      words: m[0],
    };
  }
  const m = MODE.exec(text);
  if (!m?.groups?.mode) return { rest: text };
  const after = text.slice(m.index + m[0].length);
  const reachable = REACHABLE.exec(after)?.[0];
  return {
    rest: `${text.slice(0, m.index)} , ${after.slice(reachable?.length ?? 0)}`,
    mode: modeOf(m.groups.mode),
    ...(reachable ? { minutes: 60 } : {}),
    words: m[0],
  };
}

const CLOCK =
  "(?:(?<hour>\\d{1,2})(?:[:.h](?<past>\\d\\d))?\\s*(?<unit>uhr|pm|am|p\\.m\\.|a\\.m\\.|uur|heures|h|o['’]?clock)?|(?<midnight>midnight|mitternacht|middernacht|minuit))";
const PARTS =
  "morning|evening|afternoon|night|morgens?|früh|vormittags?|nachmittags?|mittags?|abends?|nachts?|matin|soir|apr[èe]s-?midi|nuit|ochtends?|middags?|avonds?";
/** "6 in the evening", "abends um 6": it says which six, not when a place is open. */
const partAs = (name: string) =>
  `(?:(?:in the|at|this|heute|am|in der|du|de la|de l['’]|['’]s|in de)\\s*){0,4}(?<${name}>${PARTS})(?!\\p{L})`;
const BY =
  "(?:bis|spätestens|vor|um|gegen|by|before|at|around|voor|om|uiterlijk|avant|pour|[àa]|vers)";
const HOME =
  "(?:zurück|daheim|zu ?hause|heim|back home|back|home|terug|thuis|(?:de )?retour|rentrée?s?|[àa] la maison)";
const BACK = [
  new RegExp(
    `${EDGE}(?:${partAs("front")}\\s+)?(?:(?:und|and|en|et|wieder|again|weer|muss|must|be)\\s+){0,5}${HOME}(?:\\s+(?:sein|home|again|zijn))?\\s*(?:${partAs("middle")}\\s*)?(?:${BY}\\s*){1,3}${CLOCK}(?:\\s*${partAs("end")})?${END}`,
    "iu",
  ),
  new RegExp(
    `${EDGE}(?:(?:und|and|en|et|muss|must)\\s+){0,4}(?:${partAs("front")}\\s+)?(?:${BY}\\s*){1,3}${CLOCK}\\s*(?:${partAs("end")}\\s*)?(?:(?:wieder|again|weer)\\s+)?${HOME}(?:\\s+(?:sein|again|zijn))?${END}`,
    "iu",
  ),
];

function hourOf(hour: string, unit: string, part: string | undefined): number {
  const h = Number(hour);
  if (part && /^(night|nacht|nuit)/i.test(part)) return h === 12 ? 0 : h > 5 && h < 12 ? h + 12 : h;
  if (part && !/^(morn|morg|früh|vorm|matin|ocht)/i.test(part)) return h < 12 ? h + 12 : h;
  if (part) return h;
  if (/^[ap]/i.test(unit)) return h > 12 ? h : (h % 12) + (/^p/i.test(unit) ? 12 : 0);
  // ("back by 10": in the evening. But "10 Uhr", or "by 12"?)
  if (h > 9 && h < 13 && unit !== "") return h === 12 ? h : Number.NaN;
  if (h === 12) return Number.NaN;
  // nobody's day out ends at seven in the morning, but "0:30" and "01:00" are in the night
  return h < 12 && !hour.startsWith("0") ? h + 12 : h;
}

export function takeBack(text: string): {
  rest: string;
  back?: string;
  words?: string;
  unsure?: string;
} {
  for (const re of BACK) {
    const m = re.exec(text);
    if (!m) continue;
    const { front, middle, end, hour = "0", past = "00", unit = "", midnight } = m.groups ?? {};
    const h = midnight ? 0 : hourOf(hour, unit, front ?? middle ?? end);
    if (!(h <= 23)) return { rest: text.replace(m[0], ` ${TAKEN}, `), unsure: m[0].trim() };
    return {
      rest: text.replace(m[0], ` ${TAKEN}, `),
      back: `${String(h).padStart(2, "0")}:${past}`,
      words: m[0].trim(),
    };
  }
  return { rest: text };
}

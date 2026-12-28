/**
 * Turns of phrase that are easier to read in other words, before anything else looks at the
 * question: hours in words ("half past seven"), "within walking distance", "dog-free". Pure.
 */

import { AGE, FOR_MANY, isFar } from "./clock.ts";

const NUMBERS: Record<string, number> = Object.fromEntries(
  [
    "one eins ein een één une",
    "two zwei twee deux",
    "three drei drie trois",
    "four vier quatre",
    "five fünf vijf cinq",
    "six sechs zes",
    "seven sieben zeven sept",
    "eight acht huit",
    "nine neun negen neuf",
    "ten zehn tien dix",
    "eleven elf onze",
    "twelve zwölf twaalf douze",
  ].flatMap((line, i) => line.split(" ").map((word) => [word, i + 1])),
);
const HOUR = `(?<hour>${Object.keys(NUMBERS).join("|")}|1[0-2]|[1-9])`;
const END = "(?![\\p{L}\\p{N}:.,]*[\\p{L}\\p{N}])";
/** Minutes past the hour that is named. */
const PAST: Array<[RegExp, number]> = [
  [/^(half past|et demie)$/iu, 30],
  [/^(quarter past|a quarter past|viertel nach|kwart over|et quart)$/iu, 15],
  [/^(quarter to|a quarter to|viertel vor|dreiviertel|kwart voor|moins le quart)$/iu, -15],
  // "halb acht" is 7:30, the English "half seven" as well as "half past seven"
  [/^(halb|half)$/iu, -30],
];
const LANGUAGES: Array<{ lead: string; part: string; unit: string }> = [
  {
    lead: "at|by|around|about|until|till|from|after|before",
    part: "half past|half|a quarter past|quarter past|a quarter to|quarter to",
    unit: "o['’]?clock|[\\s-]+(?:thirty|fifteen|forty[\\s-]five)",
  },
  {
    lead: "um|gegen|ab|bis|von|nach|vor",
    part: "halb|viertel nach|viertel vor|dreiviertel",
    unit: "uhr",
  },
  { lead: "om|rond|vanaf|tot|na|voor", part: "half|kwart over|kwart voor", unit: "uur" },
];
const CLOCKS = LANGUAGES.map(
  ({ lead, part, unit }) =>
    new RegExp(
      `(?<![\\p{L}\\p{N}])(?<lead>${lead})\\s+(?:(?<part>${part})\\s+)?${HOUR}(?<unit>\\s*${unit})?${END}`,
      "giu",
    ),
);
const FRENCH = new RegExp(
  `(?<![\\p{L}\\p{N}])(?<lead>[àa]|vers|dès|avant|après|jusqu['’]à|[àa] partir de)\\s+${HOUR}(?<unit>\\s*heures?)(?:\\s+(?<part>et demie|et quart|moins le quart))?${END}`,
  "giu",
);
/** Behind a bare "at seven": not "from one bakery", "for seven people", "at Seven Dials". */
const GOES_ON =
  /^\s*(?:$|[,;.!?)]|(?:on|in|op|om|bij|by|within|close|nearby|around|or|oder|of(?! (?:the|these|those|my|our|your|its?)(?!\p{L}))|für|voor|pour|vanavond|vanmiddag|vanochtend|vanmorgen|tonight|tomorrow|today|and|near|with|for|at|am|im|heute|morgen|abends?|morgens|nachmittags|und|mit|vandaag|en|met|'s|ce|demain|\p{L}+(?:day|tag|dag|di))(?!\p{L}))/iu;
/** Says which seven: "dinner", "Abend", "breakfast". */
const WHICH =
  /abend|morgens|früh|vormittag|nachmittag|avond|ochtend|middag|evening|tonight|night|morning|afternoon|dinner|breakfast|brunch|lunch|mittag|ontbijt|déjeuner|d[îi]ner|soir|matin|midi/iu;

const REACHED = "(?:\\s+(?:gut|leicht|bequem|easily)?\\s*(?:erreichbar|zu erreichen))";
const WALKING = new RegExp(
  `(?<!\\p{L})(?:(?:with)?in (?:easy )?walking distance|fu(?:ß|ss)l[äa]ufig${REACHED}?|zu fu(?:ß|ss)${REACHED})(?!\\p{L})(?<from>\\s+(?:of|from|to|von|vom|zu|zum|zur)(?!\\p{L})(?!\\s+(?:here|hier)(?!\\p{L})))?`,
  "iu",
);
/** "10 minutes within walking distance" says how far itself. */
const MINUTES = /\d+[\s-]*min|stunde|hour|\d\s*h(?!\p{L})/iu;
/** "Hotel vom Bahnhof zu Fuß erreichbar" */
const FROM_THERE =
  /(?<!\p{L})(vo[nm] (?:der |dem )?)(\p{Lu}[\p{L}-]+)(?: aus)? (?:gut |leicht )?(?:zu fu(?:ß|ss)|fu(?:ß|ss)läufig) (?:gut |leicht )?(?:erreichbar|zu erreichen)(?!\p{L})/giu;
const FREE_OF = /(?<!\p{L})(dog|child|kid|music|smoke)s?-free(?!\p{L})/giu;

const LESS_THAN =
  /(?<!\p{L})(?:[àa]|dans|en) moins (?:de |d['’])(?:une|deux|trois|\d+)(?: ?h| heures?)(?![\p{L}\d])(?!\s+(?:en|à|a|de (?:train|route|voiture|marche|vélo|bus|trajet))(?!\p{L}))/iu;

const DUTCH =
  /(?<!\p{L})(waar|ik|een|het|eten|voor|met|naar|vanavond|morgen om|onder de|indisch restaurant)(?!\p{L})/iu;
const NOTHING = /(?!)/g;

export interface Spoken {
  text: string;
  /** An hour in words that nobody can place: "restaurant at seven". */
  unsure: string[];
  /** What we wrote, and the person's own words for it. */
  said: Array<[ours: string, theirs: string]>;
  /** "within walking distance" of nothing: near the person. */
  walk?: string;
}

export function spokenOut(question: string): Spoken {
  const unsure: string[] = [];
  const said: Spoken["said"] = [];
  const clock = (...args: unknown[]): string => {
    const all = args[0] as string;
    const groups = args.at(-1) as Record<string, string | undefined>;
    const [at, whole] = args.slice(-3) as [number, string];
    const { lead = "", part, hour = "", unit } = groups;
    const digits = /^\d/.test(hour);
    // ("at 7" and "um 8 Uhr" are read as they stand)
    if (digits && !part) return all;
    const behind = whole.slice(at + all.length);
    if (!part && !unit && (hour !== hour.toLowerCase() || !GOES_ON.test(behind))) return all;
    // "lunch at one", but not "von einem", "by one"
    const one = /^(ein|een|één|one|une)$/i.test(hour);
    if (!part && !unit && one && !/^(at|around|about|until|till|om|rond|tot)$/i.test(lead))
      return all;
    const h = digits ? Number(hour) : (NUMBERS[hour.toLowerCase()] ?? 0);
    const front = `${whole.slice(0, at)}${lead} `;
    // "Kinder ab sechs", "un lac à une heure d'ici"
    if (!part && !unit && AGE.test(front)) return all;
    if (/^\s*heure/i.test(unit ?? "") && isFar(front, h, whole, behind)) {
      // ("à une heure en train" is read with how one gets there)
      if (!/^\s+d['’]/u.test(behind) && /^\s+\p{L}/u.test(behind)) return all;
      unsure.push(all.trim());
      return " , ";
    }
    if (!part && !unit && FOR_MANY.test(front)) {
      unsure.push(all.trim());
      return " , ";
    }
    let shift = part ? (PAST.find(([re]) => re.test(part))?.[1] ?? 0) : 0;
    if (
      /^half$/i.test(part ?? "") &&
      /^(at|by|around|about|until|till|from|after|before)$/i.test(lead)
    )
      shift = 30;
    const past = /thirty|fifteen|forty/i.exec(unit ?? "")?.[0]?.toLowerCase();
    if (past) shift = past === "thirty" ? 30 : past === "fifteen" ? 15 : 45;
    const minutes = ((h * 60 + shift + 720 - 60) % 720) + 60;
    const typed = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
    // "acht Uhr" is on a 24 hour clock, "half seven" alone may be either
    if ((!unit || past) && !WHICH.test(whole)) {
      unsure.push(all.trim());
      return " , ";
    }
    const ours = `${typed}${/^\s*(uhr|uur|heures?)$/i.test(unit ?? "") ? (unit ?? "") : ""}`;
    said.push([ours, all.slice(lead.length).trim()]);
    return `${lead} ${ours}`;
  };
  // ("rond een uur of acht")
  const french = question
    .replace(/((?:avec|sert|servent|ont|a|vend) )du café(?!\p{L})/iu, (_all, front: string) => {
      said.push(["coffee", "du café"]);
      return `${front}coffee`;
    })
    // "un zoo à moins de 2h" (but "… en train" is read)
    .replace(LESS_THAN, (all: string) => {
      unsure.push(all.trim());
      return " , ";
    });
  let text = french
    // "Bäcker, bei dem es Kaffee gibt"
    .replace(/(?<!\p{L})bei (?:dem|der|denen) (?=(?:man|es|ich|wir)(?!\p{L}))/giu, "wo ")
    .replace(/(?<!\p{L})een uur of (?=\p{L}|\d)/giu, "")
    .replace(/(minutes?|hours?)['’]s?(?= walk| drive| ride)/giu, "$1")
    // (a Dutch "Indisch" is from Indonesia, a German one from India)
    .replace(DUTCH.test(question) ? /(?<!\p{L})indische?(?!\p{L})/giu : NOTHING, (all: string) => {
      said.push(["Indonesisch", all]);
      return "Indonesisch";
    })
    .replace(FROM_THERE, ", fußläufig erreichbar $1$2 ,")
    .replace(FRENCH, clock);
  for (const re of CLOCKS) text = text.replace(re, clock);
  text = text.replace(FREE_OF, (all: string, what: string) => {
    if (/dog/i.test(what)) return "without dogs";
    if (/music/i.test(what)) return "without music";
    unsure.push(all);
    return " ";
  });
  const walking = MINUTES.test(text) ? null : WALKING.exec(text);
  if (!walking) return { text, unsure, said };
  const from = walking.groups?.from;
  const ours = from ? "in der Nähe von" : "in der Nähe";
  if (!question.includes(ours)) said.push([ours, walking[0]]);
  // ("a hotel in Ulm within walking distance of the station": Ulm ends there)
  text = text.replace(walking[0], from ? ` , ${ours}` : ours);
  return { text, unsure, said, ...(from ? {} : { walk: walking[0] }) };
}

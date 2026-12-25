/**
 * "Which ones have a car park?", "hat es eine Toilette?", "is there a toilet there?" after an
 * answer are about the places shown. They are read as "with a car park?", which keeps the kind of
 * place: read on their own they would look for car parks.
 */

const AND = /^\s*(?<and>(?:(?:und|and|en|et|oder|or|of|ou|aber|but)\s+)?)/u.source;
/** "gibt es dort auch …?", "which ones also have …?" */
const FILLER =
  /(?<=\s)(?:auch|also|as\s+well|aussi|[ée]galement|ook|noch|still|encore|nog|eigentlich|denn|[üu]berhaupt|actually|bitte|please|too(?=\s*(?:[?!.]|$)))(?!\p{L})\s*/giu;
/** "geöffnet", "auf": "welche haben sonntags offen?" is about the hours. */
const OPEN =
  /(?<!\p{L})(ge[öo]ffnet|offen|auf|zu|geschlossen|erlaubt|allowed|permitted|open(ed)?|closed|geopend|dicht|gesloten|ouverte?s?|ferm[ée]e?s?)(?!\p{L})/iu;
/** (nobody types more, and the patterns below look at it from many sides) */
const LONGEST = 200;
const END = /\s*[?!.]*\s*$/u.source;

const FORMS: Array<[RegExp, string]> = [
  // "welche haben …?", "welches davon hat …?", "hat es …?", "haben die …?"
  [
    /(?:welche[rs]?|eine[rs]?|wer)(?:\s+(?:davon|von\s+(?:denen|ihnen)))?\s+(?:haben|hat)\s+/u,
    "mit",
  ],
  [
    /(?:hat|haben)\s+(?:es|sie|er|die|das|der|diese[rs]?|welche|eine?[rs]?|jemand)(?:\s+(?:davon|von\s+(?:denen|ihnen)))?\s+/u,
    "mit",
  ],
  [
    /(?:(?:which|any)(?:\s+ones?)?(?:\s+of\s+(?:them|these|those))?(?:\s+that)?|(?:do|does)\s+(?:it|they|any|one|this|that|these|those|this\s+one|that\s+one)(?:\s+of\s+(?:them|these|those))?|that|who)\s+(?:has|have|got|offers?)(?:\s+got)?\s+/u,
    "with",
  ],
  // "is there one there that has …?", "gibt es eins mit …?"
  [
    /(?:is|are)\s+there\s+(?:one|ones|any|some)(?:\s+(?:there|of\s+(?:them|these|those)))?\s+(?:(?:that|which)\s+(?:has|have|offers?)|with)\s+/u,
    "with",
  ],
  [
    /gibt\s+es\s+(?:(?:da|dort)\s+)?(?:eine?[rs]?|welche)(?:\s+(?:da|dort|davon))?\s+mit\s+/u,
    "mit",
  ],
  [/(?:is|zijn)\s+er\s+(?:(?:daar)\s+)?(?:een|eentje)(?:\s+daar)?\s+met\s+/u, "met"],
  [/(?:il\s+)?y\s+en\s+a(?:-t-il)?\s+(?:une?\s+)?avec\s+/u, "avec"],
  [/(?:has|have)\s+(?:it|they|any(?:\s+of\s+them)?)\s+got\s+/u, "with"],
  [/(?:welke|wie)(?:\s+(?:daarvan|van\s+(?:deze|die|hen)))?\s+(?:hebben|heeft)\s+/u, "met"],
  [
    /(?:heeft|hebben)\s+(?:het|ze|zij|die|deze|dit|dat|er(?:\s+een)?)(?:\s+(?:daarvan|van\s+(?:deze|die|hen)))?\s+/u,
    "met",
  ],
  [
    /(?:(?:lesquel(?:le)?s|lequel|laquelle)(?:\s+d['’]entre\s+(?:eux|elles))?|qui|(?:est-ce\s+qu['’]\s*)?(?:ils?|elles?)|[çc]a)\s+(?:ont|a)\s+/u,
    "avec",
  ],
  [/(?:a-t-(?:il|elle)|ont-(?:ils|elles))\s+/u, "avec"],
].map(([re, w]) => [new RegExp(`${AND}${(re as RegExp).source}`, "iu"), w as string]);

/** "gibt es dort …?", "is there … there?", "il y a … sur place ?" */
const THERE: Array<[RegExp, string]> = [
  [/gibt(?:\s+es|['’]?s)\s+(?:dort|da)\s+(?<it>.+?)/u, "mit"],
  [/gibt(?:\s+es|['’]?s)\s+(?<it>.+?)\s+(?:dort|da)/u, "mit"],
  [/(?:is|are)\s+there\s+(?<it>.+?)\s+there/u, "with"],
  [/(?:is|zijn)\s+(?:er\s+daar|daar)\s+(?<it>.+?)/u, "met"],
  [/(?:is|zijn)\s+er\s+(?<it>.+?)\s+daar/u, "met"],
  [/(?:est-ce\s+qu['’]\s*)?il\s+y\s+a\s+(?<it>.+?)\s+(?:l[àa]-bas|sur\s+place)/u, "avec"],
].map(([re, w]) => [new RegExp(`${AND}${(re as RegExp).source}${END}`, "iu"), w as string]);
/** "die einen Parkplatz haben" */
const LAST: Array<[RegExp, string]> = [
  [/(?:die|das|der|welche)\s+(?:auch\s+)?(?<it>.+?)\s+(?:haben|hat)/u, "mit"],
  [/(?:die|dat|welke)\s+(?:ook\s+)?(?<it>.+?)\s+(?:hebben|heeft)/u, "met"],
].map(([re, w]) => [new RegExp(`${AND}${(re as RegExp).source}${END}`, "iu"), w as string]);

/** "Welche Hotels haben …", "restaurants that have …", "un hôtel qui a …" */
const FIRST: Array<[RegExp, string]> = [
  [/^\s*welche[rs]?\s+(?<kind>\p{L}+(?:\s\p{L}+)?)\s+(?:haben|hat)\s+/iu, "mit"],
  [/^\s*(?:which|what)\s+(?<kind>\p{L}+(?:\s\p{L}+)?)\s+(?:have|has|got|offers?)\s+/iu, "with"],
  [/^\s*(?<kind>.{2,60}?)\s+(?:that|which)\s+(?:have|has|got|offers?)\s+/iu, "with"],
  [/^\s*welke?\s+(?<kind>\p{L}+(?:\s\p{L}+)?)\s+(?:hebben|heeft)\s+/iu, "met"],
  [/^\s*quel(?:le)?s?\s+(?<kind>\p{L}+(?:\s\p{L}+)?)\s+(?:ont|a|proposent|propose)\s+/iu, "avec"],
  [/^\s*(?<kind>.{2,60}?)\s+qui\s+(?:ont|a|proposent|propose)\s+/iu, "avec"],
];

/** "Which bakeries near a park have …": the park has nothing, and "with" would say so. */
const BESIDE =
  /(?<!\p{L})(near|next\s+to|close\s+to|beside|by|opposite|around|with|neben|nahe|bei[m]?|mit|naast|bij|met|pr[èe]s|proche|[àa]\s+c[ôo]t[ée]|avec|and|und|en|et)(?!\p{L})/iu;
const NEAR_THEM = /(?<!\p{L})near(?:by)?\s+(?:them|it)\s*[?!.]*\s*$/iu;
/** The same for a question that names the kind of place: "Hotels mit …" */
export function kindWith(question: string): string | undefined {
  if (question.length > LONGEST || OPEN.test(question)) return undefined;
  for (const [re, by] of FIRST) {
    const m = re.exec(question);
    const rest = m ? question.slice(m[0].length) : "";
    const kind = m?.groups?.kind ?? "";
    if (m && /\p{L}/u.test(rest) && !BESIDE.test(kind) && !NEAR_THEM.test(rest))
      return `${kind} ${by} ${rest}`;
  }
  return undefined;
}

export interface Having {
  text: string;
  /** The word for "with" that we wrote. */
  by: string;
  /** "is there … there": where, the question before may say ("in Ulm"). */
  there: boolean;
}

/** "hat eins davon in der Nähe einen Park?": a park nearby */
const NEAR =
  /^(?<near>(?:hier\s+)?in\s+der\s+N[äa]he|nearby|close\s+by|in\s+de\s+buurt|[àa]\s+proximit[ée])\s+(?<it>\p{L}[^?!.]*)/iu;
/** "gibt es dort was in der Nähe?" asks for anything. */
const ANYTHING = /^(?:et)?was(?!\p{L})|^(?:some|any)thing|^iets(?!\p{L})|^quelque\s+chose/iu;

/** The question with "with" for what stands in front; `undefined`: it is none of these. */
export function asWith(asked: string): Having | undefined {
  if (asked.length > LONGEST || OPEN.test(asked)) return undefined;
  const question = asked.replace(FILLER, "");
  for (const [re, by] of FORMS) {
    const m = re.exec(question);
    const rest = m ? question.slice(m[0].length) : "";
    if (m && /\p{L}/u.test(rest))
      return {
        text: `${m.groups?.and ?? ""}${by} ${rest.replace(NEAR, "$<it> $<near>")}`,
        by,
        there: false,
      };
  }
  for (const [re, by] of [...THERE, ...LAST]) {
    const m = re.exec(question);
    const it = m?.groups?.it;
    if (it && !ANYTHING.test(it)) {
      const there = THERE.some(([one]) => one === re);
      return { text: `${m?.groups?.and ?? ""}${by} ${it}?`, by, there };
    }
  }
  return undefined;
}

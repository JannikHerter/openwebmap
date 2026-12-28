/**
 * "Which ones have a car park?", "hat es eine Toilette?", "is there a toilet there?" after an
 * answer are about the places shown. They are read as "with a car park?", which keeps the kind of
 * place: read on their own they would look for car parks.
 */

const AND = /^\s*(?<and>(?:(?:und|and|en|et|oder|or|of|ou|aber|but)\s+)?)/u.source;
/** "gibt es dort auch …?", "which ones also have …?" */
export const FILLER =
  /(?<=\s)(?:auch|also|as\s+well|aussi|[ée]galement|ook|noch|still|encore|nog|eigentlich|denn|[üu]berhaupt|actually|bitte|please|too(?=\s*(?:[?!.]|$)))(?!\p{L})\s*/giu;
/** "geöffnet", "auf": "welche haben sonntags offen?" is about the hours. */
const OPEN =
  /(?<!\p{L})(ge[öo]ffnet|offen|auf|zu(?!\s+(?:essen|trinken))|geschlossen|erlaubt|allowed|permitted|open(ed)?|closed|geopend|dicht|gesloten|ouverte?s?|ferm[ée]e?s?)(?!\p{L})/iu;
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
    /(?:(?:which|any)(?:\s+(?:ones?|places?))?(?:\s+of\s+(?:them|these|those))?(?:\s+that)?|(?:do|does)\s+(?:it|they|any|one|this|that|these|those|this\s+one|that\s+one)(?:\s+of\s+(?:them|these|those))?|that|who)\s+(?:has|have|got|offers?)(?:\s+got)?\s+/u,
    "with",
  ],
  // "in welchem gibt es …?", "gibt es bei denen …?"
  [
    /(?:bei|in)\s+(?:welche[mnr]?|denen|wem|ihnen)(?:\s+(?:davon|von\s+(?:denen|ihnen)))?\s+gibt(?:\s+es|['’]?s)\s+/u,
    "mit",
  ],
  [/(?:gibt(?:\s+es|['’]?s)|ist|sind)\s+(?:bei|in)\s+(?:denen|ihnen)\s+(?!es\s)/u, "mit"],
  [/(?:at|in)\s+which(?:\s+ones?|\s+of\s+(?:them|these|those))?\s+(?:is|are)\s+there\s+/u, "with"],
  [/(?:bij|in)\s+welke(?:\s+daarvan)?\s+(?:is|zijn)\s+er\s+/u, "met"],
  [
    /(?:dans|chez)\s+(?:lesquel(?:le)?s|lequel|laquelle)\s+(?:y\s+a-t-il|il\s+y\s+a|trouve-t-on)\s+/u,
    "avec",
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
  [/(?:has|have)\s+(?:it|they|any(?:\s+of\s+them)?)\s+(?:got\s+|(?=an?\s|any\s))/u, "with"],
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

/** What a house has of its own. */
const FOOD = "essen|speisen|gerichte|food|dishes|eten|gerechten|nourriture|cuisine";
const ITS_OWN = `(?:${FOOD}|parken|parkeren|fr[üu]hst[üu]ck(?:sbuffet)?|brunch|mittagstisch|mittagsmen[üu]|kindermen[üu]|parkpl[äa]tze?|parkhaus|tiefgarage|toiletten?|wcs?|pool|sauna|wlan|wi-?fi|terrasse|terrace|terras|breakfast|lunch menu|kids menu|parking(?: lot| spaces?)?|car park|toilets?|restrooms?|bathrooms?|ontbijt|parkeerplaats(?:en)?|zwembad|petit[- ]d[ée]jeuner|toilettes|piscine)(?!\\p{L})`;
/** "kann man da …?", "does it serve …?", "on peut y …?": what one can do at the places shown. */
const CAN = new RegExp(
  `${AND}(?:${[
    "(?:kann|k[öo]nnen?|k[öo]nnten?|darf|d[üu]rfen)\\s+(?:man|ich|wir|(?:mein|unser)e?\\s+\\p{L}+)\\s+(?:da|dort|bei\\s+(?:denen|ihnen))\\s+(?<de>.+?)",
    "(?:kann|k[öo]nnen?|k[öo]nnten?|darf|d[üu]rfen)\\s+(?:man|ich|wir|(?:mein|unser)e?\\s+\\p{L}+)\\s+(?<de2>.+?)\\s+(?:da|dort|bei\\s+(?:denen|ihnen))(?:\\s+(?<do2>\\p{L}+))?",
    "(?:can|could|may|can['’]?t|cannot)\\s+(?:i|you|we|one|(?:my|our)\\s+\\p{L}+)\\s+(?<en>.+?)(?<!\\s(?:from|to|near))\\s+there(?:\\s*(?<do3>(?:on|at|for|in|from|with|without|after|before|this|today|tomorrow|tonight|now)(?!\\p{L}).*?|(?:,\\s*)?(?:and|or)\\s.+?))?",
    "(?:do|does)\\s+(?:it|they|any(?:\\s+of\\s+them)?)\\s+(?<en2>(?:serve|sell|do|make|offer)\\s+.+?)",
    "(?:kun|kan|mag)\\s+(?:je|ik|men|u|jij|we)\\s+(?:er|daar)\\s+(?<nl>.+?)",
    "(?:serveren|serveert|verkopen|verkoopt)\\s+(?:ze|zij|die|het)\\s+(?<nl2>.+?)",
    "(?:servieren|serviert|verkaufen|verkauft|machen|macht|bieten|bietet)\\s+(?:die|sie|es|das|der)\\s+(?<de3>.+?)(?:\\s+an)?",
    "gibt(?:\\s+es|['’]?s)\\s+(?:da|dort)\\s+(?<de4>(?:et)?was\\s+.+?)",
    "gibt(?:\\s+es|['’]?s)\\s+(?<de5>(?:et)?was\\s+.+?)\\s+(?:da|dort)",
    "ist\\s+(?:da|dort)\\s+(?<de6>.+?)\\s+(?:dabei|drin)",
    "(?:bei\\s+(?:welche[mnr]?|denen|wem)\\s+)?ist\\s+(?<de7>.+?)\\s+(?:dabei|drin|(?<paid>inklusive|inbegriffen|enthalten))",
    "(?<de8>\\p{L}+(?:\\s+und\\s+\\p{L}+)?)\\s+(?:dabei|(?<paid2>inklusive|inbegriffen))",
    "(?:bekommt|bekomme|kriegt|kriege|bekommen|kriegen)\\s+(?:man|ich|wir)\\s+(?:da|dort)\\s+(?<de9>.+?)",
    "do\\s+(?:you|i|we)\\s+(?<en4>get\\s+.+?)\\s+there(?:\\s*(?<do4>(?:on|at|for|with|this|today|tomorrow|tonight|now)\\s.+?|(?:,\\s*)?(?:and|or)\\s.+?))?",
    "(?:is|are)\\s+(?<en5>.+?)\\s+(?<paid3>included)",
    "(?:krijg|krijgt|krijgen)\\s+(?:je|men|ik|we)\\s+(?:er|daar)\\s+(?<nl3>.+?)",
    "(?:is|zijn|zit|zitten)\\s+er\\s+(?<nlb>.+?)\\s+bij",
    "(?:is|zijn)\\s+(?<nl4>.+?)\\s+(?:erbij|(?<paid4>inbegrepen|inclusief))",
    "(?:est-ce\\s+que\\s+)?(?<fr3>.+?)\\s+(?:est|sont)(?:-(?:ils?|elles?))?\\s+(?<paid5>(?:inclus|compris)(?:es?)?)",
    "welche[rs]?(?:\\s+(?:davon|von\\s+(?:denen|ihnen)))?\\s+(?:servieren|serviert|verkaufen|verkauft|machen|macht|bieten|bietet)\\s+(?<de0>.+?)(?:\\s+an)?",
    "(?:which|any)(?:\\s+(?:ones?|places?))?(?:\\s+of\\s+(?:them|these|those))?\\s+(?:serves?|sells?|do|does|makes?|offers?|includes?)\\s+(?<en6>.+?)",
    "welke(?:\\s+(?:daarvan|van\\s+(?:deze|die|hen)))?\\s+(?:serveren|serveert|verkopen|verkoopt)\\s+(?<nl5>.+?)",
    "(?:lesquel(?:le)?s|lequel|laquelle)\\s+(?:servent|sert|vendent|vend|proposent|propose)\\s+(?<fr4>.+?)",
    // "bei welchen kann man …?", "which ones can I … at?"
    "(?:bei|in)\\s+welche[mnr]?(?:\\s+(?:davon|von\\s+(?:denen|ihnen)))?\\s+(?:kann|k[öo]nnen|darf)\\s+(?:man|ich|wir)\\s+(?<dea>.+?)",
    "(?:(?:at|in)\\s+)?which(?:\\s+ones?)?(?:\\s+of\\s+(?:them|these|those))?\\s+can\\s+(?:i|you|we)\\s+(?<en7>.+?)(?:\\s+(?:at|in))?",
    "(?:bij|in)\\s+welke(?:\\s+(?:daarvan|van\\s+(?:deze|die|hen)))?\\s+(?:kun|kan|kunnen)\\s+(?:je|ik|we|men)\\s+(?<nl6>.+?)",
    "(?:dans|chez)\\s+(?:lesquel(?:le)?s|lequel|laquelle)\\s+(?:peut-on|puis-je|on\\s+peut)\\s+(?<fr5>.+?)",
    "(?<fr6>(?:(?:le|la|un)\\s+)?[\\p{L}-]+)\\s+(?<paid6>(?:inclus|compris)(?:es?)?)",
    "(?:is|are)\\s+there\\s+(?<en8>.+?)\\s+there(?:\\s*(?<do5>(?:,\\s*)?(?:and|or)\\s.+?))",
    // "ist das Frühstück vegan?", "is the parking free?": the house's own
    `(?:ist|sind)\\s+(?:(?:das|der|die|deren|ihre?)\\s+)?(?<deb>${ITS_OWN}(?:\\s+.+?)?)`,
    `(?:is|are)\\s+(?:(?:the|its|their)\\s+)?(?<en9>${ITS_OWN}(?:\\s+.+?)?)`,
    `(?:is|zijn)\\s+(?:(?:de|het|hun)\\s+)?(?<nl7>${ITS_OWN}(?:\\s+.+?)?)`,
    `(?:est-ce\\s+que\\s+)?(?:le|la|les)\\s+(?<fr7>${ITS_OWN})\\s+(?:est|sont)(?:-(?:ils?|elles?))?\\s+(?<do6>.+?)`,
    "(?:is|are)\\s+there\\s+(?<en3>(?:some|any)thing\\s+.+?)\\s+there",
    "(?:est-ce\\s+qu['’]\\s*)?(?:on\\s+peut|peut-on|je\\s+peux|puis-je|nous\\s+pouvons|pouvons-nous)\\s+(?:y\\s+|s['’]\\s?y\\s+|m['’]\\s?y\\s+)(?<fr>.+?)",
    "(?:est-ce\\s+qu['’]\\s*)?ils?\\s+(?:servent|sert|vendent|vend|proposent|propose)\\s+(?<fr2>.+?)",
  ].join("|")})${END}`,
  "iu",
);
/** The verbs that say no more than "with": "Pizza essen", "get a coffee", "manger une pizza". */
const TAKES = [
  /^(?:serve|sell|do|make|offer|get|have|eat|drink|order|buy|manger|boire|prendre|commander|acheter)\s+(?<it>.+)$/iu,
  /^(?<it>.+?)\s+(?:essen|trinken|bekommen|kriegen|bestellen|kaufen|haben|eten|drinken|krijgen|bestellen|kopen)$/iu,
];
const PARKS =
  /^(?:(?:mein|das|ein)\p{L}*\s+auto\s+|(?:mijn|de)\s+auto\s+)?(?:parken|parkeren|park(?:\s+(?:my|the|a|our)\s+car)?|(?:me\s+|se\s+)?garer(?:\s+(?:ma|la|sa)\s+voiture)?|stationner)$/iu;
const BREAKFASTS =
  /^(?:(?:have|get|serve|do|offer|eat|make)\s+(?:a\s+)?breakfast|(?:etwas\s+|was\s+|(?:das|ein)\s+)?fr[üu]hst[üu]ck(?:en)?|(?:(?:het|een)\s+)?ontbijt(?:en)?|(?:the\s+)?breakfast|(?:prendre\s+)?(?:(?:le|un|du)\s+)?petit[- ]d[ée]jeuner)$/iu;

/** What stands in one "can one … there": "parken" and "vegan" of "parken und vegan essen". */
const JOINED = /(?:\s*,\s*|\s*(?<!\p{L}))(?:(?:und|and|en|et|sowie|&)(?!\p{L})\s*)|\s*,\s*/iu;
const EATS =
  /(?<!\p{L})(?:essen|trinken|speisen|eat|drink|dine|eten|drinken|manger|boire)(?!\p{L})/iu;
/** "the food vegan", "Parken kostenlos", "the toilets open" */
const ABOUT_FOOD = new RegExp(`^(?:${FOOD})\\s+(?=\\S)`, "iu");
const ABOUT_PARKING = /^(?:parken|parkeren|parking)(?=\s+\S)/iu;
const ITS = new RegExp(`^${ITS_OWN}`, "iu");
const EITHER = /\s*(?<!\p{L})(?:oder|or|of|ou)(?!\p{L})\s*/iu;

/**
 * "Kann man da parken?" as "mit Parkplatz", one text for each wish. `eats`: it is about eating there. `own`: about something the house
 * has, whose hours we don't know. No text at all when we have no words for it. `left`: "included" says more than we know. `undefined` when the question isn't about
 * what one can do there.
 */
export function asCan(
  asked: string,
): { wishes: Array<{ text: string; eats: boolean; own: boolean }>; left: string[] } | undefined {
  if (asked.length > LONGEST) return undefined;
  const groups = CAN.exec(asked.replace(FILLER, ""))?.groups;
  if (!groups) return undefined;
  const [name, does] =
    Object.entries(groups).find(([key, v]) => v && !/^(and|do\d|paid\d?)$/.test(key)) ?? [];
  if (!name || !does) return undefined;
  const all =
    `${does} ${groups.do2 ?? groups.do3 ?? groups.do4 ?? groups.do5 ?? groups.do6 ?? ""}`.trim();
  const left = Object.keys(groups).flatMap((key) =>
    key.startsWith("paid") && groups[key] ? [groups[key]] : [],
  );
  const either = all.split(EITHER);
  // ("parken oder essen" has two verbs, "vegan oder vegetarisch essen" one)
  const verbs = [
    PARKS,
    BREAKFASTS,
    /^(?:(?:et)?was\s+)?\p{L}+(?:en|er|re)$|^(?:eat|drink|swim|sleep)$/iu,
  ];
  if (either.length > 1 && either.some((what) => verbs.some((re) => re.test(what))))
    return { wishes: [], left };
  const [lang, by] = (
    { de: ["de", "mit"], en: ["en", "with"], nl: ["nl", "met"], fr: ["fr", "avec"] } as const
  )[name.slice(0, 2) as "de"];
  const spot = { de: "Parkplatz", nl: "parkeerplaats", fr: "parking", en: "parking" }[lang];
  const own = /^(deb|en9|nl7|fr7)$/.test(name);
  const said = (asks: string) => {
    const what = own ? asks.replace(ABOUT_FOOD, "").replace(ABOUT_PARKING, spot) : asks;
    if (PARKS.test(what)) return `${by} ${spot}?`;
    if (BREAKFASTS.test(what))
      return `${by} ${{ de: "Frühstück", nl: "ontbijt", fr: "petit-déjeuner", en: "breakfast" }[lang]}?`;
    const it = TAKES.map((re) => re.exec(what)?.groups?.it).find(Boolean);
    return `${by} ${it ?? what}?`;
  };
  const wishes = all.split(JOINED).map((what) => ({
    text: said(what),
    eats: EATS.test(what),
    own: own && ITS.test(what),
  }));
  return { wishes, left };
}

const THERE_GOES: Array<[RegExp, string]> = [
  [/^((?:und\s+)?(?:kann|k[öo]nnen?|k[öo]nnten?|darf)\s+(?:man|ich|wir)\s+)/iu, "$1da "],
  [/^((?:and\s+)?(?:can|could|may)\s+(?:i|you|we|one)\s+[^?!.]+?)\s*([?!.]*)\s*$/iu, "$1 there$2"],
  [/^((?:en\s+)?(?:kun|kan|mag)\s+(?:je|ik|men|u|jij|we)\s+)/iu, "$1er "],
  [/^((?:et\s+)?(?:est-ce\s+qu['’]\s*)?(?:on\s+peut|peut-on|je\s+peux|puis-je)\s+)/iu, "$1y "],
];
/** "Kann man draußen essen?" as "kann man da draußen essen?" */
export function withThere(asked: string): string | undefined {
  const [re, by] = THERE_GOES.find(([re]) => re.test(asked)) ?? [];
  const text = re && by ? asked.slice(0, LONGEST).replace(re, by) : undefined;
  return text && asCan(text) ? text : undefined;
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

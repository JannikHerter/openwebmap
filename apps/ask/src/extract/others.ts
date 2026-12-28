/**
 * Whose offer a sentence talks about. A page also names places that are not this one: a chain's
 * other branches, the sister hotel, the café next door, the restaurants nearby. What they have
 * proves nothing here.
 */

const words = (...all: string[]) => new RegExp(`(?<!\\p{L})(${all.join("|")})(?!\\p{L})`, "iu");

const BRANCHES =
  "(standorten?|filialen|restaurants?|h[äa]usern?|hotels|betrieben?|m[äa]rkten?|caf[ée]s|backshops|b[äa]ckereien|l[äa]den|gesch[äa]ften?|lokalen?|gastst[äa]tten|bierg[äa]rten|kneipen|pizzerien|studios|pubs|bars|locations|branches|stores|shops|outlets|venues|bakeries|vestigingen|locaties|winkels|zaken|[ée]tablissements|magasins)";
/** Words that can only mean the places of one firm. */
const CHAINED = "(standorten?|filialen|backshops|locations|branches|outlets|vestigingen|locaties)";
/** ("the most popular restaurants" are no part of any) */
const HOW_MANY =
  "(einigen?|manchen?|vielen?|mehreren?|meisten|fast allen?|nicht (in |an )?allen?|zahlreichen?|verschiedenen?|einzelnen?|bestimmten|ausgew[äa]hlten?|teilnehmenden?|(einem )?teil(en)?|some|many|(?<!the )most|several|certain|selected|participating|various|numerous|a few|not all|part|sommige|veel|meeste|enkele|verschillende|bepaalde|geselecteerde|deelnemende|niet (in )?alle|certains|plusieurs|plupart|beaucoup|quelques|quelques-uns|nombreux|pas (dans )?tous)";
/** Whoever says so ("Viele Gäste unseres Restaurants") is no branch. */
const NAME =
  "((?!g[äa]sten?|guests?|people|leuten?|menschen|kunden|customers|clients|gasten|mensen|jahren?|years)[^\\s,;:–]+ ){0,2}";

/** "Einige unserer Filialen, z. B. in Ulm, bieten …", "Je nach Standort …": the whole sentence. */
const FIRM = words(
  `${HOW_MANY} ([^\\s,;]+-)?${CHAINED}`,
  `${HOW_MANY} ((von|of|van|de) )?(unser(er|en|e)|our|onze|nos) (\\S+ )?(\\S+-)?${BRANCHES}`,
  "je nach (standort|filiale|restaurant|haus|betrieb|markt)|standortabh[äa]ngig",
  "(depending on|varies by|vary by) (the |your )?(location|restaurant|branch|store)",
  "afhankelijk van (de |het )?(locatie|vestiging|restaurant)",
  "(selon|suivant) (les? |l.)?(restaurant|[ée]tablissement|lieu|magasin)s?",
);
/** "Unser neues Schwesterrestaurant", "Bei unserem Partnerhotel", but not "Partnerhotel des ADFC". */
const SISTER = words(
  "schwester-?(hotel|haus|häuser|restaurant|betrieb|lokal|caf[ée])\\p{L}*",
  "(unser\\p{L}*|im|in|beim?|our|the|ons|onze|notre|nos) (\\S+ )?partner-?(hotel|haus|häuser|restaurant|betrieb|lokal)\\p{L}*",
  "(sister|partner) (hotel|restaurant|property|properties|house|pub|caf[ée])s?",
  "zuster-?(hotel|restaurant)s?|(h[ôo]tel|restaurant|caf[ée]|établissement)s? (partenaire|s[œo]e?ur)s?",
);

/** Another business. ("Nebenan im Hof", "im Wintergarten nebenan" is the same house's.) */
const BUSINESS =
  "[\\p{L}-]*(caf[ée]|restaurant|b[äa]ckerei|b[äa]cker|metzgerei|konditorei|pizzeria|trattoria|gasthaus|gasthof|wirtshaus|gastst[äa]tte|brauhaus|brauerei|biergarten|lokal|laden|gesch[äa]ft|imbiss|kiosk|eisdiele|hotel|pension|museum|kino|bistro|bar|kneipe|supermarkt|fitnessstudio|schwimmbad|hallenbad|freibad|kirche|theater|bakery|cinema|pub|diner|church|gym|shop|store|supermarket|bakkerij|bakker|slager|baker|butcher|boucherie|p[âa]tisserie|winkel|bioscoop|zwembad|kerk|eetcaf[ée]|boulangerie|brasserie|église|cinéma|piscine)";
const NEXT_TO_US =
  "(?:(?:neben|gegenüber von) uns|(?:next to|beside|opposite) us|(?:naast|tegenover) ons|(?:à côté|en face) de (?:nous|chez nous))";
const NEXT_DOOR = `(${NEXT_TO_US}|gegenüber|nebenan|daneben|um die ecke|across the (street|road)|next door|around the corner|hiernaast|ernaast|ertegenover|om de hoek|d'à côté|à côté|d'en face|en face)`;
const ONE = "(ein|eine|einen|das|die|der|a|an|the|een|het|une?|le|la)";
const STANDS =
  "((be)?findet sich|befinden sich|liegt|ist|gibt es|es gibt|finden sie|findest du|hat|zit|zitten|there is|there['’]s|er is|you will find|you['’]ll find|is|is er|vindt u|vind je|il y a|se trouve)";
/** "Dein Café nebenan", "Wir sind die Bar um die Ecke": that is this place. */
const OURS =
  "(?<!(?<!\\p{L})(dein\\p{L}*|ihr|ihre|ihrem|ihrer|euer|eure\\p{L}*|unser\\p{L}*|your|our|jouw|je|uw|ons|onze|votre|ton|ta|notre|wir sind|we are|we['’]re) (\\S+ )?)";
/** "Das benachbarte Restaurant", "a neighbouring cafe", but not "unser angrenzendes Restaurant". */
const BESIDE_US = `${OURS}(benachbart|angrenzend|nahe ?gelegen|umliegend|neighbou?ring|adjacent|adjoining|naburig|nabijgelegen|aangrenzend|omliggend)\\p{L}*(?! \\S+ (?:(?:of|in|von|van|de) )?(?:our|unser\\p{L}*|ons|onze|notre)(?!\\p{L}))`;
/** (The view of a church over there is ours, and "gegenüber dem Bahnhof" is where we are.) */
const NEIGHBOUR = words(
  `${OURS}(?<!(view of|views of|blick auf|ausblick auf|vue sur|uitzicht op) (\\S+ )?)${BUSINESS} (\\S+ )?${NEXT_DOOR}(?! (dem|der|des|vom|von|from|of|to|van|du|de)(?!\\p{L}))`,
  `(nebenan|gegenüber|next door|hiernaast) (im|in der|in dem|beim|bei der|in the|at the|in het|in de|bij) (\\S+ )?${BUSINESS}`,
  // "Direkt gegenüber befindet sich ein Café, das …"
  `${NEXT_DOOR} (\\S+ )?${STANDS} ${ONE} (\\S+ )?${BUSINESS}`,
  // "Opposite us, a cafe serves …"
  `${NEXT_TO_US},? (${STANDS} )?${ONE} (\\S+ )?${BUSINESS}`,
);

const NEAR =
  "([\\p{L}]*nähe|umgebung|zu fuß|fußläufig|gehminuten|nearby|near|nahe|close (?:by|to)|walking distance|around|in de buurt|loopafstand|omgeving|proximité|près (?:de|des)|à pied|aux alentours)";
const PLURAL =
  "[\\p{L}-]*(caf[ée]s|restaurants|bars|hotels|kneipen|b[äa]ckereien|lokale|gesch[äa]fte|l[äa]den|pubs|shops|stores|bakeries|bakkerijen|winkels|boulangeries)";
/** "Frühstück gibt es in einem Café in der Nähe", "Restaurants nearby offer …" */
const IN_A = `(in|bei|at|dans) (einem|einer|an?|een|une?|the) (\\S+ )?${BUSINESS}`;
const AROUND = words(
  `${BESIDE_US} (\\S+ )?(${BUSINESS}|${PLURAL})`,
  `${BUSINESS} voisine?`,
  `${STANDS} ${ONE} (\\S+ )?${BUSINESS} (\\S+ ){0,2}${NEAR}(?! (dem|der|des|vom|von|from|of|to|van|du|de)(?!\\p{L}))`,
  `${NEAR} ${STANDS} ${ONE} (\\S+ )?${BUSINESS}`,
  `(${IN_A}|${PLURAL}) (\\S+ ){0,2}${NEAR}`,
  `${NEAR} (\\S+ ){0,4}(${IN_A}|${PLURAL})`,
);
/** ("…, die Zimmer haben WLAN" begins a sentence of its own, "…, die Frühstück anbieten" doesn't) */
const RELATIVE = `(?!(?:das|die|der) [^\\s,;:]+ (?:haben|hat|sind|ist|bieten|bietet|verfügen|verfügt|liegen|liegt)(?!\\p{L})(?=\\s))(?:das|die|der|wo|in (?:dem|der|denen)(?! (?:\\S+ )?(?:nähe|umgebung|nachbarschaft|altstadt|innenstadt))|which|where|that|who|dat|waar|où|qui)`;
const VERB =
  "(bietet|bieten|hat|haben|verfügt|verfügen|gibt|ist|sind|serviert|servieren|offers?|has|have|serves?|is|are|provides?|features?|we|wir|biedt|heeft|is|zijn|propose|offre|a|est)";
const WITH =
  "(?:mit|with|that|which|where|wo|die|met|avec|qui|serving|offering|offers?|serves?|ha[sv]e|bieten|haben|servieren|in|for|für)";
/** What comes behind tells of those places after all: "nahe Restaurants, die …". */
const TELLS = `(?! ${WITH}(?!\\p{L})|, ${RELATIVE}(?!\\p{L}))`;
/** "Ruhige Lage in der Nähe von Restaurants": where this place is, not what they have. */
const WHERE_WE_ARE = new RegExp(
  `(?<!\\p{L})(in der (?:unmittelbaren |direkten )?nähe (?:von|zu)|nahe|near(?: to)?|close to|(?:within )?(?:easy )?walking distance (?:of|to|from)|(?:in de buurt|op loopafstand) van|(?:à proximité|près) (?:de|des)) (?:[^\\s,;:]+ ){0,3}?${PLURAL}(?: (?:and|und|en|et|&|sowie) (?!${VERB}(?!\\p{L}))(?:[^\\s,;:]+ )?(?!${WITH}(?!\\p{L}))\\p{L}+(?!\\p{L})${TELLS}|(?!\\p{L}| (?:and|und|en|et|&|sowie) )${TELLS})`,
  "giu",
);
/** "Viele Enchilada Restaurants bieten …". (But "wie in vielen Restaurants auch bei uns") */
const MANY = `${HOW_MANY} ${NAME}([^\\s,;:–]+-)?${BRANCHES}`;
const SOME = words(
  `(?<!(?:wie|like|als|than|unlike|comme|zoals|dan|contrairement à)(?: (?:in|bei|at|dans|bij|die|den|de|la))* )${MANY}`,
);

/** Where something new begins: "close to many restaurants | and offers …", "Ruhige Lage | mit vielen Restaurants". */
const CUT = new RegExp(
  // (not at "ein Café, das Frühstück anbietet")
  `[;:–|•]|(?<!(?<!\\p{L})${NEXT_TO_US}(?=,))(?<!(?<!\\p{L})(?:${BUSINESS}|${PLURAL})(?: [^\\s,;:]+){0,3}(?=, ${RELATIVE}(?!\\p{L}))),|\\s(?=(?:und|and|en|et|sowie) (?:(?:${VERB}|${HOW_MANY}|close|near|nahe|surrounded)(?!\\p{L}))|(?:mit|with|met|avec) ${HOW_MANY}(?!\\p{L}))`,
  "giu",
);
const LED = new RegExp(
  `^\\P{L}*((in|bei|at|dans|bij|die|den|der|ja|yes) )*${HOW_MANY}(?!\\p{L})`,
  "iu",
);

const OUR_OWN = /(?<!\p{L})(?:unser\p{L}*|our|ons|onze|notre|nos)(?!\p{L})/iu;
/** The part of the sentence that says it: `at` is where the words stand. */
function breath(s: string, at: number): string {
  const cuts = [...s.matchAll(CUT)]
    .map((m) => ({ at: m.index, goesOn: /^\s/.test(m[0]) || m[0] === "" }))
    .filter(({ at: cut, goesOn }, i, all) => {
      // ("Viele Restaurants haben Terrassen und bieten WLAN": still about them)
      const start = all[i - 1]?.at ?? -1;
      return !(goesOn && LED.test(s.slice(start + 1, cut)) && VERB_NEXT.test(s.slice(cut)));
    });
  const from = cuts.findLast((c) => c.at < at)?.at ?? -1;
  const to = cuts.find((c) => c.at >= at)?.at ?? s.length;
  return s.slice(from + 1, to);
}
const VERB_NEXT = new RegExp(`^\\s(?:und|and|en|et|sowie) ${VERB}(?!\\p{L})`, "iu");

/** Whether the words at `at` are about other places than this one. */
export function aboutOthers(s: string, at: number): boolean {
  if (FIRM.test(s) || SISTER.test(s)) return true;
  // ("close to vegan restaurants")
  for (const m of s.matchAll(WHERE_WE_ARE))
    if (m.index <= at && at < m.index + m[0].length && !OUR_OWN.test(m[0])) return true;
  const said = breath(s, at).replace(WHERE_WE_ARE, " ");
  return [SOME, NEIGHBOUR, AROUND].some((re) => re.test(said));
}
/** Whether any of it is. */
export const namesOthers = (s: string): boolean =>
  [FIRM, SISTER, SOME, NEIGHBOUR, AROUND].some((re) => re.test(s.replace(WHERE_WE_ARE, " ")));

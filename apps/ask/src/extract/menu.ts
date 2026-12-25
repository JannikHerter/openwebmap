import type { Doc } from "../crawl/site.ts";
import { type Course, type Dish, quote } from "../facts.ts";

/**
 * Dishes with their prices from a menu's text. Menus come as "name, description, price" or
 * "name, price, description", one per line or glued together, so the price is the anchor and
 * the words around it are the dish. Pure.
 */

/**
 * "12,90", "€ 12.90", "12,–"; whole euros ("11 €") only with their sign, "3, 11" are allergens.
 * Francs and pounds are worth about as much; what a crown or a złoty buys these rules don't know.
 * ("Fr. 11.30" is a Friday.)
 */
const PRICE =
  /(?<![\d.,])(?:(?:(?:€|£|\bchf|\bsfr\.)\s?)?(\d{1,3})[.,](\d{2}|\s?-{1,2}|\s?–)(?:\s?(?:€|eur\b|euro\b|chf\b))?|(\d{1,3})\s?(?:€|euro\b|chf\b)|(?:£|\bchf)\s?(\d{1,3}))(?![\d.,]*\d)/giu;
const MONEY = /€|\beur(o)?\b|£|\bchf\b|\bsfr\./i;

/**
 * "Kinderkarte", "Für unsere Kleinen", "Kleine Gäste", "Für kleine Piraten", "Pour les petits". But
 * "Unsere kleine Mittagskarte", "Unsere kleinen Klassiker" and "Für den kleinen Hunger" are for all.
 */
const KIDS_PART =
  /kinder|\bkids\b|children|enfants?(?!\p{L})|bambin[io]|\bbimb[io]|\bjunior|j[üu]ngste|jongsten|(f[üu]r|unsere|alle|die) (die |unsere |alle )?kleinen\W*$|f[üu]r ((die |unsere |alle )?kleinen|kleine) (?!\p{L}*(hunger|appetit|portion|gericht|preis|karte|speise|geld|gruppe|gesellschaft|feier|runde|pause|auszeit|moment|snack|fest|k[üu]che|genuss|genüsse|sünde|budget|anl[aä]ss))\p{L}+\W*$|(voor|onze) (de |onze |alle )?kleine (gasten|eters|vrienden|\p{L}*kids|piraten|prins\p{L}*|ridders|fijnproevers|smulpapen)\W*$|kleine[nr]? (g[äa]st|gasten|esser|eters|leute|racker|feinschmecker|freunde|genie(ß|ss)er|piraten|prinz|held|entdecker|ritter|indianer)|little (ones|guests)|(pour|nos|les) (les )?(plus )?petits(?!\p{L})\W*$|petits (gourmets|gourmands|bouts|loups|monstres|convives)|kleintjes/iu;
/** A plate to take from the parents' ones: it stands on the children's menu, or right below it. */
const SHARED_PLATE = /r[äa]uberteller|^\W*kinderportion(en)?\W*$/iu;

/** Headings of a menu's parts, in the languages menus here are printed in. */
const COURSES: Array<[RegExp, Course]> = [
  [
    /kaffee|coffee|hei(ß|ss)getr[äa]nke|hei(ß|ss)es|warme getr[äa]nke|caff[èe]|espresso|warme dranken|boissons chaudes/i,
    "coffee",
  ],
  [
    /getr[äa]nke|alkohol|(?<!sch)wein|bier|drinks|cocktail|longdrink|spirituosen|limonad|s[äa]fte|softdrink|aperitif|aperitivo|spritz|whisk|\bgin\b|\brum\b|vodka|schn[äa]ps|digestif|\btee\b|dranken|bieren|(?<!z)wijn|boissons|\bvins?\b|bevande|\bvini\b|birr[ae]|sekt|champagn|shots|mineralwasser|smoothie|milkshake/i,
    "drink",
  ],
  [KIDS_PART, "kids"],
  [
    /vorspeise|starter|antipast|suppe|soups?\b|zuppe|entr[ée]es|voorgerecht|appetizer|kleine gerichte|kleine[nr]? hunger|kleinigkeit|tapas|mezze|meze\b|snacks?\b|fingerfood/i,
    "starter",
  ],
  [
    /dessert|nachspeise|nachtisch|\beis\b|eisbecher|dolc[ei]|s[üu](ß|ss)es|s[üu](ß|ss)speise|kuchen|torten|nagerecht|sweets|geb[äa]ck/i,
    "dessert",
  ],
  [
    /beilage|side ?dish|\bsides\b|extras?\b|contorni|so(ß|ss)en|saucen|\bdips?\b|zutaten|bijgerecht|toppings?|aufpreis|accompagnement/i,
    "side",
  ],
  [/fr[üu]hst[üu]ck|breakfast|brunch|ontbijt|petit[- ]d[ée]jeuner/i, "breakfast"],
  [
    /platte|party|catering|buffet|f[üu]r (2|zwei|4|vier) personen|gutschein|men[üu]s? f[üu]r|jumbo|familie/i,
    "party",
  ],
  [
    /hauptgericht|hauptspeise|main (course|dish)|mains\b|hoofdgerecht|\bplats\b|secondi|\bprimi\b|pizz|pasta|nudel|burger|schnitzel|vom (schwein|lamm|rind|kalb|huhn|gefl[üu]gel|grill)|schwein(e(gerichte|fleisch))?$|fleisch|fisch|steak|curry|curries|gerichte|salate|insalat|pinsa|bowls?\b|flammkuchen|wok|sushi|d[öo]ner|vom grill|^(rind|schwein|lamm|kalb|gefl[üu]gel|huhn|pute|wild)$|schw[äa]bisch|maultaschen|sp[äa]tzle|vegetarisch|vegan|speisen|mittagstisch|tagesessen|reisgerichte|spezialit/i,
    "main",
  ],
];

/** Drinks and extras under a wrong or missing heading. */
const DRINK =
  /\b0[.,]\d{1,2}\s?(l|cl|ltr)?\b|\b\d{1,2}\s?cl\b|\bflasche\b|\bglas\b|\bcola\b|fanta|sprite|mineralwasser|apfelsaft|schorle|\bpils\b|weizen(bier)?\b|\bhelles\b|radler|spezi\b|red ?bull|spritz|\bgin\b|prosecco|riesling|chardonnay|merlot|primitivo|limonade|ayran|\beistee\b|\btee\b|\btea\b|hugo\b|aperol|\bma(ß(?![a-zäöü])|ss\b)|\brum\b|\bsoda(wasser)?\b|schaumwein|martini|campari/i;
const COFFEE =
  /cappuccino|latte|espresso|caf[eé] cr[eè]me|milchkaffee|americano|flat white|\bkaffee\b(?! (und|&))|filterkaffee|\bkoffie\b/i;
const EXTRA = /^(\+|mit\b|zzgl|aufpreis|extra|portion|zusätzlich|pfand|inkl)/i;
/** "glutenfreie Pizza Aufpreis 3 €", "Burger + 4,90 €": what is added to a price, not a price. */
const SURCHARGE =
  /(\+|(?<!\p{L})(auf|mehr)preis|(?<!\p{L})(zzgl|zuz[üu]gl(ich)?|plus|aufschlag|surcharge|suppl([ée]ment)?|toeslag|meerprijs)\.?)\s*(von|of|de|van)?[\s(:]*(€|eur|euro)?\s*$/iu;
/** "Frühstück Plus 12,50 €" is called that, "Käse plus 1,50 €" costs more. */
const CALLED_PLUS =
  /(frühstück|brunch|breakfast|ontbijt|menüs?|menu|paket|buffet) plus[\s:]*(€|eur)?\s*$/iu;
const isPlus = (text: string, price: number) =>
  CALLED_PLUS.test(text) || (price >= 7.5 && /\p{L}{3} Plus[\s:]*(€|EUR)?\s*$/u.test(text));
/** "1,50 € mehr", but "12,90 € Mehr erfahren", "8,50 € extra Käse 1,50 €". */
const MORE_FOR =
  /^\s*(€|euro?)?\s*(mehr|extra|more)\s*([.,;:!)*|]|(für|for|voor|pour|bij)(?!\p{L})|$)/iu;
/** "2,50 € Aufpreis pro Pizza" */
const ON_TOP =
  /^\s*(€|euro?)?\s*(aufpreis|aufschlag|zuschlag|en plus|en suppl[ée]ment|surcharge|toeslag|meerprijs)(?!\p{L})/iu;
const ON_WHAT =
  /(aufpreis|schlag|plus|ment|surcharge|toeslag|prijs) (pro|je|zum|zur|f[üu]r|per|du|pour|voor|bij)(?!\p{L})/iu;
/** What goes into a coffee isn't one: "mit Cappuccino 1,20", "verfeinern Sie Ihren Kaffee mit …". */
const ADDED = /^(…\s*)?(\+|mit |with |aufpreis|extra )|verfeiner|\b(flavou?r|sirup|syrup)s?\b/i;
const NOT_FOOD =
  /gutschein|versand|eintritt|miete|pro (stunde|person|nacht|tag)|\bkurs\b|ticket|lieferung|mindestbestell|bestellwert|kaution|geb[üu]hr|parken|umsatz|warenkorb|rabatt|geschenk|kg\b|spende|mitglied|konzert(?!men[üu]|teller)|concerts?\b|live-?musi[ck]|lesung|pubquiz|open mic|karaoke|flohmarkt|\bvvk\b|vorverkauf|abendkasse|erm[äa](ß|ss)igt|^\W*erm\.|^\W*(jan|feb|m[äa]r|mrz|apr|mai|jun|jul|aug|sept?|okt|nov|dez)\.?$/i;

const TIME_OR_DATE = /\buhr\b|\bjahre?\b|\btel\b|telefon|januar|februar|\bbis\b.*\d|^eur$|öffnung/i;

/** Not a price but opening hours, a day or allergens: "11.30 - 14.00", "12.00 Uhr", "ab 15.00", "7.30pm", "am 24.12.". */
const CLOCK_BEHIND =
  /^\.?\s*(uhr|h|am|pm|a\.m|p\.m|noon|heures?|uur)(?!\p{L})|^\s*(uhr\s*)?(-|–|—|bis|to|until|till|tot|à)\s*\d{1,2}([.:]\d\d|\s?(uhr|h|am|pm)(?!\p{L}))/iu;
const CLOCK_BEFORE =
  /\d{1,2}([.:]\d\d)?\s*(uhr|h|am|pm)?\s*(-|–|—|bis|to|until|till|tot|à)\s*$|(?<!\p{L})(ab|von|um|bis|from|at|until|till|vanaf|tot|dès|à|check-?(in|out))\s*:?\s*$/iu;
const DAY_NAME =
  /(?<!\p{L})((mon|diens|donners|frei|sams|sonn|feier)tag(abend)?s?|mittwochs?|sonnabends?|(mon|tues|wednes|thurs|fri|satur|sun)days?|(maan|dins|woens|donder|vrij|zater|zon)dag|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|täglich|daily|dagelijks|werktags|wochenende?|weekends?|mo|di|mi|do|fr|sa|so|mon|tue|wed|thu|fri|sat|sun)\.?(?!\p{L})/giu;
function isOther(line: string, m: RegExpExecArray, before: string): boolean {
  if (MONEY.test(m[0]) || /eur(o)?\s*$/i.test(before)) return false;
  const [hour, minute] = [Number(m[1]), Number(m[2])];
  // (no price begins with a nought, but "09.30" and "03.12." do; and "Tagliatelle 10,12" are its
  // allergens, "am 24.12" is a day: prices end in 0, 5 or 9)
  if (/^0\d|\d[1-46-8]$/.test(m[0].trim()) && m[2]) return true;
  const behind = line.slice(m.index + m[0].length);
  // "11,30 - 14,00 Uhr"
  if (/^\s*((-|–|—|bis)\s*\d{1,2}([,.:]\d\d)?\s*)?uhr(?!\p{L})/iu.test(behind)) return true;
  if (!m[0].includes(".") || !(hour <= 31) || !(minute < 60)) return false;
  // "Weinabend 15.10."
  if (/^\.(?!\d)/.test(behind) && minute >= 1 && minute <= 12) return true;
  if (hour > 24) return false;
  if (CLOCK_BEHIND.test(behind)) return true;
  // ("ab 8.90" is a price, "ab 15.00" is not)
  return CLOCK_BEFORE.test(before) && (minute % 15 === 0 || /\d\s*\S*\s*$/.test(before));
}

export const VEGAN = /\bvegan(e[rnms]?)?\b|\bv[ée]g[ée]tal|\bveganistisch/i;
export const VEGETARIAN = /\bvegetari|\bveggie|\bv[ée]g[ée]tarien/i;

/** "vegane Hähnchenalternative", "veganer Mozzarella": no chicken and no cheese. */
const INSTEAD =
  /\b(vegan|veggie|vegetarisch|v[ée]g[ée]tarien)\w*\s+[\p{L}-]+(\s[\p{Lu}][\p{L}-]+)?/giu;
const MEAT =
  /rind|h[äa]hnch|h[üu]hn|chicken|poulet|kip\b|\bente|\bduck|gans\b|pute|truthahn|turkey|schwein|\bpork|\bham\b|schinken|speck|bacon|salami|wurst|w[üu]rst|fleisch|\bbeef|\bsteak|lamm|lamb|kalb|hack|chorizo|leber|lachs|salmon|zalm|thun|tuna|fisch|\bfish|forelle|garnele|shrimp|scampi|prawn|krabbe|pulpo|calamar|tintenfisch|unagi|surimi|sardelle|muschel|merguez|d[öo]ner|gyros|souvlaki|schnitzel|rostbraten|braten\b|carne|pollo/i;
const ANIMAL =
  /k[äa]se|cheese|kaas\b|fromage|mozzarella|gorgonzola|parmesan|feta|gouda|paneer|ricotta|halloumi|mascarpone|latte|honig|honey|miel\b|\beier\b|\bei\b|\begg|spiegelei|r[üu]hrei|sahne|rahm|cream|joghurt|yogh?urt|tzatziki|quark|butter(?!nut)|milch|\bmilk|baileys/i;
/** "Pommes und vegane Mayo": that is the mayonnaise. */
const BESIDES =
  /(?:\b(?:und|mit|and|with|en|met|et|avec)|[&+])\s+(?:hausgemachte[rnms]?\s+)?vegan\w*\s+(?:majo|mayo|dip|so(?:ß|ss)e|sauce|aioli)[\p{L}]*/giu;
/** "Vegetarisch oder vegan" says that one of the two is meant. */
const EITHER = /vegetari\w*\W{1,4}(oder|und|or|and|of|en|ou|et)?\W{0,3}vegan/i;

/**
 * Whether a dish's own words call it that. The heading above and the lines around it don't count:
 * "vegan" printed next to a chicken curry has been the usual mistake.
 */
function called(menuName: string, menuText: string, word: RegExp, never: RegExp): boolean {
  const [name = "", own = ""] = [menuName, menuText].map((text) =>
    text.replace(BESIDES, "").replace(NO_DIET, " ").replace(DIET_NO, " "),
  );
  if (word.test(name)) return !never.test(name.replace(INSTEAD, ""));
  return word.test(own) && !EITHER.test(own) && !never.test(own.replace(INSTEAD, ""));
}

/**
 * "(nicht vegan)", "not suitable for vegetarians", "weder vegan noch …": up to four words in
 * between, so that no wording proves the opposite. But not "nicht nur vegan", "nicht scharf vegan".
 */
const NO_DIET =
  /(?<!\p{L})(?:(?:weder|neither|ni)(?!\p{L})[^.;()\n]{0,60}|(?:nicht|not|niet|non|no|kein\p{L}*|geen|pas|nie|never|leider|nor|un(?:geeignet|suitable)|ongeschikt)(?:\s+|-)(?:(?!nur|only|just|alleen|seulement|scharf|spicy|pikant|pittig|epic|piquant|fleisch|meat|viande|vlees|chicken|zu(?!\p{L})|too)(?:\p{L}[\p{L}'’-]*|\d+\s?%)\s+){0,4})(?:vegan|vegetar|veggie|v[ée]g[ée]t)\p{L}*/giu;
/** "vegan: nein", "vegan leider nicht", "vegan auf Wunsch nicht möglich". But "vegan nicht scharf" */
const DIET_NO =
  /(?<!\p{L})(?:vegan|vegetar|veggie|v[ée]g[ée]t)\p{L}*[\s:=?–-]*(?:(?:nein|no|nee|non)(?![\s-]*\p{L})|(?:(?:leider|unfortunately|helaas|momentan|derzeit|zurzeit|auch|(?:auf|on|op|sur)\s+(?:wunsch|anfrage|request|demande|aanvraag|verzoek))\s+){0,2}(?:nicht|not|niet|pas)(?!\s*\p{L}|\s+\d)|(?:\p{L}+\s+){0,3}(?:nicht|not|niet|pas|non)\s+(?:m[öo]glich|verf[üu]gbar|erh[äa]ltlich|lieferbar|bestellbar|machbar|vorhanden|geeignet|possible|available|suitable|mogelijk|verkrijgbaar|leverbaar|geschikt|disponible|adapt[ée])|\s+(?:leider\s+)?un(?:geeignet|suitable|available))/giu;
/** A few words on both sides of `at`. */
const around = (text: string, at: number) => {
  const from = at < 25 ? 0 : text.indexOf(" ", at - 25) + 1;
  return text.slice(Math.min(from, at), at + 40).trim();
};

/** What is in a dish rather than what it is called. */
const DESCRIPTION = /^(mit|with|met|avec|aus|auf|dazu|serviert|\p{Ll}|\d+ )|,.*,|.{60}/u;
/** "Butter Chicken G, E" and "v Knoblauchbrot" without what the law wants said about them. */
const bare = (line: string) =>
  line
    .replace(/^\(?v[eg]?g?\)?\s+(?=\p{Lu})/iu, "")
    .replace(/[\s(]+(\d{1,2}|[a-zA-Z])(\s?[,;+]\s?(\d{1,2}|[a-zA-Z]))*\s?\)?$/u, "") || line;
const isNumbered = (line: string) => NUMBERED.test(line) || TWO_DIGITS.test(line);
const isDescription = (line: string) => !isNumbered(line) && DESCRIPTION.test(bare(line));
const saysWhatsIn = (line: string) => !isNumbered(line) && WHATS_IN.test(bare(line));
/** "Pommes und Salat" below "Wiener Schnitzel". (Below "Beilagen" or "Pasta" it is a dish.) */
const isSidesOf = (above: string, line: string) =>
  ONLY_SIDES.test(bare(line)) &&
  !ONLY_SIDES.test(bare(above)) &&
  // ("Flädlesuppe" above "Brot", but not "Suppen")
  (/\p{L}{3}-?(suppe|salat|soup|salad|br[üu]he)$/iu.test(bare(above)) ||
    // ("Maultaschen" above "Kartoffelsalat" may be a heading, above "Reis und Brokkoli" it is none)
    (isMeal({ name: above })
      ? [above, line].some((l) => /\p{L}{3}\P{L}+\p{L}{3}/u.test(bare(l)))
      : !courseOf(above)));
/** "Pommes und Salat", "Kartoffelsalat", "Käsespätzle und Salat": what a dish comes with. */
const PLAIN_SIDE = `(?:pommes(?: frites)?|frites|fries|chips|friet(?:en)?|kroketten|croquettes|wedges|(?:basmati|duft|butter)?reis|rice|rijst|riz|(?:brat|salz|butter|back|petersilien|rosmarin)?kartoffeln|kartoffel(?:salat|p[üu]ree|brei|stampf|gratin|r[öo]sti)|r[öo]sti|potatoes|(?:gemischter |gr[üu]ner |kleiner )?(?:blatt|beilagen|kraut|gurken)?salat|salad|salade|sla|(?:gegrilltes |buntes |frisches |mediterranes )?(?:saison|grill|wok|pfannen|butter|ofen)?gem[üu]se|vegetables|l[ée]gumes|groenten|brokkoli|bohnen|speckbohnen|rotkohl|blaukraut|sauerkraut|brot|baguette|bread)`;
const ANY_SIDE = `(?:${PLAIN_SIDE}|(?:k[äa]se|butter|eier)?sp[äa]tzle|(?:band|butter)?nudeln|(?:semmel|serviette?n|kartoffel)?kn[öo]del|noodles|pasta)`;
const AND = String.raw`(?:\s*(?:und|oder|and|or|en|of|et|ou|&|\+|,)\s*)`;
const ONLY_SIDES = new RegExp(
  `^(?:${PLAIN_SIDE}|${ANY_SIDE}(?:${AND}${ANY_SIDE})*${AND}${PLAIN_SIDE}|${PLAIN_SIDE}(?:${AND}${ANY_SIDE})+)$`,
  "iu",
);
/** The same, also as "Mit Reis", "Maronen | Sahne | Zwiebeln", "(scharf)", "Serviert mit Reis". */
const WHATS_IN = new RegExp(
  `${DESCRIPTION.source}|^(Mit|With|Met|Avec|Aus|Auf|Dazu|Serviert|Served|Servi)\\s|^\\(|\\s[|·.]\\s.*\\s[|·.]\\s`,
  "u",
);
/** "#M17 Fisch Curry", "16 - LEAFY BEEF", "171. Frühlingsrollen", "501 Chicken Korma" */
const NUMBERED =
  /^\W{0,2}(nr\.?\s*)?(#\s?[a-z]{0,2}\d{1,3}[a-z]?(?![\p{L}\d])|[a-z]{1,2}\d{1,3}[a-z]?(?![\p{L}\d])[.):]?|\d{1,3}[a-z]?(\s?[.):…]+(?!\d)|\s[-–]\s)|\d{3}(?=\s))\s*\p{L}/iu;
/** "PIDE" above "Pide Hackfleisch", "BIERE" above "Export (0,5 l)" */
const isHeadingOf = (above: string, line: string) => {
  const [kind, name] = [above, line].map((l) => l.toLowerCase().split(/\P{L}+/u)[0] ?? "");
  return (
    above !== line &&
    IN_CAPITALS.test(above) &&
    !IN_CAPITALS.test(line) &&
    !saysWhatsIn(line) &&
    ((!!kind && !!name?.startsWith(kind)) || (!!courseOf(above) && !isMeal({ name: above })))
  );
};
/**
 * Which of the lines between two prices is the name: the first ("Pizza Salami / mit Oregano /
 * 8,50 €"), or the last, below what is in the dish before. `undefined`: they don't say.
 */
function nameAt(between: string[]): "first" | "last" | undefined {
  // (the letters for allergens stand behind the name here, and behind what is in it there)
  const [a, z] = [bare(between[0] ?? ""), bare(between.at(-1) ?? "")];
  if (isHeadingOf(a, z)) return "last";
  for (const is of [NUMBERED, TWO_DIGITS, IN_CAPITALS])
    if (is.test(a) !== is.test(z)) return is.test(a) ? "first" : "last";
  if (isSidesOf(a, z)) return "first";
  if (saysWhatsIn(a) !== saysWhatsIn(z)) return saysWhatsIn(a) ? "last" : "first";
  const [short, long] = a.length < z.length ? [a, z] : [z, a];
  if (long.length < 30 || long.length < 1.8 * short.length) return undefined;
  return short === a ? "first" : "last";
}
/** "11 Tandoori Mushrooms", but not "10 Stück" */
const TWO_DIGITS =
  /^\d{2,3}\s+(?!St(ü|k|\.)|Scheiben|Personen|Teile|Pcs|Pieces|ML|CL|CM|KG)(?=\p{Lu}\p{L}{2})/u;
/** "30 cm", "ca. 250 g", "0,5 l", "6 Stück" */
const HOW_MUCH =
  /^\W*(ca\.?\s*|je\s*|[øØ]\s*)?\d+([.,]\d+)?\s?(cm|g|gr|gramm|kg|ml|cl|l|ltr|liter|st|stk|stück|stücke|pcs|pieces|scheiben|teile)\.?\W*$/iu;
const IN_CAPITALS = /^[^\p{Ll}]*\p{Lu}{4}[^\p{Ll}]*$/u;

/** "klein 2,50 €" under "Kaffee": the heading is the name. */
const SIZE =
  /^(kleine?|gro(ß|ss)e?|normale?|mittel|small|medium|large|regular|einfach|doppelt|tasse|kännchen|glas|portion)\W*$/i;

const KIDS = /\bkinder|r[äa]uberteller|\bkids?\b|\bkleine g[äa]ste|\benfants?\b|\bchildren/i;
const SHOP = /^(normaler|regul[äa]rer|verkaufs|sonder)?\s*-?preis$|^(einzel)?preis je$/i;

/** Lines that a shop system puts under every price. */
const NOISE =
  /^(allergene?\b.*|zusatzstoffe?\b.*|inkl\.|zzgl\.|in den warenkorb|ausw[äa]hlen|details|((weitere|alle|mehr) )?(anzeigen|ansehen)|mehr( (anzeigen|lesen|erfahren|infos?|laden|dazu))?|weiterlesen|(show|read|view|load) (more|all|less)|(meer|alles) (lezen|tonen|bekijken)|(voir|en savoir|lire) (plus|tout|la suite)|neu|bio|scharf|vegan|vegetarisch|\(?[a-z0-9]{1,2}(\s?[,;+/|]\s?[a-z0-9]{1,2})*\)?|\W*)$/i;

/** "ACGM" */
const ALLERGENS = /^(?=[A-R]{2})A?B?C?D?E?F?G?H?I?J?K?L?M?N?O?P?Q?R?$/;

const clean = (s: string) =>
  s
    .replace(/\.{3,}|_{3,}|…{2,}/g, " ")
    // allergen codes and the dish's number
    .replace(/\([a-z0-9,\s/]{1,40}\)/gi, (codes) => (/[a-z0-9]{3}/i.test(codes) ? codes : " "))
    .replace(/^\s*(?:nr\.?\s*)?\d{1,3}[a-z]?[.)]?\s+(?=\p{L})/iu, "")
    .replace(/[\s,;:|/·•*–-]+$/u, "")
    .replace(/^[\s,;:|/·•*–-]+/u, "")
    .replace(/\s+/g, " ")
    .trim();

const courseOf = (line: string): Course | undefined => {
  // ("Für unsere Kleinen!")
  if (line.length > 48 || (/[.!?]$/.test(line) && !(line.length < 30 && KIDS_PART.test(line))))
    return undefined;
  // ("Dazu gibt es eine Tagessuppe")
  if (/^(dazu|zu|inkl\p{L}*|serviert)[\s.]/iu.test(line)) return undefined;
  return COURSES.find(([re]) => re.test(line))?.[1];
};

const DAY =
  "(?:(?:mon|diens|donners|frei|sams|sonn)tags?|mittwochs?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|(?:maan|dins|woens|donder|vrij|zater|zon)dag|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)";
/** "Dienstag", "MONTAG, 21.12.2026", "Montags ab 15:00 Uhr": what follows is that day's. */
const ON_DAY = new RegExp(
  `^\\W*${DAY}(\\s?[&+,/]\\s?${DAY}|\\s(und|and|en|et)\\s${DAY})?[\\s,·:]*(\\d{1,2}\\.\\s?(\\d{1,2}\\.?|\\p{L}+)\\s?(\\d{2,4})?)?[\\s,]*((ab|from|vanaf|dès)\\s\\d{1,2}([.:]\\d\\d)?(\\suhr|h)?)?\\W*$`,
  "iu",
);
const IS_DAY = new RegExp(`^\\W*${DAY}(?!\\p{L})`, "iu");
/** "Wochenkarte vom 21.12. - 27.12.2026", but not "mittags von 11.30 bis 14.30 Uhr". */
const DATE = String.raw`\d{1,2}\.\s?(?:0?[1-9]|1[0-2])(?!\d|\s?(?:uhr|h)(?!\p{L}))`;
const FROM_TO = new RegExp(
  `(?:woche|mittag|speise|karte|men[uü]|lunch|week).*?(${DATE}).{0,30}?(?:bis|-|–|to|tot|au).{0,20}?(${DATE})`,
  "iu",
);
/** ("Winterkarte vom 1.11. bis 28.2." is a season's, and "Betriebsferien vom … bis …" no menu's.) */
function isThatWeek(line: string): boolean {
  const m = FROM_TO.exec(line);
  if (!m || /ferien|urlaub|geschlossen|holiday|closed|vakantie|vacances|cong[ée]s/i.test(line))
    return false;
  const [from, to] = [m[1], m[2]].map((date) => {
    const [day, month] = (date ?? "").split(".").map(Number);
    return ((month ?? 1) - 1) * 30.4 + (day ?? 1);
  }) as [number, number];
  return (to - from + 365) % 365 <= 15;
}
const WEEKLY_FILE = /[-_/]kw[-_ ]?\d{1,2}(?!\d)/i;
/** "Jeder Burger nur 10,90 €" */
const DEAL =
  /^(jede[rsnm]?|alle|every|each|elke|chaque)\s.*\s(nur|only|f[üu]r|for|slechts|voor|seulement)$/iu;
const HOURS_NEXT =
  /\d\s*(uhr|h)?\s*([-–]|bis|to|tot)\s*\d|geschlossen|ruhetag|closed|gesloten|fermé/iu;
/** "EXTRAS mit Aufpreis: Rahmsoße 2,00 €, Kässpätzle 3,00 €" */
const ADD_ONS =
  /^\W*extras?( (beilagen?|zutaten|toppings?|so(ß|ss)en|saucen|sauces))?\s*:|(?<!ohne |without )\b(mit|gegen) aufpreis\s*:/iu;
/** "Mittags-Menü", "Mittagstisch / Business Lunch", "HAUPTGERICHTE MITTAGS": what follows is lunch. */
const AT_LUNCH =
  /^\W*(alle |unsere? ?|each |weekday |week ?day |daily |our )?(mittags?[- ]?(tisch|karte|men[uü](e|es|s|karte)?|specials?|angebote?|gerichte?|speisen?|speisekarte|essen|empfehlung(en)?|auswahl)|(business|quick|express)[- ]lunch|lunch[- ]?(men[uü](e|es|s|karte|kaart)?|specials?|deals?|time|karte|kaart|gerechten|angebote?|gerichte?|speisen|speisekarte|tisch)?|(menus?|cartes?|formules?|plats?|suggestions?) ((du |de )?midi|(du |de )?d[ée]jeuner)|(mittag|middag|noon|(le )?d[ée]jeuner)(?=\s*(\W*$|:|\(|\d|(ab|von|van|vanaf|mo|di|mi|do|fr|sa|so|ma|wo|vr|za|zo|täglich|montag|dienstag)(?!\p{L})))|(speise|menü)?karte[\s(:–-]+(mittags?|f[üu]r den mittag)(?=\W*$)|la carte du midi|middag(menu|kaart|gerechten)|midi(?=\s*(\W*$|(du|de|en) ))|(mittags|(am|zu) mittag|zur mittagszeit|le midi|’?'?s middags|tussen de middag|at (lunch|noon)|lunchtime)(?=\W*$))(?!\p{L})(?!\s*(und|and|en|et|&|\+|\/|-)\s*(abend|dinner|diner|d[îi]ner))|\smittags:?$/iu;
const NOT_OPEN = /geschlossen|ruhetag|closed|gesloten|ferm[ée]/iu;
/**
 * "Mittagstisch (zur Zeit geschlossen)", "Mittagstisch im Januar geschlossen": there is none. But
 * "Mittagskarte (an Feiertagen geschlossen)", "Mittagstisch (Montag Ruhetag)" are headings, and
 * "Mittag Mo Ruhetag" is hours.
 */
function isShut(line: string): boolean {
  if (!NOT_OPEN.test(line)) return false;
  const aside = /\(([^)]*)\)/u.exec(line)?.[1] ?? "";
  if (NOT_OPEN.test(aside))
    return /wegen|due to/iu.test(aside) || !/\p{L}{2}|\d/u.test(aside.replace(SHUT_NOW, " "));
  if (NOON_FIRST.test(line)) return true;
  const from = OPEN_END.exec(line);
  if (from) return !isShortBreak(from);
  return !(line.search(DAY_NAME) >= 0 || ON_HOLIDAYS.test(line));
}
/** "bis 6.1.", "ab 24.12.", "vom 1.1. bis 31.1." */
const OPEN_END =
  /(?:(\d{1,2})\.\s?(\d{1,2})\.?(?:\d{2,4})?\s*)?(?:bis|ab|seit|until|till|from|since|tot|vanaf|jusqu'au|[-–])\s*(?:zum\s+)?(\d{1,2})\.\s?(\d{1,2})(?!\d|\s*(?:uhr|h|pm|am)(?!\p{L}))/iu;
/** "24.12. bis 6.1.": holidays. Longer than three weeks, or with one end, there may be no lunch. */
function isShortBreak([, day, month, toDay, toMonth]: RegExpExecArray): boolean {
  if (!day || !month) return false;
  const months = (Number(toMonth) - Number(month) + 12) % 12;
  return months * 30 + Number(toDay) - Number(day) <= 21;
}
const SHUT_NOW =
  /(?<!\p{L})(ist|is|est|bleibt|zur ?zeit|derzeit|momentan|aktuell|leider|heute|vor[üu]bergehend|noch|bis auf weiteres|currently|temporarily|today|now|until further notice|nog|momenteel|tijdelijk|vandaag|actuellement|temporairement|geschlossen|closed|gesloten|ferm[ée]e?s?)(?!\p{L})/giu;
const ON_HOLIDAYS =
  /feiertag|holiday|feestdag|f[ée]ri[ée]|abend|evening|avond|soir|night|wochenend|week-?end|gesellschaft|\d{1,2}\.\s?\d{1,2}|\d\s*(uhr|h|pm|am)(?!\p{L})/iu;
const NOON_FIRST =
  /^\W*((am|zu|le|the) )?(mittags?|middag|noon|lunch(time)?|midi|d[ée]jeuner)(?!\p{L}|[- ]*(men[uü]|speci|deal|kaart|karte|tisch))/iu;
const JUST_NOON =
  /^\W*((am |zu )?mittags?|middag|noon|(le )?d[ée]jeuner|zur mittagszeit|le midi|’?'?s middags|tussen de middag|at (lunch|noon)|lunchtime)\W*$/iu;
/** "/uploads/Weinkarte.pdf", "getraenke-11-22.pdf" */
const DRINKS_FILE =
  /(?<!sch)wein(karte|e\b|liste)|getr(ae|a|%c3%a4|a%cc%88|ä)nke|drinks|wine-?(list|card)|cocktail|dranken|boissons|vins\b/i;
const LUNCH_FILE = /(mittag|lunch(?!room)|(?<![a-z])midi(?![a-z]))(?!.{0,8}(abend|dinner|diner))/i;
/** "11:30 - 14:30", "11.00 bis 15 Uhr" */
const LUNCH_HOURS =
  /(?<!\d)1[0-2](([.:]|\s?h\s?)\d\d)?\s*(uhr|h|am)?\s*(-|–|bis|to|tot|à)\s*(1[3-5]|[23](?=\s?pm|[.:]\d\d\s?pm))/iu;
const WHEN_OPEN =
  /brunch|fr[üu]hst|breakfast|ontbijt|d[ée]jeuner|ge(ö|oe)ffnet|öffnung|\bopen|opening|ouvert|horaire|k[üu]che|kitchen|keuken|cuisine/iu;
/** "11:30 - 14:30, 17:00 - 22:00": when it's open. */
const TILL_NIGHT = /(?<!\d)(1[6-9]|2[0-4])([.:h]\d\d)?\s*(uhr|h)?\s*(-|–|bis|to|tot|à|$)/iu;
/** What comes behind the lunch menu on a page with both. */
const NEXT_PART =
  /^\W*((unsere|our|onze|nos) )?(hauptgerichte|hauptspeisen|main (courses|dishes)|mains|hoofdgerechten|plats( principaux)?|diner|d[îi]ners?|abendessen|suppen|vorspeisen|desserts|nachspeisen|getr[äa]nke|soups|starters|drinks|soepen|voorgerechten|nagerechten|dranken|soupes|entr[ée]es|boissons|(speise|abend|haupt)karte|à la carte|dinner)\W*$/iu;
/**
 * "Abends", "Abends Di - Sa 17:30 - 22:00 Uhr", "Unsere Abendkarte ab 17:30 Uhr", "Dinner", "Di - Sa
 * abends 17:30 - 22:00 Uhr": the evening's dishes follow.
 */
const EVENING_HEADING =
  /^\W*((unsere?|our|onze?|nos|notre|la|les?|die|das|the|de|het) )?(abends|(abend|avond)(?=\s*(\W*$|:|\(|\d|(&|und|en) |(ab|von|van|vanaf|mo|di|mi|do|fr|sa|so|ma|wo|vr|za|zo|täglich|montag|dienstag)(?!\p{L})))|(speise|menü)?karte[\s(:–-]+abend(?=\W*$)|abend(karte|essen|men[uü]|gerichte|angebot)|am abend|(menu |carte )?(du |le )soir|soir(?=\s*(:|\W*$|\d))|(((aktuell|klein|gro(ß|ss)|wechselnd)en?|speisen|gerichte|hauptgerichte|hauptspeisen|specials?|(warme )?k[üu]che|(speise|menü)?karte|menü|menus?|cartes?|formules?|plats?|suggestions?|sp[ée]cialit[ée]s|gerechten|kaart|dishes|mains|main courses)[\s(:–-]+){0,2}(am abend|abends|f[üu]r den abend|(du |le )?soir|(du )?d[îi]ner|’?'?s avonds|(in|for) the evening)|((aktuell|klein|gro(ß|ss)|wechselnd)en? )?(abend|avond)-?(karte|kaart|essen|eten|men[uü]|gericht|gerecht|angebot|aanbod|speise|spe[zc]ial|empfehlung|auswahl|suggest|buffet|k[üu]che|service|tisch)\p{L}*|diner[- ]?(men[uü]s?|gerechten|kaart|karte|suggesties)|’?'?s avonds|avondkaart|avondmenu|in the evening|evenings?|(tous )?les soirs|(f[üu]r|zu|zum) (den )?abend|dinerkaart|dinner[- ]?(men[uü](e|es|s|karte)?|karte|angebote?|gerichte?|speisen|specials?)?|diner|d[îi]ners?)(?!\p{L})|^\W*(speise|menü)karte abends?\W*$|(?<!\p{L})(mo|di|mi|do|fr|sa|so|tag|täglich|uhr)\.?,?\s*:?\s*abends(?!\p{L}).{0,30}$/iu;
/** "Di - Sa", "Von Dienstag bis Samstag", "Täglich", "Warme Küche", "Du mardi au samedi" */
const DAYS_FIRST =
  /^\W*((montags?|dienstags?|mittwochs?|donnerstags?|freitags?|sams?tags?|sonntags?|(mon|tues|wednes|thurs|fri|satur|sun)days?|(maan|dins|woens|donder|vrij|zater|zon)dag|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|mon|tues?|wed|thur?s?|fri|sat|sun|mo|di|mi|do|fr|sa|so|ma|wo|vr|za|zo|lun|mar|mer|jeu|ven|sam|dim|t[äa]gl(ich)?|daily|every (day|evening)|dagelijks|tous les (jours|soirs)|jeden (tag|abend)|(warme )?k[üu]che|von|vom|bis|to|t\/m|tot|du|au|le|und|and|en|et)(?!\p{L})[\s.,:;&+|()/–-]*)+/iu;
/** "ab 17 Uhr", "17:00 - 22:00 Uhr", "from 5 pm", "à partir de 18h" */
const EVENING_TIME =
  /^\W*((ab|vanaf|dès|à partir de|from)\s+(1[6-9]|2[01])([.:h]\d\d)?\s?(uhr|uur|h(?!\p{L})|heures|(bis|tot|to|à|[-–])\s?\d)|(1[6-9]|2[01])([.:h]\d\d)?\s?(uhr|uur|h)?\s?(bis|tot|to|à|[-–])\s?(1[7-9]|2[0-4]|0?[0-3])([.:h]\d\d)?\s?(uhr|uur|h|heures)?\W*$|(from )?[4-9]([.:]\d\d)?\s?(p\.?m\.?\s?)?((to|[-–])\s?\d{1,2}([.:]\d\d)?\s?)?p\.?m)/iu;
const isEveningTime = (line: string) => EVENING_TIME.test(line.replace(DAYS_FIRST, ""));
/** "Abends bitten wir um Reservierung", "Abends geschlossen", "Ab 19 Uhr Livemusik" are none. */
const ABOUT_EVENINGS =
  /happy hour|musi[ck]|party|karaoke|quiz|konzert|concert|reserv|bitte|ge[öo]ffnet|\bopen|ouvert|geschlossen|closed|gesloten|ferm[ée]|ruhetag|gruppen|(?<!\d|uhr|h)[.!?]\s*$/iu;
const EVENING_PART =
  /^\W*((unsere|our|onze|nos) )?((speise|abend|haupt)karte|à la carte|dinner|diner|d[îi]ners?|abendessen)\W*$/iu;
/** (Nobody asks for lunchtime's soups and puddings: they only don't cost that in the evening.) */
const AT_NOON: Partial<Record<Course, Course>> = {
  main: "lunch",
  other: "lunch",
  starter: "special",
  dessert: "special",
};
const TO_TOP = /^\W*(nach oben|zum seitenanfang|back to top|naar boven|haut de page)\W*$/i;

/** Prices older than this aren't today's. */
const MENU_AGE_DAYS = 550;
/** "/uploads/2023/05/", "speisekarte_nov_2022.pdf", "getraenke-11-22.pdf": a file that says its age. */
function printed(url: string): number | undefined {
  const path = url.slice(url.indexOf("/", 8)).toLowerCase();
  const folder = /\/(20[12]\d)\/(0[1-9]|1[0-2])\//.exec(path);
  if (folder) return Date.UTC(Number(folder[1]), Number(folder[2]) - 1, 28);
  if (!path.endsWith(".pdf")) return undefined;
  const short = /(?<!\d)(0[1-9]|1[0-2])[-_.](?:20)?([12]\d)(?!\d)/.exec(path);
  if (short) return Date.UTC(2000 + Number(short[2]), Number(short[1]) - 1, 28);
  // (a year alone: its last day)
  const year = /(?<!\d)(20[12]\d)(?!\d)/.exec(path);
  return year ? Date.UTC(Number(year[1]), 11, 31) : undefined;
}
export const outdated = (doc: Pick<Doc, "url" | "fetchedAt">) =>
  Date.parse(doc.fetchedAt) - (printed(doc.url) ?? Number.POSITIVE_INFINITY) >
  MENU_AGE_DAYS * 86_400_000;

/** Where the name begins, below what is in the dish before: "Mit Reis / #M18 Fisch Badami / scharf" */
function lastName(gap: string[]): number {
  const numbered = gap.findLastIndex(isNumbered);
  if (numbered >= 0) return numbered;
  // ("Klassisch und wohltuend / Kartoffelgratin": there the last one is the dish)
  const named = gap.findLastIndex((l) => !WHATS_IN.test(bare(l)));
  return named >= 0 ? named : gap.length - 1;
}
const onlyPrice = (line: string) =>
  clean(line.replace(PRICE, "")).replace(/\P{L}/gu, "").length < 3;

export function extractMenu(doc: Doc): Dish[] {
  if (outdated(doc)) return [];
  // (a line of a whole page's length is a shop's data, not a menu)
  const lines = doc.text
    .split("\n")
    .filter((l) => !TO_TOP.test(l))
    // (PDFs leave control characters behind)
    .map((l) =>
      l
        .slice(0, 1000)
        .replace(/\p{Cc}+/gu, " ")
        .trimEnd(),
    );
  const priced = lines.map((l) => [...l.matchAll(PRICE)]);
  // ("11.30 - 14.30" are no prices)
  const costs = priced.map((hits, i) =>
    hits.filter((m) => !isOther(lines[i] as string, m, (lines[i] as string).slice(0, m.index))),
  );
  const all = costs.flat();
  const count = all.length;
  // (where nearly all have their "€", what has none is something else)
  const signed = all.filter((m) => MONEY.test(m[0])).length;
  const each = signed > 3 * (count - signed);
  // some price lists print no "€" at all; a page with a few numbers needs it on each
  const list = !each && count >= 10 && MONEY.test(doc.text + doc.url);
  const bare =
    !each && count >= 15 && /speise|karte|menu|menü|carte|kaart/i.test(`${doc.url} ${doc.title}`);
  // ("Produktinfo", "mehr lesen": what stands beside every dish)
  const times = new Map<string, number>();
  for (const l of lines) times.set(l, (times.get(l) ?? 0) + 1);
  const isLabel = (l: string) =>
    NOISE.test(l) ||
    HOW_MUCH.test(l) ||
    ALLERGENS.test(l) ||
    ((times.get(l) ?? 0) >= Math.max(6, count / 10) && !SIZE.test(l) && !courseOf(l));
  // a menu is printed one way: what is in a dish stands before its price, or behind it
  const votes = { first: 0, last: 0 };
  const single = { names: 0, more: 0 };
  const isBare = priced.map((hits, i) => hits.length > 0 && onlyPrice(lines[i] as string));
  /** How many prices stand below each other there, "18,90", "20,80", "21,90". */
  const run = (i: number) => {
    let n = 0;
    while (isBare[i + n] && n < 9) n++;
    return n;
  };
  const runs = isBare.flatMap((is, i) => (is && !isBare[i - 1] ? [run(i)] : []));
  // ("8,50 €", "10,50 €" below each pizza: a small and a large one)
  const bySize = runs.filter((n) => n === 2).length > 2 && !runs.some((n) => n > 2);
  let from = -1;
  priced.forEach((hits, i) => {
    if (!hits.length) return;
    const between = from < 0 ? [] : lines.slice(from, i).filter((l) => !isLabel(l));
    from = i + 1;
    // (only a line between two prices: that is a name)
    if (between.length === 1 && isBare[i] && !saysWhatsIn(between[0] as string)) single.names++;
    if (between.length > 1) single.more++;
    if (between.length < 2 || between.length > 6 || !isBare[i]) return;
    if (run(i) > 1 && !bySize) return;
    // (a heading and a dish: that doesn't say where what's in it stands)
    const at = isHeadingOf(between[0] as string, between.at(-1) as string)
      ? undefined
      : nameAt(between);
    if (at) votes[at]++;
  });
  const layout =
    (votes.last > 2 && votes.last >= 4 * votes.first) || (!single.more && single.names > 2)
      ? "last"
      : votes.first > 1 && votes.first >= 2 * votes.last
        ? "first"
        : undefined;
  const out: Dish[] = [];
  const seen = new Set<string>();
  let course: Course = "other";
  // (growers and grapes aren't dishes, whatever stands above them)
  const file = (doc.url.split(/[?#]/)[0] ?? "").split("/").slice(3).at(-1) ?? "";
  const drinks = DRINKS_FILE.test(file) && !/speise|food|essen/i.test(file);
  let heading = "";
  const weekly = WEEKLY_FILE.test(doc.url);
  /** How many dishes stood under a day's name or a week's dates so far. */
  let ofDay: number | undefined;
  let addOns = false;
  const isAbout = (i: number, evening: (line: string) => boolean) => {
    const line = lines[i] as string;
    return !costs[i]?.length && line.length < 80 && evening(line) && !ABOUT_EVENINGS.test(line);
  };
  /** Nothing but when it is open: "Mo - Sa 17:30 - 22:00 Uhr", or the evening's half of that. */
  const isHours = (i: number) =>
    isAbout(i, isEveningTime) ||
    (isAbout(i, (l) => EVENING_HEADING.test(l) && /\d/.test(l)) &&
      LUNCH_HOURS.test(lines[i - 1] ?? ""));
  const isEvening = (i: number) => isAbout(i, (l) => EVENING_HEADING.test(l) || isEveningTime(l));
  const evenings = lines.flatMap((_, i) => (isEvening(i) ? [i] : []));
  /** How many lines with a price stand above each line. */
  const pricedAbove = [0];
  for (const hits of costs) pricedAbove.push((pricedAbove.at(-1) ?? 0) + (hits.length ? 1 : 0));
  const pricedIn = (from: number, to: number) =>
    (pricedAbove[Math.min(to, lines.length)] ?? 0) - (pricedAbove[Math.max(0, from)] ?? 0);
  /** "17:30 - 22:00 Uhr", but not "21 - Gebratene Nudeln" or "Linsen € 9,20" */
  const isLate = (l: string, i: number) =>
    !costs[i]?.length && !isNumbered(l) && (!isEvening(i) || isHours(i)) && TILL_NIGHT.test(l);
  /**
   * "Mittags 11:30 - 14:00 Uhr" above a dish; or "Mo - Fr 11:30 - 14:00 Uhr", where the evening's
   * dishes follow. Hours alone say nothing: "Warme Küche 11:30 - 14:00 Uhr" stands above all of it.
   */
  const lastEvening = evenings.findLast((e) => pricedIn(e, e + 13) > 1) ?? -1;
  const isLunchHours = (i: number, named: boolean) => {
    const line = lines[i] as string;
    // (but behind a lunch dish they are where the evening begins)
    const late = (at: number[]) =>
      at.some(
        (k) =>
          lines[k] !== undefined &&
          isLate(lines[k] as string, k) &&
          !(k > i && isHours(k) && pricedIn(i + 1, k) > 0),
      );
    return (
      LUNCH_HOURS.test(line) &&
      !WHEN_OPEN.test(`${lines[i - 1] ?? ""} ${line}`) &&
      // ("Mo - Fr 11:30 - 14:00 Uhr", "Mo - Sa 17:30 - 22:00 Uhr": when it is open)
      !TILL_NIGHT.test(line) &&
      !late([i + 1, i + 2, i + 3]) &&
      pricedIn(i + 1, i + 7) > 0 &&
      (/mittag(?!s?(pause|ruhe))|middag|lunch|(?<!\p{L})midi|noon|d[ée]jeuner/iu.test(line) ||
        (named && !late([i - 3, i - 2, i - 1])) ||
        (!costs[i]?.length && lastEvening > i && pricedIn(i, lastEvening) > 0))
    );
  };
  const lunchFile = LUNCH_FILE.test(doc.url.slice(doc.url.indexOf("/", 8)));
  /** Under a heading for lunch: the dishes so far, and whether it says from when to when. */
  let noon: { dishes: number; hours: boolean; since: number; from: number } | undefined;
  /** And how many of its dishes are for lunch, not soups or drinks. */
  let lunches = 0;
  let lunchNamed = false;
  /** Behind a lunch menu and a heading for the evening. */
  let night = false;
  let lunchAbove = false;
  /** Where the current part's dishes begin. */
  let part = 0;
  /** Lines since the last price: a heading, a name, a description. */
  let gap: string[] = [];
  let afterPrice = false;
  lines.forEach((line, i) => {
    if (SHARED_PLATE.test(line)) {
      // (nobody knows where the children's dishes begin: those have no price for anybody)
      const above = out.slice(part);
      for (const dish of above.slice(above.findLastIndex((d) => d.price > 12) + 1).slice(-8))
        if (!["drink", "coffee", "kids"].includes(dish.course)) dish.course = "special";
    }
    const hits = (priced[i] ?? []).filter((m) => list || bare || MONEY.test(m[0]));
    // (the list goes on in the next line, but a dish below it is one)
    const goesOn = hits.length > 1 || /,\s*$/.test(lines[i - 1] ?? "");
    addOns = ADD_ONS.test(line) || (addOns && hits.length > 0 && goesOn);
    if (line.length < 60 && AT_LUNCH.test(line) && !isShut(line)) {
      // ("Mittags" among the menu's other tabs)
      const isTab = JUST_NOON.test(line) && !pricedIn(i, i + 5);
      const hours = i === 0 || lines.slice(i, i + 5).some((l) => LUNCH_HOURS.test(l));
      noon = isTab && !hours ? undefined : { dishes: 0, hours, since: 0, from: i };
      [lunches, course, lunchNamed, night] = [0, "main", true, false];
    }
    // ("Mittagsmenü", the other parts' names, "Dienstag bis Freitag 11:30-14:30", and the dishes)
    else if (!noon?.dishes && isLunchHours(i, !!noon || lunchNamed)) {
      noon = { dishes: 0, hours: true, since: 0, from: noon?.from ?? i };
      [lunches, course, night] = [0, "main", false];
    }
    // (two dishes for lunch, and then the main courses; soups alone are the lunch menu's own)
    const above = noon;
    if (noon && lunches > 1 && NEXT_PART.test(line)) noon = undefined;
    // ("Mo - Fr 11:30 - 14:00 Uhr", "Di - Sa ab 17 Uhr" right below "Mittagstisch": its dishes
    // follow. Below the menu's tabs, or alone, that is when the house is open.)
    const goesOnBelow =
      above &&
      !above.dishes &&
      isHours(i) &&
      // ("Lunch 11:30 - 14:00 Uhr", "Dinner 17:30 - 22:00 Uhr" is a table of hours)
      (isEveningTime(line) || !LUNCH_HOURS.test(lines[above.from] as string)) &&
      AT_LUNCH.test(lines[above.from] as string) &&
      !lines.slice(above.from + 1, i).some((l) => /^\W*\p{L}+\W*$/u.test(l));
    if (above && !goesOnBelow && (EVENING_PART.test(line) || isEvening(i))) {
      // (a part of its own from here: what stood above it says nothing about its dishes)
      if (above.dishes) course = "main";
      noon = undefined;
    }
    // ("Abendkarte ab 17:30 Uhr" is no tab, whatever stood below "Mittagstisch")
    if (isEvening(i)) night = lunchAbove || (!!above && !isHours(i) && /\d/.test(line));
    else if (EVENING_PART.test(line)) night = false;
    // ("Abends" or "Mittags 11:30 - 14:00 Uhr", and then the dishes; but "Abendmenü" right above its
    // price is one)
    const noonBegins =
      noon &&
      !noon.dishes &&
      !costs[i]?.length &&
      ((noon.hours && LUNCH_HOURS.test(line)) || (line.length < 60 && AT_LUNCH.test(line)));
    if ((isEvening(i) || noonBegins) && !isBare[i + 1]) {
      gap = [];
      return;
    }
    // (a link to the lunch menu above the usual one)
    if (noon && !noon.dishes && !hits.length && noon.since++ > 8) noon = undefined;
    if (isThatWeek(line)) ofDay = 0;
    // (not the days of the opening hours)
    else if (IS_DAY.test(line) && line.length < 60) {
      const beneath = lines[i + 1] ?? "";
      const day = ON_DAY.test(line) && !HOURS_NEXT.test(beneath) && !ON_DAY.test(beneath);
      if (day) ofDay = 0;
      if (day && !hits.length) {
        gap = [];
        return;
      }
    }
    if (!hits.length) {
      let found = isNumbered(line) ? undefined : courseOf(line);
      // ("Frittierter Tintenfisch mit Chili-Dip", below the price of that)
      if (layout === "last" && priced[i - 1]?.length && saysWhatsIn(line)) found = undefined;
      // ("Maultaschen mit hausgemachtem", and the next line goes on)
      if (layout && /\s(mit|with|met|avec)\s/.test(line)) found = undefined;
      // ("Beilage zu allen Gerichten: Reis" above the first lunch)
      if (found === "side" && noon && !noon.dishes) found = undefined;
      // (below "Pizza Salami" stands "30 cm", and then its price)
      let below = i + 1;
      while (below < i + 4 && !priced[below]?.length && isLabel(lines[below] ?? "")) below++;
      const next = lines[below] ?? "";
      // "Pizza Salami" right above its price is a dish, "Pizza" above dishes a heading
      if (found && !(priced[below]?.length && !clean(next.replace(PRICE, "")))) {
        // "Veggieburger", then what is on it, then the price: a dish, not a heading
        // (but "Rindfleisch" above "60 Rindfleisch Sichuan" is a heading)
        if (
          !priced[below]?.length &&
          (isSidesOf(line, next) ||
            (layout === "first" && isMeal({ name: line }) && ONLY_SIDES.test(next)) ||
            (isDescription(next) && gap.length < 2))
        )
          [gap, afterPrice] = [[line], false];
        else {
          course = found;
          heading = line;
          part = out.length;
          // ("DIENSTAG", "Kässpätzle & Drinks", and then the dishes)
          if (ofDay) ofDay = undefined;
          // (a lunch menu has its duck and its chicken, and then come the evening's soups)
          if (noon?.dishes && !(noon.hours && found === "main")) noon = undefined;
          [gap, afterPrice] = [[], false];
        }
      } else if (!isLabel(line)) gap.push(line);
      return;
    }
    let at = 0;
    for (const m of hits) {
      if (isOther(line, m, line.slice(0, m.index))) {
        at = m.index + m[0].length;
        gap = [];
        continue;
      }
      const rest = line.slice(m.index + m[0].length);
      const following = hits[hits.indexOf(m) + 1];
      const price = Number(m[1] ?? m[3] ?? m[4]) + (/\d/.test(m[2] ?? "") ? Number(m[2]) / 100 : 0);
      const surcharge =
        (SURCHARGE.test(line.slice(at, m.index)) && !isPlus(line.slice(at, m.index), price)) ||
        MORE_FOR.test(rest) ||
        // (but "Pizza 8,50 € Aufpreis glutenfrei 2,00 €", "Pizza 11,00 € Aufpreis 2,00 €": that is
        // the next price's)
        (ON_TOP.test(rest) &&
          (!following || ON_WHAT.test(rest) || /^\s*[|,;·•)]/.test(rest.replace(ON_TOP, ""))));
      const before = clean(line.slice(at, m.index));
      at = m.index + m[0].length;
      // ("groß 3,00 € Aufpreis | Gulasch 11,00 €": the word belongs to the price in front)
      if (surcharge) at += (ON_TOP.exec(rest)?.[0] ?? "").length;
      const own = before.replace(/[^\p{L}]/gu, "").length >= 3 && !EXTRA.test(before);
      // (a column of names beside one of prices: whose is the first?)
      const names = gap.filter((l) => !saysWhatsIn(l)).length;
      if (!own && names > 1 && run(i) > 1 && !bySize) {
        gap = [];
        continue;
      }
      const nameIs =
        layout ?? (gap.length < 2 ? "first" : gap.length > 6 ? undefined : nameAt(gap));
      // (one dish's words and the next one's price, or a column of names beside one of prices)
      if (!own && !nameIs) {
        gap = [];
        continue;
      }
      const last = own || nameIs === "first" ? -1 : lastName(gap);
      const near =
        last < 0
          ? gap.slice(afterPrice && (layout === "first" || gap.length < 7) ? 0 : -3)
          : gap.slice(last);
      // the name: on the price's line, else the first line since the last price that is short
      let name = clean(
        own
          ? before
          : ((last < 0 ? undefined : near[0]) ??
              near.findLast((l) => isNumbered(l)) ??
              near.find((l) => !isDescription(l) && !/^(?!#\w)\W/.test(l)) ??
              near.find((l) => l.length <= 70) ??
              near.at(-1) ??
              ""),
      );
      const after = (own || last >= 0) && !(priced[i + 1]?.length ?? 0) ? (lines[i + 1] ?? "") : "";
      const words = own ? before : near.join(" ");
      const text = clean(`${words} ${after}`);
      // (the next line belongs to this dish only if it says what is in it)
      const itself = isDescription(after) ? `${words} ${after}` : words;
      [gap, afterPrice] = [[], true];
      // ("9,50 € Zuschlag glutenfrei 2,00 €")
      if (surcharge || ON_TOP.test(before)) continue;
      if (TIME_OR_DATE.test(name)) continue;
      // (sauce for 2 €, or cheese noodles beside another dish)
      if (addOns) continue;
      // (a line with a price of its own: this one is something else's)
      // ("Matcha latte 5.90 · 1.00", but "Aperol Spritz 2,10" has allergens)
      if (/\d[.,]\d\d\s?€|\s\d{1,2}\.\d\d$/.test(name)) continue;
      // ("Ohne Beilagen erhältst Du 2,90": that much less)
      if (/(erh[äa]lt(st)?|bekommst|spar(st|en)) (du|sie|ihr)?$/i.test(name)) continue;
      const sized = SIZE.test(name) && !!heading;
      if (sized) name = `${heading} ${name}`;
      const bareName = name
        .replace(VEGAN, "")
        .replace(VEGETARIAN, "")
        .replace(SHOP, "")
        // ("Samstag · 12.00": when, and not what)
        .replace(MONEY.test(m[0]) ? "" : DAY_NAME, "");
      if (bareName.replace(/[^\p{L}]/gu, "").length < 3 || !price || price > 400) continue;
      if (NOT_FOOD.test(name) || NOT_FOOD.test(line)) continue;
      const kind: Course = KIDS.test(name)
        ? "kids"
        : ADDED.test(name)
          ? "drink"
          : COFFEE.test(name)
            ? "coffee"
            : DRINK.test(`${name} ${line}`)
              ? "drink"
              : drinks && (course === "main" || course === "other")
                ? "drink"
                : weekly || ofDay !== undefined || DEAL.test(name)
                  ? "special"
                  : lunchFile || noon
                    ? (AT_NOON[course] ?? course)
                    : night && (course === "main" || course === "other")
                      ? "dinner"
                      : course;
      // "Cola 0,33" is how much, not how dear
      if (kind === "drink" && price < 1) continue;
      const key = `${name.toLowerCase()} ${price}`;
      if (ofDay !== undefined) ofDay++;
      if (noon) noon.dishes++;
      lunchAbove ||= !!noon;
      if (noon && kind === "lunch") lunches++;
      if (seen.has(key)) continue;
      seen.add(key);
      const vegan = called(name, itself, VEGAN, new RegExp(`${MEAT.source}|${ANIMAL.source}`, "i"));
      const vegetarian = vegan || called(name, itself, VEGETARIAN, MEAT);
      const cost = m[0].trim();
      // whoever reads the proof has to find the word in it
      const word = (vegan ? VEGAN : VEGETARIAN).exec(itself)?.index;
      const proof =
        (vegan || vegetarian) && word !== undefined && !(vegan ? VEGAN : VEGETARIAN).test(name)
          ? `${name} · ${around(itself, word)} · ${cost}`
          : own && !sized
            ? `${before} ${cost}`
            : `${name} · ${cost}`;
      out.push({
        name: name.slice(0, 80),
        text: text.slice(0, 300),
        price,
        course: kind,
        vegan,
        vegetarian,
        url: doc.url,
        quote: quote(proof, Math.max(0, proof.search(vegan ? VEGAN : VEGETARIAN))),
        seen: doc.fetchedAt.slice(0, 10),
      });
    }
  });
  // a news page with three prices isn't a menu
  return out.length >= 4 ? out : [];
}

/** "Süßkartoffel-Fritten groß", "Fritten mit Cheddarcreme", but not "Burger mit Pommes". */
const ONLY_SIDE =
  /^(?!.*((mit|with|avec|met|und|and|et|en) |&|,|\+).*(fritten|pommes|frites|fries|wedges)).*(fritten|pommes|frites|fries|wedges)( (gro(ß|ss)|klein|normal|xl|large|small))?( (mit|with|met|avec) .*)?( .{0,3})?$/iu;
/** "Steak frites", "Currywurst Pommes": a meal. */
const A_MEAL =
  /burger|schnitzel|wurst|w[üu]rst|falafel|gyros|d[öo]ner|kebab|moules|muschel|mussel|mossel|fish|fisch|nugget|bowl|sandwich|wrap/iu;
/** Only a small salad, a sauce, a pudding. */
const NO_SALAD =
  /^((klein|gemischt|gr[üu]n|bunt|beilagen)\S*[- ]?)?(beilagen|bei)?salat( .{0,3})?$/iu;
const NO_SAUCE = /^[\p{L}-]+(so(ß|ss)e|sauce|dip)$/iu;
const NO_MAIN =
  /^(vorspeisen?|starters?|voorgerecht(en)?|entrées?|beilagen?|desserts?|nachspeisen?)\s|apfelk[üu]chle|apfelstrudel|kaiserschmarr|tiramis[uù]|panna cotta|eisbecher|t[öo]rtchen|sorbet|mousse au|cr[eè]me br[uû]l/i;
/** What is left of "nach … € 9,95", "Groß 7,90 €". */
const NO_NAME =
  /^(gro(ß|ss)|klein|normal|large|small|medium|groot|grande?|petite?|nach|von|ab|bis|für|pro|je|nur|statt|and|for|from|per|pour|voor|vanaf)$/iu;

/** Main dishes: what stands under a main heading, or what is priced like one on a plain list. */
export function mains(dishes: Dish[]): Dish[] {
  // ("Süßkartoffel-Fritten" are none, wherever they stand)
  const own = dishes.filter(
    (d) =>
      (!ONLY_SIDE.test(d.name) || MEAT.test(d.name) || A_MEAL.test(d.name)) &&
      !NO_MAIN.test(d.name) &&
      !NO_SALAD.test(d.name) &&
      !NO_SAUCE.test(d.name) &&
      !NO_NAME.test(d.name),
  );
  const main = own.filter((d) => d.course === "main" && d.price >= 5 && d.price <= 60);
  if (main.length >= 3) return main;
  return own.filter(
    (d) => (d.course === "main" || d.course === "other") && d.price >= 7 && d.price <= 60,
  );
}

/** What one eats as a meal, in the words menus here use. */
const FILLING =
  /pi(zz|ns)[ae](?!-?brot)|calzone|pasta|nudel|noodle|spag(h)?et|tagliatell|linguin|penne|rigaton|tortell?ini|ravioli|gnocchi|lasagn|cannellon|maccaron|fettucc?in|tagliolin|pappardell|orecchiett|bucatini|farfalle|fusilli|strozzapret|carbonara|bolognese|risotto|sp[äa]tzle|maultasch|schlutzkrapf|kn[öo]del|kn[öo]pfle|curr(y|ies)|korma|masala|tikka|tandoor|biri?y?ani|vindaloo|madras|\bsaag|palak|paneer|\bdal\b|jalfrezi|thali|\bwok|chop[- ]+suey|chow mein|\bbami|\bnasi|pad[- ]?thai|\bramen|\budon|\bpho\b|bowls?\b|sushi|teriyaki|bibimbap|burger|sandwich|\bwraps?\b|hot ?dog|toast\b|croque|panini|burrito|taco|quesadilla|fajita|enchilada|falafel|kebap|kebab|d[öo]ner|k[öo]fte|[cćč]evap|adana|iskender|lahmacun|\bpide\b|d[üu]r[üu]m|yufka|manti\b|moussaka|bifteki|souvlak|gyros|tajine|couscous|paella|stroganoff?|geschnetzelt|gulasch|goulash|ragout|frikadell|fleischk[üu]ch|roulade|braten|haxe|medaillon|filet|kotelett|cotelet|steak|schnitzel|cordon|entrec[ôo]te|ribs\b|hendl|pljeskavic|ra[žz]njic|leberk[äa]s|flammkuchen|tarte flamb|quiche|r[öo]sti|kartoffelpuffer|pfannkuchen|pannenkoek|pancake|cr[êe]pe|galette|omelett?e|auflauf|gratin|eintopf|chili (con|sin)|stamppot|linsen|gaisburger|zander|forelle|dorade|scholle|kabeljau|wolfsbarsch|rotbarsch|lachs|salmon|calamar|kalamar|tintenfisch|scampi|garnele|shrimp|fishandchips|fischst[äa]bchen|moules|muscheln|ossobuco|saltimbocca|scaloppin|tagliata|vitello|\bpollo\b|\bcarne\b|h[äa]hnch|h[üu]hn|chicken|poulet|\bente(?!r)|\bduck|\bpute|\brind|beef|lamm|lamb|\bkalb|schwein|\bpork|wurst|w[üu]rst|wienerle|grillteller|pf[aä]nn(chen|le|e)\b|tofu|\bseitan|spie(ß|ss)|mixed grill|gebratener reis|fried rice|bratling|patty\b|fleischalternative|hnchenalternative/iu;
/** And what only goes with it, comes before or behind it, or is sold by the piece. */
const LITTLE =
  /suppe|soup|zuppa|br[üu]he|salat|salad|insalata|\bsla\b|carpaccio|tat[aä]r\b|cocktail|so(ß|ss)e|sauce|salsa|\bdips?\b|dressing|vorspeise|antipast|bruschett|brot\b|br[öo]tchen|\bpane\b|consomm|zwiebelring|onion ring|bread|\bnaan|baguette|beilage|\bextra|portion|zuschlag|(?<!pfann|flamm|fleisch)kuchen|torte\b|(?<!fleisch)k[üu]chle|mousse|\beis\b|croissant|crostin|rolls?\b|röllchen|\bteig|knusper|(?<!and)chips$|nuggets?\b|wings|\bstück|scheibe|platte\b|personen|frühstück|breakfast|edamame|samosa|pakor|pakod|chaat|\bmaki|nigiri|aburi|^(unsere?|our|alle|wahlweise)\s|^(eier)?sp[äa]tzle$|^(h[üu]hnerfleisch|garnelen|tofu|rind(fleisch)?|beef|chicken|lachs)$/iu;
/** Whether a word out of a dish's description is food by itself: "Rostbraten", "Glasnudeln". */
export const isFood = (word: string) =>
  /r[üu]hrei|spiegelei|krapfen|muffin|brezel|gem[üu]se(?!\p{L}*(art|stre))/iu.test(word) ||
  FILLING.test(word) ||
  MEAT.test(word);
/** "Schweinebraten", "Lammhaxe": a dish by its last part, even if only one menu here has it. */
export const isDish = (word: string) =>
  (word.length > 7 || /^(waffeln|muffins?)$/iu.test(word)) &&
  /(braten|haxen?|nudeln|krapfen|schnitzel|suppe|sp[äa]tzle|kn[öo]del|w[üu]rst(e|chen)?|salat|steak|gulasch|geschnetzeltes|auflauf|curry|ragout|roulade|(maul|teig)taschen|frikadellen?|(?<!abend)brot|muffins?|waffeln|lasagne|burger)$/iu.test(
    word,
  ) &&
  !/[a-zäöü]{3}s?burger$/iu.test(
    word.replace(
      /(cheese|ham|chicken|veggie|vegan|beef|fisch|falafel|lachs|crispy|bacon)burger$/iu,
      "",
    ),
  );
const headOf = (name: string) =>
  (
    name
      .replace(/\(.*|\d+(,\d+)*/gu, " ")
      .replace(/^[^\p{L}]+/u, "")
      .replace(/fish ?(&|and|’?n’?|'?n'?|und) ?chips/iu, "Fishandchips")
      .split(
        /\s(?:mit|with|met|avec|dazu|con(?! carne)|in|im|an|auf|und|and)\s|\s[-–/|·*]\s|(?<=\p{L}{3}),\s/iu,
      )[0] ?? name
  ).replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
/**
 * What costs that much for a meal. A list of what is none never ends (sauces, fries, a garage), so
 * a dish counts only if its name says that one is full afterwards. "BIG DADDY" is lost with that.
 */
export function isMeal({ name }: Pick<Dish, "name">): boolean {
  if (/^(aus|mit|dazu|und|oder|serviert|auf|in|im|with|and|or|served|from)\s/u.test(name))
    return false;
  const what = headOf(name);
  return FILLING.test(what) && !LITTLE.test(what);
}
/** "Menü 2" is a lunch, whatever it is, and "Bruschetta" isn't. */
export const isSnack = ({ name }: Dish) => LITTLE.test(headOf(name));

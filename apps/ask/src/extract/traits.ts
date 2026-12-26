import type { TraitId } from "@openwebmap/shared/ask";
import type { Doc } from "../crawl/site.ts";
import { type Fact, quote } from "../facts.ts";

/**
 * What a place says about itself, sentence by sentence. Careful rather than complete: a rule
 * needs a phrase that can hardly mean something else, and the sentence is kept as the proof.
 * German first, then English, Dutch and French.
 */

interface Rule {
  yes: RegExp;
  no?: RegExp;
  /** The sentence is about something else ("Erklärung zur Barrierefreiheit": the website). */
  not?: RegExp;
}

const WEBSITE =
  /website|webseite|videos?\b|formular|internetseite|internetauftritt|screenreader|bfsg|bitv|wcag|inhalte|erkl[äa]rung|dokument|pdf|accessibility statement|toegankelijkheidsverklaring/i;

const MONTH =
  "(jan(uar|uary|uari|vier)|feb(ruar|ruary|ruari)|f[ée]vrier|m[äa]r(z|ch|s)|maart|a[pv]ril|mai|may|mei|jun[ie]|juin|jul[iy]|juillet|august(us)?|ao[ûu]t|septemb(er|re)|o[ck]tob(er|re)|novemb(er|re)|de[zc]emb(er|re)|d[ée]cembre)";
/** A feast, or a day of one year: "5. April 2026", "le 1er janvier". */
const FEAST = `(ostern|oster(sonntag|montag|fest|feiertag|wochenende)\\p{L}*|karfreitag|weihnacht(en|s(tag|feiertag|abend|morgen|zeit)\\p{L}*)|heilig(morgen|abend)|silvester(abend|tag)?|neujahr(s(tag|morgen))?|muttertag|vatertag|valentinstag|christmas( (day|eve|morning))?|boxing day|good friday|easter( (sun|mon|satur)day| weekend)?|new year(.?s (day|eve))?|(mother|father).?s day|no[ëe]l|jour de l.an|p[âa]ques|kerst(mis|dag(en)?|avond|ochtend)?|pasen|paas(dag(en)?|zondag|maandag|weekend)|goede vrijdag|nieuwjaar(sdag)?|pfingst(en|(sonn|mon)tag|feiertag\\p{L}*|wochenende)|pentec[ôo]te|pinkster(en|dag(en)?|maandag|zondag)|whitsun\\p{L}*|whit (sun|mon)day|moederdag|vaderdag|f[êe]te des (m|p)[èe]res|(\\d\\.? ?)?advent(s?(sonntag|wochenende))?|(christi )?himmelfahrt(stag)?|tag der (arbeit|deutschen einheit)|maifeiertag|fronleichnam|allerheiligen|heilige drei k[öo]nige|dreik[öo]nig(stag)?|reformationstag|nikolaustag|rosenmontag|fasching|karneval|halloween|hemelvaart(sdag)?|koningsdag|bevrijdingsdag|sinterklaas|ascension|f[êe]te (du travail|nationale)|toussaint|assomption|mardi gras|bank holiday|thanksgiving|may day|labou?r day|\\d{1,2}/(0[1-9]|1[0-2])(/\\d{2,4})?|\\d{1,2}(\\.|st|nd|rd|th|er|e)? ?${MONTH}|${MONTH} \\d{1,2}(st|nd|rd|th)?|\\d{1,2}\\.(0?[1-9]|1[0-2])\\.(\\d{4}|\\d{2})?)(?![\\p{L}\\d])`;
/** "Osterbrunch", "Christmas breakfast" */
const COMPOUND =
  "((oster|weihnachts|silvester|neujahrs|muttertags|vatertags|advents|himmelfahrts|fronleichnams|nikolaus|faschings|karnevals|halloween|pfingst\\p{L}*|moederdag|vaderdag|valentins(tags)?)[- ]?|christmas |valentine.?s (day )?|easter ((sun|mon|satur)day |weekend )?|new year.?s (day |eve )?|(mother|father).?s day |kerst|paas|(whitsun\\p{L}*|whit (sun|mon)day|pinkster\\p{L}*) )";
/** "Jeden Sonntag Brunch": on other days, too. */
const SERIES =
  "(täglich|daily|dagelijks|jede[nrs]? (\\S+ )?(tag|morgen|vormittag|wochenende|werktag|wochentag|(mon|diens|donners|frei|sams|sonn|feier)tag|mittwoch|sonnabend)|every ((?!easter|christmas)\\S+ )?(day|morning|weekend|weekday|(mon|tues|wednes|thurs|fri|satur|sun)day)|(tous les|chaque) (jours?|matins?|week-?ends?|lundis?|mardis?|mercredis?|jeudis?|vendredis?|samedis?|dimanches?)|elke (dag|ochtend|werkdag|weekdag|(maan|dins|woens|donder|vrij|zater|zon)dag)|(mon|diens|donners|frei|sams|sonn)tags|mittwochs|(mon|tues|wednes|thurs|fri|satur|sun)days|le dimanche|(mo|mon|ma|lun)[.]?\\s*([-–]|bis|to|tot)\\s*\\p{L}+)";
/** "closed on Christmas Day", "am Neujahrstag erst ab 10 Uhr", "an Ostern geschlossen": on other days there is one. */
const closedThen = (meal: string) =>
  `((closed|geschlossen|zu|ferm[ée]\\p{L}*|gesloten) (am|an|on|at|over|à|op|le|le jour de) (\\S+ )?${FEAST}|${FEAST}( \\p{L}+)?( ?:)? (geschlossen|closed|gesloten|ferm[ée])|(?<!(${meal})\\S* (am|an|on|at|zu|op|à) )${FEAST} (erst|only from|pas vanaf))`;
/** The meal and its days, said in one breath: "Jeden Sonntag Brunch", "Breakfast daily 8-11". */
const weekly = (meal: string) =>
  `.*(?<!\\p{L})(${SERIES}(?!\\p{L})[^,;.]*(${meal})|(${meal})[^,;.]*(?<!\\p{L})${SERIES}(?!\\p{L}))`;
/** "Weißwurstfrühstück am Heiligmorgen", "Osterbrunch": on one day of the year, if no others are said. */
const onceAYear = (meal: string) => {
  // ("jeden Sonntag Brunch, Osterbrunch mit Anmeldung")
  const start = `^(?!${weekly(meal)})`;
  const but =
    "(stand|as of|auch|außer|immer|also|except|aussi|sauf|ook|behalve|ab|seit|bis|from|since|until|vanaf|sinds|tot|dès|depuis|jusqu.au)";
  return [
    `${start}.*(${COMPOUND}(${meal})|(${meal})\\S* (de|du) la f[êe]te des)`,
    // ("auch an Ostern", "ab dem 1. Mai", "am Neujahrstag erst ab 10 Uhr")
    `${start}(?!.*(?<!\\p{L})${but} ((am|an|zum|zu|dem|on|at|for|à|op|le|the) )*${FEAST})(?!.*${closedThen(meal)})(?=.*(${meal})).*(?<!\\p{L})${FEAST}`,
  ].join("|");
};

const GERMAN =
  "(und|oder|der|die|das|den|mit|gibt|wir|auch|zum|für|ist|unser(e[nrms]?)?|im|bei|nur|alles)";
/** "Coffee to go", "Frühstück to go", "eat in or to go", but not "a great place to go with friends". */
const TO_GO = [
  "(?<!(places?|way|time|ready|good)-)to-go(?!\\p{L})",
  "(?<!\\p{L})(\\S*(kaffee|coffee|café|koffie|tee|tea|cappuccino|espresso|latte|frühstück|breakfast|lunch|dinner|brunch|mittagstisch|mittagessen|food|essen|speisen?|gerichte?|dish(es)?|meals?|snacks?|drinks?|getränke?|cocktails?|pizz[ae]n?|pasta|burger|sandwich(es)?|salate?|salads?|sushi|döner|bowls?|suppen?|soups?|kuchen|cakes?|waffeln?|crêpes?|menüs?|menus?|wraps?|curry|nudeln|noodles|smoothies?|eis|ice cream|maaltijden|eten|fries|pommes|bestellung(en)?|takeaway|schnitzel|brötchen|semmeln?|croissants?|tacos?|burritos?|steaks?|kebabs?|falafel|fingerfood|snack)(s|es|n)?) to ?go(?! (to|out|with|for a walk)(?!\\p{L}))(?!\\p{L})",
  "^\\P{L}*to go\\P{L}*$",
  "(?<!\\p{L})(dine|eat)[- ]in(?!\\p{L}).*(?<!\\p{L})to go(?! \\p{L})",
  "(?<!\\p{L})to go (orders?|menus?|menü|service|cups?|box(es)?|containers?|window)(?!\\p{L})",
  "(or|oder|und|and|&|/|auch|also|available|orders?|ou|of) to go(?!\\p{L})(?!\\s+\\p{L})",
  `(?<=^(.*[^\\p{L}])?${GERMAN}(?!\\p{L}).*)(?<!(ready|good|places?|want|way|time|where|how|have|need|love|like|spots?|reasons?|nice|fun|easy|things?|made|born|free) )(?<!\\p{L})to go(?!\\p{L})(?! (to|for|with|out|and|on|in|there|the|a|by|after)(?!\\p{L}))`,
].join("|");

const RULES: Partial<Record<TraitId, Rule>> = {
  quiet: {
    yes: /ruhige[rnms]? (\S+ )?(lage|innenhof|hinterhof|garten|atmosph|ambiente|umgebung|seitenstra|zimmer|terrasse|athmosph|dinner|abendessen|essen|ecke|platz|pl[äa]tzchen)|ruhig gelegen|abseits (der|vom) (stra|trubel|l[äa]rm|hektik)|\bquiet (\S+ )?(location|courtyard|atmosphere|garden|street|room|place|spot)|quietly located|rustige (\S+ )?(ligging|tuin|sfeer|omgeving|plek)|endroit calme|cadre calme|cour calme/i,
    not: /musik|massage|yoga|griffe/i,
  },
  cozy: {
    yes: /(ur)?gem[üu]tliche[rnms]? (\S+ )?(atmosph|ambiente|gastst|gastr[äa]ume|stube|caf[eé]|kneipe|restaurant|lokal|biergarten|sitz|ecke)|\bco[sz]y (\S+ ){0,2}(atmos|ambi|bars?\b|caf|restaurant|place|spot|pub|corner|lounge|garden|interior|setting|room|nebenzimmer|stube|sitz|ecke|vibe|inn\b)|gezellige? (\S+ )?(sfeer|restaurant|caf)|ambiance chaleureuse/i,
    // ("Cosy Einzelzimmer", "Cosy One": a room is called that)
    not: /boutiquen|erholsame nacht|(cosy|cozy) ([^\s,]+ )?(one\b|(einzel|doppel|zweibett|dreibett|mehrbett|familien|komfort)?-?zimmer|suite|apartment|(single|double|twin|family) (room|bed))|(cosy|cozy) (twin|single|double)$/i,
  },
  vegan: {
    yes: /\bvegan(e[rnms]?|istisch|ist[ie]sche)?\b|\bv[ée]g[ée]talien/i,
    // ("Der Krautsalat ist nicht vegan" is about the salad)
    no: /keine? vegane[rnms]? (\S+ )?(gericht|speise|alternativ|option|k[üu]che|angebot)|vegane (\S+ )?(gerichte|alternativen?|optionen) (\S+ ){0,3}nicht|no vegan (dish|food|option)/i,
    not: /shirt|riesling|kosmetik|tierversuch|leder|schuh|wimpern|nagellack|tattoo|^(?!.*v[ée]ga.*v[ée]ga)(?!.*fast vegan (food|lunch|meal|dish|option|burger|snack|take))(.*[^\p{L}])?(fast|beinahe|nahezu|almost|nearly|bijna|presque) (vegan|v[ée]g[ée]talien)/iu,
  },
  vegetarian: {
    yes: /\bvegetari(sch|er|an|ën|en)|\bv[ée]g[ée]tarien|\bveggie/i,
    not: /hund|katze|(fast|beinahe|nahezu|almost|nearly|bijna|presque) (vegetar|v[ée]g[ée]tar)/i,
  },
  glutenFree: {
    yes: /glutenfreie[rnms]? (\S+ )?(gericht|speise|brot|kuchen|pizz|pasta|nudel|variant|option|angebot|br[öo]tchen|teig|bun|boden|burger|pommes|men[üu]|k[üu]che)|(auch|alles|alle \S+) glutenfrei|gluten[- ]free (\S+ )?(option|dish|pizza|pasta|bread|menu)|glutenvrije? (\S+ )?(gerecht|optie|brood|pizza)/i,
    no: /(keine|nicht) glutenfrei/i,
  },
  halal: { yes: /\bhalal\b/i, no: /(nicht|kein|not) halal/i },
  organic: {
    yes: /bio[- ]?zertifi|zertifizierte[rs]? bio|\bin bio[- ]qualit[äa]t|aus (kontrolliert )?biologischem anbau|100 ?% bio|de-[öo]ko-\d{3}|certified organic|biologische ingredi/i,
  },
  regional: {
    yes: /regionale[rnms]? (\S+ ){0,3}(produkt|zutat|k[üu]che|lieferant|erzeug|lebensmittel|betrieb|spezialit)|aus der region|local (produce|ingredients|suppliers)|lokale (producten|ingredi)|produits locaux/i,
    not: /mitarbeit|unternehmen|talente|du arbeitest|(kunden|g[äa]ste) aus|chinas/i,
  },
  breakfast: {
    yes: /fr[üu]hst[üu]ck(en|skarte|sbuffet|sb[üu]ff?et|szeit|sangebot)?\b|\bbreakfast\b|\bontbijt|petit[- ]d[ée]jeuner/i,
    no: /kein fr[üu]hst[üu]ck|nur ohne fr[üu]hst[üu]ck|no breakfast/i,
    not: new RegExp(
      `gebet|im jahr|abstand|alltagsbegriffe|${onceAYear("fr[üu]hst|breakfast|ontbijt|petit[ -]d[ée]j")}`,
      "iu",
    ),
  },
  brunch: {
    // ("Sonntagsbrunch", but a "Geburtstagsbrunch" is somebody's own)
    yes: /(?<!\p{L})((sonntags?|samstags?|wochenend|familien|langschläfer|schlemmer|jazz|zondags?|zaterdags?|weekend)-?)?brunch/iu,
    no: /kein(en)? brunch/i,
    not: new RegExp(onceAYear("brunch"), "iu"),
  },
  lunchMenu: {
    yes: /mittagstisch|mittagsmen[üu]|mittagskarte|tagesessen|business[- ]?lunch|lunch menu|lunchkaart|plat du jour|menu du midi/i,
    no: /kein(en)? mittagstisch/i,
  },
  cake: {
    // (a page about eating that names cake has cake)
    yes: /(?<!\p{L})(kuchen|torten)(auswahl|vitrine|theke|buffet|st[üu]ck)?(?!\p{L})|home-?made cakes?|huisgemaakte? taart/iu,
    not: /hochzeitstorte|catering|spende|verkauf|kein|bringt|mitbring|kerzen/i,
  },
  outdoorSeating: {
    yes: /(unsere|gro(ß|ss)e|sch[öo]ne|sonnen|sonnige|auf der|dach|overdekt)[rnms]?\s?(\S+ )?terrasse|au(ß|ss)en(bereich|pl[äa]tze|gastronomie|sitz|terrasse)|im freien (sitzen|genie|essen)|drau(ß|ss)en sitzen|pl[äa]tze im freien|biergarten|outdoor (seating|terrace)|beer garden|\bons terras|notre terrasse/i,
    no: /(kein|keine|keinen) (au(ß|ss)enbereich|terrasse|biergarten)/i,
    not: /terrassen(platten|bau|dach|t[üu]r)|balkon oder|mit (eigener )?terrasse|zimmer/i,
  },
  beerGarden: {
    yes: /(?<!statt )biergarten|beer garden/i,
    no: /kein(en)? biergarten/i,
  },
  playArea: {
    yes: /spielecke|spielplatz|spielbereich|spielzimmer|kinderspiel(ecke|platz|bereich|haus)|kids'? corner|play (area|corner)|speelhoek|speeltuin|aire de jeux/i,
    no: /kein(e|en)? spiel(platz|ecke)/i,
    not: /spielplatzger|in der n[äa]he|fu(ß|ss)ball/i,
  },
  kidsMenu: {
    yes: /kinder(karte|men[üu]|teller|gericht|portion)|kids'? menu|children'?s menu|kindermenu|menu enfant/i,
    // ("zu Kinderportionen lohnt sich eine Rückfrage")
    // (but "Kinderteller auf Anfrage" is one)
    not: /(zu|wegen|bez[üu]glich) kinder[^.!]{0,60}(r[üu]ckfrage|nachfrage|anfrage)|fragen zur? (\S+ )?kinder/i,
  },
  highchair: {
    yes: /hochst(uhl|[üu]hle)\b|kinder(hoch)?st(uhl|[üu]hle)\b|high ?chairs?\b|kinderstoel|chaise haute/i,
  },
  changingTable: {
    yes: /wickel(tisch|raum|kommode|m[öo]glichkeit|platz|auflage|station)|(baby|nappy|diaper)[- ]chang(e|ing)|changing table|verschoon(tafel|ruimte)|table [àa] langer/i,
    no: /kein(e|en)? wickel/i,
  },
  wheelchair: {
    yes: /(rollstuhlgerecht(?!e[rnms]? (\S+ )?(toilette|wc))|rollstuhlg[äa]ngig|barrierefreie[rnms]? (zugang|eingang|zug[äa]nge|erreich|r[äa]um|restaurant|zimmer|ausstattung|geb[äa]ude)|barrierefrei (zug[äa]nglich|erreichbar|gestaltet|ausgestattet)|stufenlos|ebenerdig(er|e)? (zugang|eingang|zug[äa]ng|erreich)|(ist|sind|komplett|vollst[äa]ndig) barrierefrei|wheelchair[- ](accessible|access)|step-free|rolstoeltoegankelijk|accessible (en|aux) fauteuil)/i,
    no: /(nicht|leider nicht|nur (eingeschr[äa]nkt|teilweise|bedingt)|kein) (\S+ )?(barrierefrei|rollstuhlgerecht|stufenlos)|not wheelchair|niet rolstoel/i,
    // (one room or a parking space says nothing about the door)
    not: new RegExp(
      `${WEBSITE.source}|zimmer|app?arte?ment|wohnung|wohnheim|\\bwgs?\\b|suite|parkpl|stellpl|parking|dusche|toiletten sind`,
      "i",
    ),
  },
  wheelchairToilet: {
    yes: /(barrierefreie|behindertengerechte|rollstuhlgerechte)[rnms]? (\S+ )?(toilette|wc)|behinderten-?(wc|toilette)|accessible toilet|invalidentoilet/i,
    no: /kein(e)? (barrierefreie|behindertengerechte)[rnms]? (toilette|wc)/i,
    not: WEBSITE,
  },
  dogs: {
    yes: /hunde? (\S+ ){0,6}(willkommen|erlaubt|gestattet|d[üu]rfen (mit|rein))|hundefreundlich|vierbeiner (\S+ ){0,4}willkommen|dogs? (are |is )?(\S+ )?(welcome|allowed)|dog[- ]friendly|honden (\S+ )?(welkom|toegestaan)|chiens (\S+ )?(bienvenus|accept)/i,
    no: /hunde? (\S+ ){0,5}(nicht|leider nicht) (\S+ )?(erlaubt|gestattet|willkommen|mitgebracht)|keine hunde(?! auf)|hundeverbot|hunde zuzulassen|no dogs|dogs are not/i,
    not: /hundefreundlichen hotels|blindenhund|assistenzhund|therapiehund|(guide|assistance|service) dogs?|geleidehond|chiens? guides?/i,
  },
  wifi: {
    yes: /(kostenlose[rnms]?|kostenfreie[rnms]?|gratis|freie[rnms]?|free|highspeed)[- ]?(\S+ )?(w-?lan|wi-?fi|internet)|w-?lan (\S+ )?(kostenlos|kostenfrei|gratis|frei|inklusive)|free wi-?fi/i,
    no: /kein (w-?lan|wi-?fi)/i,
    not: /drucker|gegen aufpreis|tagungs/i,
  },
  laptop: {
    yes: /laptops? (\S+ ){0,4}(willkommen|arbeiten|erlaubt)|arbeite\S* (\S+ ){0,3}laptop|working[- ]space|co-?working|homeoffice im caf|(arbeiten|arbeitstag) (\S+ ){0,4}(w-?lan|laptop)|laptop[- ]friendly/i,
    no: /laptop-?frei|keine laptops|no laptops|laptop[- ]free/i,
  },
  cards: {
    yes: /(ec|giro|kredit)-?karten?(zahlung)? (\S+ ){0,4}(m[öo]glich|akzeptier|willkommen)|kartenzahlung (\S+ ){0,3}(m[öo]glich|ab|willkommen)|akzeptieren (\S+ ){0,5}(ec|karten|kreditkarten)|nur kartenzahlung|mit (\S+ ){0,4}(ec-?karte|kreditkarte)n? (\S+ ){0,8}(zahl|bezahl)|we accept (\S+ ){0,3}cards|pinnen mogelijk/i,
    no: /(keine|nicht) (\S+ )?kartenzahlung|kartenzahlung (\S+ ){0,3}nicht (\S+ )?m[öo]glich|nur bar(zahlung|geld)\b|nur gegen bar|cash only/i,
    not: /garderobe|gutschein|online-?shop|versand/i,
  },
  cashOnly: {
    yes: /nur bar(zahlung|geld)\b|nur gegen bar|\bcash only|ausschlie(ß|ss)lich (in )?bar\b/i,
    not: /garderobe/i,
  },
  takeaway: {
    yes: new RegExp(
      `zum mitnehmen|${TO_GO}|abhol(ung|service|preis|karte|en)|take[- ]?away|take[- ]?out|afhalen|[àa] emporter`,
      "iu",
    ),
    no: /keine? (abholung|abholservice|take[- ]?away|mitnahme)/i,
    not: /gutschein|schl[üu]ssel|\bpost\b|leih|sammlung|gesch[äa]ftsstelle|schatzsuche|t[üu]v|glas zum|flughafen|gep[äa]ck|abfall|paket|wagen|fahrzeug|ausweis|dokument|unterlagen|b[üu]cher|medien|fundsache/i,
  },
  delivery: {
    yes: /liefer(service|dienst|gebiet|zeiten)|wir liefern (\S+ ){0,8}(nach hause|zu (dir|euch|ihnen))|bringdienst|home delivery|we deliver|bezorg(en|dienst|ing)|livraison/i,
    no: /kein(en|e)? liefer(service|dienst|ung)\b|liefern (\S+ )?nicht/i,
    not: /liste an|l[äa]nder|versand|lieferzeit(en)? betr|dhl|werktage/i,
  },
  groups: {
    yes: /(familien|betriebs|firmen|geburtstags|hochzeits)-?(feier(?!tag)|fest(?!tag)|essen)|weihnachts(feier(?!tag)|essen)|(gruppen|gesellschaften) (bis|ab|von)|nebenzimmer|nebenraum(?=.{0,40}(f[üu]r|bis|person|feier|gruppe|gesellschaft))|private (dining|events|parties)|groepen (tot|vanaf)/i,
    not: /kinderbetreuung|gruppenkurs|schulleitung|wir hatten|traditionellen weihnachtsfeier/i,
  },
  liveMusic: {
    yes: /live-?\s?(musik|musiker|konzert|band|jazz|acts?)|jam[- ]session|live music|livemuziek|musique live|concerts? live/i,
  },
  sportsTv: {
    yes: /(bundesliga|champions league|fu(ß|ss)ball|sport|spiele) (\S+ ){0,3}live|sky[- ]sport|live-?(sport|[üu]bertragung)|public viewing/i,
    not: /escape|kino|veranstaltung/i,
  },
  view: {
    yes: /(blick|aussicht|ausblick) (auf|[üu]ber) (die |den |das |unsere )?(\S+ )?(donau|m[üu]nster|stadt|altstadt|see|berge|alpen|fluss|tal|park)|(donau|m[üu]nster|panorama|see|fluss)-?(blick|ausblick|terrasse)|view (of|over) the|uitzicht op|vue sur/i,
    not: /zimmer|review|overview/i,
  },
  parking: {
    yes: /(kostenlose|kostenfreie|eigene|ausreichend|gen[üu]gend|gratis|hauseigene)[rnms]? (\S+ )?(park(pl[äa]tze|m[öo]glichkeiten|haus|platz)|tiefgarage)|parkpl[äa]tze (\S+ ){0,5}(zur verf[üu]gung|vorhanden|vor dem haus|am haus)|free parking|eigen parkeer|gratis parkeren/i,
    not: /park ?(&|and|und|\+)? ?ride|\bp ?\+ ?r\b|alternativ|[öo]ffentliche|laufentfernung|gehminuten|au(ß|ss)erhalb|autobahn|\ba ?\d+ richtung/i,
  },
  reservation: {
    yes: /tisch (\S+ )?reservier|reservierung (\S+ ){0,3}(empfohlen|m[öo]glich|erforderlich|unter|telefonisch)|online reservieren|reservieren sie|book a table|reserve a table|reserveer/i,
    no: /keine (\S+ )?reservierung(en)? (\S+ ){0,3}m[öo]glich|keine reservierungen (an|entgegen)|nicht reservierbar|reservier(ung|ungen|en) (\S+ ){0,3}nicht m[öo]glich|no reservations/i,
    not: /park|garage|zimmer|pro tag|formular|biergarten|terrasse|stornier/i,
  },
  free: {
    // (a heading "Freier Eintritt" often stands above who gets in free)
    yes: /eintritt (ist )?(frei|kostenlos)(?! f[üu]r)|admission (is )?free(?! for)|(toegang|entree) (is )?gratis(?! voor)|(l['’]entr[ée]e est|entr[ée]e) (libre|gratuite)(?! pour)/i,
    not: /konzert|veranstaltung|kinder|unter \d|bis \d+ jahre|am ersten|jede[nrs]? |\d\. |mitglieder|begleit|ab \d+ uhr|(mon|diens|donners|frei|sams|sonn|feier)tag|mittwoch|heiligabend|weihnacht|silvester|neujahr|ostern|(mon|tues|wednes|thurs|fri|satur|sun)day/i,
  },
};

/** "Kreditkarten werden nicht akzeptiert", "Only guide dogs welcome": no praise, whatever else it says. */
export const NEGATED =
  /(?<!\p{L})(nein|nee|non|kein(e|en|em|er|es)?|nicht(?! nur)|nichts|nie|niemals|weder|ohne|leider|unmöglich|no|not(?! only)|none|never|neither|without|cannot|unfortunately|geen|niet(?! alleen)|nooit|zonder|helaas|pas(?! seulement)|aucune?|jamais|sans|malheureusement)(?!\p{L})|n['’]t(?!\p{L})/iu;
/** What comes after these can be the opposite of what came before. */
const TURN =
  /[;:]|\s[–-]\s|(?<!\p{L})(?:aber|sondern|jedoch|dafür|but|however|maar|mais)(?!\p{L})/giu;

/** "Rollstuhlgerecht: nein", or the no in the table's next cell. */
const THEN_NO =
  /^\P{L}*(leider\s+)?(nein|nee|non?|not|nicht|niet|pas|geen|kein(e|en|er|es)?|(?<!['’])n(?!['’](?:hésit|oubli)|\. ?(?:vereinb|abspr))|nö|nope|k\. ?a|false|falsch|faux)(?!\p{L})|^[\s:=]*0\.?\s*$/iu;
const ONLY_NO =
  /^\P{L}*(leider\s+)?((nein|nee|non?|not|nicht|niet|kein(e|en|er|es)?)([\s,]+\p{L}+)?\P{L}*|(n|n[./] ?a|n\. ?v\. ?t|k\. ?a|nö|nope|false|falsch|faux)\P{L}*|[✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝×x—–-])$|^[\s:=]*0\.?\s*$/iu;

/**
 * A cross belongs to the claim behind it in "✓ WLAN ✗ Hunde", to the one in front of it in "WLAN ✓
 * Hunde ✗": how the line begins or ends says which. If neither does, a cross on either side is a
 * no. (A dash is only a dash: "Täglich Mittagstisch –")
 */
function crossed(s: string, from: number, to: number): boolean {
  if (/^\P{L}*[✓✔✅☑✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝]/u.test(s))
    return /[✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝][^✓✔✅☑]*$/u.test(s.slice(0, from));
  // (the "×" of "3 × 5" is a cross only where no number follows)
  // ("Vegane Gerichte ❌": only "Vegane" was matched, so the cross is the next mark, not the next sign)
  const behind = /^([^✓✔✅☑✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝]*[✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝]|\s*×(?!\s*\d))/u.test(
    s.slice(to),
  );
  if (/[✓✔✅☑✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝]\P{L}*$/u.test(s)) return behind;
  return behind || /[✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝][^✓✔✅☑]*$/u.test(s.slice(0, from));
}

/** Something to tick, or both answers side by side. */
const TICK =
  /[☐□⬜◻▢]|\[ *\]|\( *\)|\[x\]|\(x\)|(?<!\p{L})((ja|yes|oui)(\P{L}*|\s+(oder|or|ou|of)\s+)(nein|nee|no|non)|(ja|yes|oui|[yjo]) ?([/|]|oder|or|ou|of) ?(nein|nee|non?|n))(?!\p{L})/iu;
const EMPTY = /[○◯⚪]/u;
const FULL = /[●◉⚫⦿⬤]/u;
const isForm = (s: string) => TICK.test(s) || (EMPTY.test(s) && FULL.test(s));
const ONLY_BOX = /^\P{L}*([☐□⬜◻▢○◯⚪]|\[ *\]|\( *\))\P{L}*$/u;
/** "Ja", or "Ja, gerne", and nothing else. */
const ANSWER = /^\P{L}*(ja|yes|oui|nein|nee|no|non|[jyon])(\P{L}+\p{L}+)?\P{L}*$/iu;
/** The words of a no to whatever stands above; "No smoking" is about a thing of its own. */
const REFUSING = new Set(
  "nein nee no non none kein keine keinen geen aucun aucune nö nope n na nvt nv nz ka nicht not niet pas nie niemals never nooit jamais entfällt false falsch faux 0 verboten interdit forbidden".split(
    " ",
  ),
);
const BESIDE_NO = new Set(
  "leider sorry danke thanks thank you merci désolé désolée helaas unfortunately malheureusement erlaubt gestattet möglich vorhanden verfügbar allowed possible available permitted permis autorisé toegestaan mogelijk".split(
    " ",
  ),
);
/** "Nein, leider nicht", "N/A", "Pas possible", "(N)", "= false" and nothing else. */
function refuses(s: string): boolean {
  if (s.length > 60) return false;
  const words = s
    .toLowerCase()
    // (a footnote)
    .replace(/[¹²³⁴-⁹*]|(?<=\p{L}) ?\d\)$/gu, "")
    .replace(/(?<!\p{L})(?:n ?[./] ?[avz]|k\. ?a|n\. ?v\. ?t)(?!\p{L})/gu, (m) =>
      m.replace(/\P{L}/gu, ""),
    )
    .match(/[\p{L}\p{N}]+/gu);
  return (
    !!words?.some((w) => REFUSING.has(w)) && words.every((w) => REFUSING.has(w) || BESIDE_NO.has(w))
  );
}
const deniedBy = (s: string) => ONLY_NO.test(s) || refuses(s);
/** "✓", or "✓ kostenlos"; "✓ WLAN" is a claim of its own. */
const ONLY_TICK =
  /^\P{L}*[✓✔✅☑]\P{L}*((kostenlos|kostenfrei|gratis|free|gratuite?|inklusive|included|inclus|vorhanden|verfügbar|erlaubt|möglich|allowed|possible|available)\P{L}*)?$/iu;
const answers = (s: string) =>
  ANSWER.test(s) || ONLY_TICK.test(s) || ONLY_CROSS.test(s) || refuses(s);
const isYes = (s: string) => /^\P{L}*(ja|yes|oui|[jyo])(?!\p{L})/iu.test(s) || ONLY_TICK.test(s);
/** "○ ja", below what it is about. */
const BOX_FIRST = /^\s*[☐□⬜◻▢○◯⚪]\s*(ja|yes|oui|nein|nee|no|non)(?!\p{L})/iu;
const ONLY_CROSS = /^\P{L}*[✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝]\P{L}*$/u;

/** The first thing said in the affirmative. */
function affirmed(yes: RegExp, s: string): RegExpExecArray | null {
  const turns = [...s.matchAll(TURN)].map((m) => m.index);
  for (let from = 0; from < s.length; ) {
    const m = yes.exec(s.slice(from));
    if (!m) return null;
    m.index += from;
    const end = m.index + m[0].length;
    const turn = turns.find((t) => t >= end) ?? s.length;
    const part = s.slice(turns.findLast((t) => t < m.index) ?? 0, turn);
    const after = s.slice(turn);
    const denied =
      THEN_NO.test(after) ||
      ONLY_NO.test(after) ||
      // ("Chiens acceptés: aucune" was read up to "accept")
      refuses(s.slice(end).replace(/^\p{L}+/u, "")) ||
      crossed(s, m.index, end);
    if (!NEGATED.test(part) && !denied) return m;
    from = end;
  }
  return null;
}

const QUESTION = /\?\s*$/;
const YES = /^(ja|yes|natürlich|selbstverständlich|klar|gerne|na klar|aber sicher|oui)\b/i;
/** Asks whether there is such a thing, or whether it is allowed. */
const IS_THERE =
  /^\P{L}*(gibt es|gibt's|habt ihr|haben sie|bietet|bieten|hat |ist .* (möglich|erlaubt|vorhanden)|sind .* (möglich|erlaubt|vorhanden|willkommen)|d(ü|u)rfen|darf|kann|akzeptier|nehm|is there|are there|do you (have|offer|accept|take)|are .* (allowed|welcome)|zijn er|is er|hebben|mogen|y a-t-il|avez-vous)/iu;
const NO = /^(nein|leider nein|leider nicht|no|nee|non)\b/i;

/** Lines cut into sentences. */
export const sentences = (text: string): string[] =>
  // (not after "Mo.", "ca.", "z. B.": a sentence starts with a capital after two letters)
  text.split("\n").flatMap((line) => line.split(/(?<=\p{L}{3}[.!?])\s+(?=[\p{Lu}„"])/u));

const BRANCHES =
  "(standorten?|filialen|restaurants?|h[äa]usern?|hotels|betrieben?|m[äa]rkten?|caf[ée]s|backshops|b[äa]ckereien|l[äa]den|gesch[äa]ften?|lokalen?|gastst[äa]tten|bierg[äa]rten|studios|pubs|bars|locations|branches|stores|shops|outlets|venues|vestigingen|locaties|winkels|zaken|[ée]tablissements|magasins)";
/** Words that can only mean the places of one firm. */
const CHAINED = "(standorten?|filialen|backshops|locations|branches|outlets|vestigingen|locaties)";
const HOW_MANY =
  "(einigen?|manchen?|vielen?|mehreren?|meisten|nicht (in )?allen?|zahlreichen?|verschiedenen?|einzelnen?|bestimmten|ausgew[äa]hlten?|teilnehmenden?|(einem )?teil(en)?|some|many|most|several|certain|selected|participating|various|a few|not all|part|sommige|veel|meeste|enkele|verschillende|bepaalde|geselecteerde|deelnemende|niet (in )?alle|certains|plusieurs|plupart|beaucoup|quelques|quelques-uns|pas (dans )?tous)";
/** "Einige unserer Filialen bieten …", "Je nach Standort …": nobody knows about this one. */
const NEARBY =
  "(nähe|\\p{L}*nähe|umgebung|umgeben|zu fuß|fußläufig|gehminuten|entfernt|nearby|near|close|walk(ing)?|around|surrounded|minutes|steps|buurt|loopafstand|omgeving|proximité|à pied|autour|anders als|im gegensatz|unlike|than|contrairement|anders dan)";
const SOME_OF_THEM = new RegExp(
  `(?<!\\p{L})(${[
    `${HOW_MANY} (\\S+-)?${CHAINED}`,
    // ("viele Restaurants in Laufnähe" says nothing about them)
    `(?<!(?<!\\p{L})${NEARBY}(?!\\p{L}).*)(einigen?|manchen?|vielen?|(die|den|der) meisten|fast allen?|ausgew[äa]hlten?|teilnehmenden?|nicht (in |an )?allen?|some|many|most|selected|participating|not all|sommige|veel|(de )?meeste|enkele|geselecteerde|deelnemende|niet (in )?alle|certains|(la )?plupart des|quelques|plusieurs|pas (dans )?tous les) (\\S+-)?${BRANCHES}(?!.*(?<!\\p{L})${NEARBY}(?!\\p{L}))`,
    `${HOW_MANY} ((von|of|van|de) )?(unser(er|en|e)|our|onze|nos) (\\S+ )?(\\S+-)?${BRANCHES}`,
    `je nach (standort|filiale|restaurant|haus|betrieb|markt)|standortabh[äa]ngig`,
    `(depending on|varies by|vary by) (the |your )?(location|restaurant|branch|store)`,
    `afhankelijk van (de |het )?(locatie|vestiging|restaurant)`,
    `(selon|suivant) (les? |l.)?(restaurant|[ée]tablissement|lieu|magasin)s?`,
  ].join("|")})(?!\\p{L})`,
  "iu",
);
/** Another business. (But "nebenan im Hof", "im Wintergarten nebenan" is the same house's.) */
const BUSINESS =
  "\\p{L}*(caf[ée]|restaurant|b[äa]ckerei|konditorei|gasthaus|gasthof|gastst[äa]tte|hotel|museum|kino|bistro|bar|kneipe|supermarkt|studio|schwimmbad|hallenbad|freibad|kirche|theater|bakery|cinema|pub|church|gym|pool|supermarket|bakkerij|bioscoop|zwembad|kerk|boulangerie|église|piscine)";
/** "Unser Schwesterhotel bietet …", "Nebenan im Café Müller gibt es …": in the same breath. */
const NEXT_DOOR = new RegExp(
  `(?<!\\p{L})(${[
    "(unser|im|in unserem|das|our|the|in our|ons|notre) (schwester-?(hotel|haus|restaurant|betrieb)|partner-?(hotel|haus|restaurant|betrieb)|(sister|partner) (hotel|restaurant|property|house)|zuster-?(hotel|restaurant)|h[ôo]tel (partenaire|voisin))",
    `nebenan (im|in der|beim) ${BUSINESS}`,
    `(im|in der|beim) ${BUSINESS} (gegenüber|nebenan)(?! (dem|der|des|vom)(?!\\p{L}))`,
    `(das|die|der) ${BUSINESS} (gegenüber|nebenan) (ist|hat|bietet)`,
    `(in|at) the ${BUSINESS} (across the (street|road)|next door)`,
    `the ${BUSINESS} (across the (street|road)|next door) (is|has|offers|serves)`,
  ].join("|")})(?!\\p{L})`,
  "iu",
);
/** What is said in the same breath as the words at `at`. */
const breath = (s: string, at: number) =>
  `${/[^,;:–]*$/u.exec(s.slice(0, at))?.[0] ?? ""}${/^[^,;:–]*/u.exec(s.slice(at))?.[0] ?? ""}`;
/** Reviews quoted on a page, job offers, news of one evening. */
const NOT_THE_PLACE =
  /heilig ?abend|silvester|feiertag|stellenangebot|m\/w\/d|wir suchen|bewerb|mitarbeiter(in)?\b|cookie|datenschutz|newsletter|\bag gegr[üu]ndet/i;

/** What was, will be, or is for some only is nothing that a guest finds there. */
const NOT_NOW =
  /(?<!\p{L})(ehemalig\p{L}*|vormalig\p{L}*|einstig\p{L}*|früher(e[rnms]?)?|eingestellt|vorübergehend|bis auf weiteres|geschlossen|nicht mehr|in planung|geplant|demnächst|in kürze|(?<!bis )bald|coming soon|soon|former(ly)?|temporarily|(currently|permanently) closed|no longer|used to|binnenkort|voormalige?|tijdelijk|niet meer|bientôt|ancien(ne)?|temporairement|ne plus)(?!\p{L})/iu;
/** "Wir planen einen Biergarten", "Our beer garden will open in spring", "bis 2024 hatten wir": */
const OTHER_TIMES =
  /(?<!\p{L})(planen|plant|plans?|planned|planning|wir hatten|es gab|gab es|we had|there was|used to|will (open|be)|opens in|eröffnen|entsteht|hadden|komt er|nous avions|il y avait|ouvrira|(bis|until|till|tot|jusqu'en) (ende |anfang |mitte |\p{L}+ )?20\d\d)(?!\p{L})/iu;
/** What a sentence says about another time than the day it was read (`year`). */
const notNow = (s: string, year: number) =>
  NOT_NOW.test(s) ||
  OTHER_TIMES.test(s) ||
  [...s.matchAll(/(?<!\d)20\d\d(?!\d)/g)].some(([y]) => Number(y) > year);
const FOR_SOME =
  /(nur|ausschlie(ß|ss)lich|exklusiv|only|alleen|uniquement|réservé\p{L}*) (\S+ ){0,2}(für|for|voor|pour|aux?) (\S+ ){0,3}(haus|hotel|übernachtungs|pensions)?-?(gäste|guests|gasten|clients|mitglieder|members|bewohner)|(haus|hotel|pensions|übernachtungs|overnight|resident)[- ]?(gäste|guests|gasten)|(guests|members|residents) only/iu;

/** `menu`: words that a dish's name brings along don't describe the place. */
export function extractTraits(doc: Doc): Fact[] {
  const out = new Map<TraitId, Fact>();
  const year = Number(doc.fetchedAt.slice(0, 4));
  // (an emoji's invisible second half and the colour of its skin)
  const all = sentences(doc.text.replace(/\uFE0F|\p{Emoji_Modifier}/gu, ""));
  for (const [i, s] of all.entries()) {
    // (an FAQ's question)
    const before = (all[i - 1] ?? "").slice(0, 600);
    if (s.length > 600 || s.length < 4 || NOT_THE_PLACE.test(s) || SOME_OF_THEM.test(s)) continue;
    const form = isForm(s);
    const following = (all[i + 1] ?? "").slice(0, 600);
    // both answers in lines of their own: nobody has ticked one yet, or we can't see which
    const nextForm =
      isForm(following) ||
      BOX_FIRST.test(following) ||
      ONLY_BOX.test(following) ||
      // ("Bitte wählen" may stand above them)
      [1, 2, 3, 4, 5, 6].some((k) => {
        const [one = "", other = ""] = all.slice(i + k, i + k + 2);
        const both = answers(one) && answers(other) && one !== other;
        // two claims above their two answers
        if (refuses(one) && refuses(other)) return true;
        // (a line to fill in may stand behind them)
        const short = one.replace(/[^\p{L} ]/gu, "").length < 40;
        return both && short && (k === 1 || isYes(one) || isYes(other));
      });
    for (const [id, rule] of Object.entries(RULES) as Array<[TraitId, Rule]>) {
      const known = out.get(id);
      // a "no" outweighs a "yes": the exception is said once, the praise everywhere
      if (known && known.type === "trait" && !known.value) continue;
      if (rule.not?.test(s)) continue;
      let value: boolean | undefined;
      let words = s;
      let m = rule.no?.exec(s);
      if (m) value = false;
      else {
        // the mark in a cell of its own: with a cross on either side nobody knows whose it is
        const no =
          deniedBy(following) ||
          // "Dogs allowed", "Chiens acceptés", "No": the same said twice, and one answer
          deniedBy(all.slice(i + 1).find((l, k) => k > 2 || !rule.yes.test(l)) ?? "") ||
          ONLY_CROSS.test(before) ||
          ONLY_BOX.test(before) ||
          nextForm ||
          // a form: "Hunde erlaubt: ☐ ja ☒ nein"
          form;
        m = no ? null : affirmed(rule.yes, s);
        const apart =
          notNow(s, year) || FOR_SOME.test(s) || (!!m && NEXT_DOOR.test(breath(s, m.index)));
        if (m) value = QUESTION.test(s) || apart ? undefined : true;
        // "Dürfen Hunde mit?" – "Ja, …"
        else if (QUESTION.test(before) && before.length < 160 && (YES.test(s) || NO.test(s))) {
          m = rule.yes.exec(before);
          if (m && !rule.not?.test(before)) {
            const yes = YES.test(s);
            // ("Kostet das WLAN etwas? Nein": a no to that isn't a no to the thing itself)
            if (yes ? !NEGATED.test(s) && !apart : IS_THERE.test(before)) value = yes;
            words = `${before} ${s}`;
          }
        }
      }
      if (value === undefined || !m || (known && value)) continue;
      out.set(id, {
        type: "trait",
        trait: id,
        value,
        url: doc.url,
        quote: quote(words, m.index, m.index + m[0].length),
        seen: doc.fetchedAt.slice(0, 10),
      });
    }
  }
  return [...out.values()];
}

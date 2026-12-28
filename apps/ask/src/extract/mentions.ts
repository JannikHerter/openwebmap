import type { Doc } from "../crawl/site.ts";
import { type Dish, quote, type Source } from "../facts.ts";
import { fold } from "./match.ts";
import { isDish, isFood, outdated } from "./menu.ts";
import { shown } from "./site.ts";
import { NEGATED, sentences } from "./traits.ts";

/**
 * Dishes a page names without a price ("Hausgemachte Maultaschen, Zwiebelrostbraten"). Which
 * words are dishes we learn from the menus we did read, so nobody keeps a list. Pure.
 */

const wordsOf = (text: string) => fold(text).split(/[^a-z]+/);
/** Words on menus that aren't food. */
const NOT_A_DISH =
  /^(unser|frisch|hausg|haus|gross|klein|portion|stuck|person|vegan|vegeta|gluten|scharf|warm|kalt|preis|menu|karte|speise|tages|mittag|abend|woche|montag|diens|mittw|donner|freitag|samst|sonnt|januar|februar|inkl|dazu|oder|ohne|auch|ihrer|liter|flasch|glas$|aller|zusatz|spezial|classic|original|special|extra|gemischt|hausge|serviert|verschied|saison|region|gericht|restaurant|kitchen|house|bistro|stadt|munster|donau|schwab|deutsch|italie|with|from|fresh|homemade|served)|liebhaber|lovers?$/;

/** What a dish is like, not what it is: "gebratene" fits any plate. */
const LIKE =
  /^((angebraten|gratiniert|ge(back|brat|grill|koch|full|rost|schmor|topp)|frittiert|mariniert|paniert|uberback|eingelegt|flambiert|karamellisiert|ummantelt|luftgetrocknet|knusprig|wurzig|pikant|fruchtig|kraftig|ofenfrisch|exotisch|doppelt|griechisch|indisch|irisch|japanisch|vietnamesisch|mediterran|klassisch|traditionell|lecker|getrocknet|zubereitet|zubuchbar)\p{L}*|(gross|klein|bunt|braun|grun|weiss|schwarz|rot|heiss|suss|sauer|saur|zart|wild|normal|schweizer|elsasser|wiener)(e[mnrs]?|er)?)$/u;
const NO_FOOD = new Set(
  "alice alternative apple aurora backofen baked basic before beilage beilagen black bombe breaded brown buddha crispy crunchy contadina della deluxe double dream french fried fruity fullung getrank gewurzen glass golden gourmet greek green grill grilled grillen hanoi heaven honey hunger italia jahreszeit italian kannchen klassiker konventbau kugel kugeln large lehmofen lollipop lover lucky mafia meistens mexican mildly mixed nature ochsen paris phong peking pfanne piccolo platte power prime pulled rinder rings roast rohgewicht royal saigon scheiben schweine siciliana small sonderfuhrungen spicy split spring stagione stagioni sticks streifen style summer swabian sweet swiss taglich tasse teller tender vanilla vietnam vietnamese wahlweise white wings zweierlei".split(
    " ",
  ),
);

/** A word as it is spelled, if that has an umlaut: a "Bürger" is no "Burger", "Küchen" no "Kuchen". */
const umlaut = (word: string) => {
  const small = word.toLowerCase().normalize("NFC");
  return /[äöü]/.test(small) ? small : undefined;
};

/** "Für die kalte Jahreszeit oder den kleinen Hunger empfehlen wir …" above a price is no name. */
const isSentence = (name: string) => name.length > 60 || /\p{Ll}{2}[.!?]$/u.test(name);

/**
 * Words that stand on the menus of at least two places, folded; those with an umlaut are in it
 * the way they are spelled, too.
 */
export function dishWords(menus: Dish[][]): Set<string> {
  const seen = new Map<string, number>();
  const umlauts = new Map<string, string>();
  for (const menu of menus) {
    const own = new Set(
      menu
        .filter((d) => d.course !== "drink" && d.course !== "party")
        .flatMap((d) => [
          ...(isSentence(d.name) ? [] : wordsOf(d.name)),
          // (what is in a dish names spices and moods too)
          ...(d.text.match(/\p{L}+/gu) ?? []).filter(isFood).flatMap(wordsOf),
        ])
        .filter((w) => w.length >= 5 && !NOT_A_DISH.test(w) && !LIKE.test(w) && !NO_FOOD.has(w)),
    );
    for (const w of own) seen.set(w, (seen.get(w) ?? 0) + 1);
    for (const { name } of menu)
      for (const word of name.match(/\p{L}+/gu) ?? []) {
        const spelled = umlaut(word);
        if (spelled) umlauts.set(spelled, fold(word));
      }
  }
  const known = new Set([...seen].filter(([w, n]) => n > 1 || isDish(w)).map(([w]) => w));
  const spelled = [...umlauts].filter(([, w]) => known.has(w)).map(([word]) => word);
  return new Set([...known, ...spelled]);
}

/** How often a word stands on the websites of places to eat, and of all others. */
export interface Spread {
  eating: number;
  others: number;
}

/**
 * Words like "nicht", "direkt" or "buchen" are on menus too. What tells them from food: museums,
 * hairdressers and shops use them half as often as restaurants do, or more.
 */
export function everyday(words: Map<string, Spread>, places: Spread): Set<string> {
  const share = (n: number, of: number) => n / Math.max(1, of);
  return new Set(
    [...words]
      .filter(
        ([, n]) =>
          n.others >= 5 && share(n.others, places.others) >= share(n.eating, places.eating) / 2,
      )
      .map(([w]) => w),
  );
}

/** "Sushi, ein Gyros-Teller vom Griechen, ein Curry vom Inder": what a delivery site has elsewhere. */
const NOT_OURS =
  /(?<!\p{L})(vom|beim) (Griechen|Inder|Italiener|Chinesen|Thail[äa]nder|Thai|T[üu]rken|Japaner|Vietnamesen|Mexikaner)(?!\p{L})/iu;
/** "Eier · Fisch · Erdnüsse · Soja · Sellerie": what the letters behind a dish stand for. */
const isAllergens = (s: string) =>
  new Set(
    [
      ...s.matchAll(
        /krebstier|schalenfr[üu]cht|weichtier|lupin|schwefeldioxid|sulfit|erdn[üu]ss|sesam|sellerie|senf|soja|gluten|crustace|mollus|celery|mustard|peanut|arachide|moutarde|c[ée]leri|selderij|mosterd|pinda|schaaldier|weekdier/giu,
      ),
    ].map((m) => m[0].toLowerCase()),
  ).size > 3;

/** The fourteen that have to be named, with fish, milk, eggs and nuts, that are also food. */
const ALLERGEN =
  "krebstiere?n?|schalenfr[üu]chten?|weichtiere?n?|lupinen?|schwefeldioxid|sulfite?n?|farbstoffe?n?|konservierungsstoffe?n?|erdn[üu]sse?n?|sesam|sellerie|senf|soja(bohnen?)?|gluten|weizen|getreide|crustaceans?|crustac[ée]s|mollus[ck]s?|mollusques|celery|mustard|peanuts?|arachides?|moutarde|c[ée]leri|selderij|mosterd|pinda.?s?|schaaldieren|weekdieren|fisch|fish|poissons?|vis|(kuh)?milch|milk|lait|melk|laktose|lactose|ei(er)?n?|eggs?|[œo]e?ufs?|eieren|n[üu]ssen?|nuts?|noten|soya?|bl[ée]|wheat|tarwe";
const SAID = new RegExp(`(?<!\\p{L})(${ALLERGEN})(?!\\p{L})`, "giu");
/** What else stands on such a line: "h/ Nüsse (Schalenfrüchte)", "Fi mit Fisch", "SEL mit Sellerie". */
const BESIDE =
  /(?<!\p{L})(\p{L}{1,2}|\p{Lu}{3}|und|and|oder|mit|with|avec|met|inkl|incl|einschlie(ß|ss)lich|including|haltig\p{L}*|[Ss][üu](ß|ss)ungsmittel\p{L}*|[Pp]hosphate?|[Tt]aurin|[Kk]offein|[Cc]hinin)(?!\p{L})/gu;
/** Words only the law uses: a menu says "Muscheln" and "Meeresfrüchte". */
const LEGAL =
  /(?<!\p{L})(krebstier|weichtier|schwefeldioxid|sul(ph|f)ur dioxide|lupine|allergen|zusatzstoff|weekdier|schaaldier|mollus[ck]s?(?!\p{L})|spuren von|traces of|sporen van|traces de|verzicht auf)|products? thereof|gesundheitlich|undercooked|(kann|k[öo]nn(en|te)) .{0,60}enthalten|may contain|peu(t|vent) contenir|(kan|kunnen) .{0,60}bevatten|^\W*(enth[äa]lt|contains|contient|bevat)(?!\p{L}).{0,30}$/iu;
/** The same beside one of them: "Fisch und daraus gewonnene Erzeugnisse". */
const OF_THEM =
  /(?<!\p{L})(daraus|hieraus|davon|erzeugnisse?|thereof|daarvan|op basis van|à base de|dérivés|glutenhaltig\p{L}*)(?!\p{L})|\p{L}erzeugnisse/iu;
/** "Bei Allergien gegen Fisch …", "Gerichte mit Fisch sind mit (D) gekennzeichnet" */
const FOR_ALLERGICS =
  /(?<!\p{L})(allerg\p{L}*|unvertr[äa]glich\p{L}*|intoleran\p{L}*|(in )?unserer? k[üu]che .{0,60}verarbeitet|k[üu]che verarbeitet|gekennzeichnet)(?!\p{L})/iu;
const GRAINS_AND_NUTS =
  /(?<!\p{L})(krustentiere?|crustac|mandeln?|haseln[üu]sse|waln[üu]sse|cashew|pistazien|dinkel|roggen|gerste|hafer)/iu;
/** "i) Sellerie", "D Fisch", "4. Fisch" */
const LETTERED = /^\W*[a-z\d]{1,2}(?!\p{L})\W*\p{L}+/iu;
/**
 * "Fisch und Fischerzeugnisse", "Sellerie" on a line of its own among the others: what the letters
 * stand for, and no dish. ("Tofu mit Sesam" is one.)
 */
function isLegend(all: string[], at: number): boolean {
  const own = all[at] as string;
  if (own.length > 400) return false;
  if (
    LEGAL.test(own) ||
    (OF_THEM.test(own) && GRAINS_AND_NUTS.test(own)) ||
    (own.search(SAID) >= 0 && (OF_THEM.test(own) || FOR_ALLERGICS.test(own)))
  )
    return true;
  // "In der Küche verarbeiten wir Milch, Eier und Fisch", "Allergien? Fisch, Nüsse und Milch: …"
  const named = new Set([...own.matchAll(SAID)].map((m) => m[0].toLowerCase())).size;
  if (named > 1 && /allerg|unvertr[äa]glich|intoleran/iu.test(all[at - 1]?.slice(-80) ?? ""))
    return true;
  if (named > 2 && /k[üu]che/iu.test(own) && /verarbeite[nt]/iu.test(own)) return true;
  const said = (line: string) => {
    const kinds = [...line.matchAll(SAID)].map((m) => m[0].toLowerCase());
    return /\p{L}/u.test(line.replace(SAID, " ").replace(BESIDE, " ")) ? [] : kinds;
  };
  const kinds = new Set(said(own));
  const inOne = kinds.size;
  if (!inOne) return false;
  for (const step of [-1, 1])
    for (let i = at + step, seen = 0; seen < 5; i += step) {
      const line = all[i];
      if (line === undefined || /\d[.,]\d\d|€/.test(line)) break;
      // (the letters may stand on lines of their own)
      if (line.length > 2) seen++;
      for (const word of said(line)) kinds.add(word);
    }
  // ("i) Sellerie", or "Fisch D, Milch G, Ei C" in one line)
  return kinds.size > (LETTERED.test(own) || inOne > 2 ? 2 : 3);
}

/** A house or a song that is called like a dish: "das Restaurant Zur Forelle", "„Die Forelle“". */
const CALLED_SO = /\S\s+["„“»‚‘]?Zu[rm]\s+$|["„“»‚‘](Zu[rm]|Der|Die|Das)\s+$/u;
/** "Bohnen aus Äthiopien, frisch geröstet", but not "Baked beans on toast" beside the coffee. */
const ROASTED =
  /kaffee|coffee|koffie|caf[ée]|espresso|ger[öo]stet|r[öo]st(er|ung)|barista|arabica|robusta/iu;
const COOKED =
  /baked|gebacken|gebraten|gr[üu]ne|green|wei(ß|ss)e|white|schwarz|black|dicke|rote|kidney|toast|speck|salat|chil/iu;

/** The dish words on a place's pages, each with the first sentence that has it and no "no". */
export function mentions(docs: Doc[], known: ReadonlySet<string>): Map<string, Source> {
  const out = new Map<string, Source>();
  for (const doc of docs.filter((d) => !outdated(d))) {
    const all = sentences(doc.text);
    for (const [at, s] of all.entries()) {
      let no: boolean | undefined;
      for (const m of s.matchAll(/\p{L}+/gu)) {
        const w = fold(m[0]);
        if (!known.has(w) || !known.has(umlaut(m[0]) ?? w) || out.has(w)) continue;
        // ("Was ist Ihre Lieblingspizza?" says nothing about the menu)
        no ??=
          NEGATED.test(s) ||
          /\?\P{L}*$/u.test(s) ||
          NOT_OURS.test(s) ||
          isAllergens(s) ||
          isLegend(all, at);
        if (no) break;
        // "Ruff's Burger" is a name, and may be another business's
        if (/\p{Lu}\p{L}*['’`´]s\s+$/u.test(s.slice(0, m.index))) continue;
        if (
          CALLED_SO.test(s.slice(0, m.index)) ||
          (/^(bohnen|beans)$/.test(w) &&
            (ROASTED.test(s) ||
              (!COOKED.test(s) && ROASTED.test(all.slice(Math.max(0, at - 5), at + 6).join(" ")))))
        )
          continue;
        out.set(w, {
          url: doc.url,
          quote: shown(doc, quote(s, m.index, m.index + m[0].length)),
          seen: doc.fetchedAt.slice(0, 10),
        });
      }
    }
  }
  return out;
}

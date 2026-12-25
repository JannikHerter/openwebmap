import { distanceM, type LngLat } from "../lib/geo.ts";
import { type SavedPlace, sameName } from "../place/saved.ts";
import { normalize } from "../search/intent.ts";
import type { Place } from "../search/photon.ts";

/** What "home" or "my mother" means: looked up among the places saved on this device. Pure. */

const HOME =
  /^(home|house|zuhause|hause|haus|daheim|heim|thuis|huis|maison|domicile|moi|mir|uns|ev|eve|evim|evime|البيت|المنزل|بيتي|منزلي)$/u;
const WORK =
  /^(work|office|job|arbeit|buro|werk|kantoor|travail|bureau|boulot|is|ise|isim|isyeri|ofis|ofisim|العمل|عملي|المكتب|مكتبي)$/u;
/** Whose it is: the words after it are no place's name. */
const MINE =
  /^(my|our|mein|meine[rnms]?|unser|unsere[rnms]?|mijn|onze?|mon|ma|mes|notre|nos|benim|bizim)$/;
/** People, named without a "my" ("zu Oma", "annem", "chez mamie"). */
const PERSON =
  /^(mom|mum|dad|grandma|grandpa|granny|mama|mami|mutti|papa|papi|vati|oma|opa|omi|opi|maman|mamie|papy|papi|annem(e)?|babam(a)?|anneannem|babaannem|dedem|kardesim|ablam|abim|امي|أمي|والدتي|أبي|ابي|والدي|أختي|اختي|أخي|اخي|جدتي|جدي)$/u;
const BEFORE =
  /^(mir|uns|the|to|at|from|near|zu|zum|zur|nach|bei|beim|von|der|die|das|den|dem|naar|bij|van|de|het|a|au|chez|la|le|les|l|du|إلى|الى|عند|من)$/u;

/** (composed again: the lists above are, and "أ" comes apart) */
const plain = (text: string) => normalize(text).normalize("NFC");

/** The words that name the place, and whether they are the user's own words for it. */
export function ownWords(text: string): { words: string; own: boolean } {
  const all = plain(text)
    // "my mother's", "Oma's"
    .replace(/['’]s\b/g, "")
    .split(/[\s'’]+/)
    .filter(Boolean);
  let own = false;
  let first = 0;
  while (first < all.length - 1) {
    const word = all[first] as string;
    if (MINE.test(word)) own = true;
    else if (!BEFORE.test(word)) break;
    first++;
  }
  const words = all.slice(first).join(" ");
  return { words, own: own || HOME.test(words) || WORK.test(words) || PERSON.test(words) };
}

const hasWords = (text: string | undefined, words: string) =>
  !!text && ` ${plain(text).replace(/[^\p{L}\p{N}]+/gu, " ")} `.includes(` ${words} `);

/**
 * The saved places the words can mean: home and work, else places of that name, else a list of
 * that name, else, for the user's own words, those with the words in name, list or note ("my
 * mother": "Mother's flat"). Not that last one for a name like "Ulm", which is a town.
 * `sure`: it is the user's name for the place, not only a word in it ("my house": "Opera House").
 */
export function savedFor(
  text: string,
  saved: SavedPlace[],
): { among: SavedPlace[]; sure: boolean } {
  const { words, own } = ownWords(text);
  const label = HOME.test(words) ? "home" : WORK.test(words) ? "work" : undefined;
  const labelled = label ? saved.filter((p) => p.label === label) : [];
  if (labelled.length) return { among: labelled, sure: true };
  const named = saved.filter((p) => sameName(p.name, text) || sameName(p.name, words));
  if (named.length) return { among: named, sure: true };
  const listed = saved.filter((p) => p.list && (sameName(p.list, text) || sameName(p.list, words)));
  if (listed.length || !own) return { among: listed, sure: true };
  const among = saved.filter((p) => [p.name, p.list, p.note].some((own) => hasWords(own, words)));
  return { among, sure: false };
}

/** What every town has one of: which one, only the map in view says. (Folded, in our languages.) */
const EVERYWHERE = new Set(
  (
    "main central old new town city centre center station railway train bus airport cathedral church minster " +
    "university hospital harbour harbor port river market square castle museum zoo park library cinema theatre hall mosque beach lake " +
    "haupt hauptbahnhof bahnhof bhf hbf zob busbahnhof flughafen altstadt innenstadt stadtmitte mitte zentrum stadtzentrum dom münster kirche " +
    "uni universität hochschule klinik krankenhaus hafen fluss markt marktplatz rathaus rathausplatz schloss burg messe messegelände stadtpark " +
    "weststadt oststadt nordstadt südstadt westbad ostbad nordbad südbad stadtmauer stadtgarten landgericht amtsgericht " +
    "schlosspark bücherei bibliothek kino theater moschee strand see stadion freibad hallenbad schwimmbad " +
    "centraal centrum binnenstad oude stad kathedraal kerk universiteit ziekenhuis haven rivier stadhuis kasteel luchthaven vliegveld plein " +
    "gare centrale centre ville vieille vieux cathédrale église université hôpital rivière marché place mairie château aéroport " +
    "istasyon gar otogar merkez şehir üniversite hastane liman çarşı kale havalimanı cami katedral " +
    "المحطة محطة القطار المركز المدينة البلدة القديمة الجامعة المستشفى الميناء السوق المطار القلعة الكاتدرائية المسجد"
  )
    .split(" ")
    .map(plain),
);
export const isEverywhere = (words: string) =>
  plain(words)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .every((word) => EVERYWHERE.has(word) || BEFORE.test(word));
const STATION_WORDS =
  /^(main |central |train |railway )?(station|hauptbahnhof|bahnhof|gare|centraal|istasyon|gar)$/;

/** What such a word can stand for: no hotel, car park or playground with it in its name. */
const LANDMARK =
  /^(railway|public_transport|aeroway|place|boundary|historic|building|natural|water|man_made|landuse)=|^highway=(platform|bus_stop|pedestrian)$|^amenity=(place_of_worship|townhall|university|college|hospital|clinic|library|cinema|theatre|marketplace|bus_station|ferry_terminal)$|^tourism=(museum|attraction|zoo|gallery)$|^leisure=(park|garden|stadium|sports_centre|swimming_pool|water_park|swimming_area|marina)$/;

/** Shops and the like: somebody who means one says its name. */
const BUSINESS =
  /^(shop|office|craft|healthcare)=|^amenity=(restaurant|cafe|fast_food|bar|pub|biergarten|ice_cream|nightclub)$/;
/** Known by what it is, in any language: "main station" is "Ulm Hauptbahnhof". */
const STATION = /^railway=(station|halt)$|^public_transport=station$/;
export const isTown = (found: Place) =>
  /^(city|county|state|country)$/.test(found.kind ?? "") ||
  /^(place=(?!farm|isolated_dwelling|locality)|boundary=)/.test(found.category ?? "");
/** A town of some size: "Münster" is one, the village called "Altstadt" isn't meant. */
export const isBig = (found: Place) => /^place=(city|town)$/.test(found.category ?? "");
/** A river: the search knows one point of it, and that isn't where somebody means. */
export const isRiver = (found: Place) => /^waterway=(river|stream)$/.test(found.category ?? "");
const AIRPORT =
  /airport|airfield|aerodrome|flughafen|flugplatz|aeroport|luchthaven|vliegveld|havaliman|المطار|مطار/;
/** "Göppingen" isn't its airfield. */
export const isAirfield = (found: Place, words: string) =>
  /^aeroway=/.test(found.category ?? "") && !AIRPORT.test(plain(words));

/** How many letters one has to change to get from one word to the other. */
function edits(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(
          (row[j] ?? 0) + 1,
          (next[j - 1] ?? 0) + 1,
          (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    row = next;
  }
  return row[b.length] ?? 0;
}
/**
 * Whether a town was found by another of its names: "Den Bosch" is nothing like
 * 's-Hertogenbosch. What is a little like it may only be a guess ("Donau" for Donauwörth, "Fancy"
 * for Nancy).
 */
export function isAlias(found: Place, words: string): boolean {
  const said = plain(words);
  return (
    isBig(found) &&
    !isEverywhere(words) &&
    [found.name, found.localName ?? found.name].every((name) => {
      const its = plain(name);
      return !its.includes(said) && !said.includes(its) && edits(its, said) > 3;
    })
  );
}
/** Its name, as the words of `ownWords` are: "Münster" and "munster". */
export const isCalled = (found: Place, words: string) =>
  [found.name, found.localName].some(
    (name) => !!name && (sameName(name, words) || plain(name) === plain(words)),
  );
/** Farther than this from the map in view, "the station" is another town's. */
const NEAR_M = 30_000;
export const isNear = (found: Place, near: LngLat | undefined) =>
  !!near && distanceM(near, found.lngLat) < NEAR_M;
/**
 * The search always finds something: for a word we misread as a place's name ("somewhere fancy")
 * a nail studio, for "the station" the one in Berlin. So what it found has to have that name, and
 * what every town has must be near the map in view (`near`), else we ask. (That "Munich" is
 * München, `calledAbroad` finds out.)
 */
export function isMeant(found: Place, words: string, near?: LngLat): boolean {
  const category = found.category ?? "";
  if (isRiver(found)) return false;
  // (a stone for somebody of that name)
  if (category === "historic=memorial" && !found.tags?.wikidata) return false;
  if (isAirfield(found, words)) return false;
  const close = isNear(found, near);
  const same = isCalled(found, words);
  const big = same && isBig(found);
  if (isEverywhere(words) && !big && !(close && LANDMARK.test(category))) return false;
  // (somewhere far away nearly every word is a name: there it has to be a town, or well known)
  if (!close && !isTown(found) && !found.tags?.wikidata) return false;
  if (same) return true;
  if (BUSINESS.test(category)) return false;
  if (STATION.test(category) && STATION_WORDS.test(words)) return true;
  const its = (...texts: (string | undefined)[]) =>
    ` ${plain(texts.join(" ")).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const name = its(found.name, found.localName);
  const all = its(found.name, found.localName, found.address);
  const said = plain(words)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  // (Donauwörth isn't the Donau for being in the district of Donau-Ries)
  return (
    said.some((word) => name.includes(` ${word} `)) &&
    said.every((word) => all.includes(` ${word} `))
  );
}

const isStop = (p: Place) => /^(railway|public_transport|highway)=/.test(p.category ?? "");
/** What many towns have by the same name: a street, a square, a stop, a hamlet or a quarter. */
const LOCAL =
  /^(highway|railway|public_transport)=|^place=(square|village|hamlet|suburb|quarter|neighbourhood|farm|isolated_dwelling|locality)$/;
const isLocal = (p: Place) =>
  LOCAL.test(p.category ?? "") || BUSINESS.test(p.category ?? "") || !isKnown(p);
const SIGHT =
  /^(water|natural|boundary|historic)=|^tourism=(attraction|theme_park)$|^place=(city|town|island|region|state)$/;
const isKnown = (p: Place) => isTown(p) || !!p.tags?.wikidata;
/** A town that has more to its name than was said: "Naumburg (Saale)", "Staufen im Breisgau". */
const isShort = (p: Place, words: string) =>
  /^place=(city|town|suburb)$/.test(p.category ?? "") &&
  plain(p.name).replace(/ ?\(.*\)$| (an|am|im|in|bei|ob|vor|aan|op|a\.) .*$/, "") === plain(words);
const REGION_M = 60_000;
/** "The minster" is this town's; the one of the next town over isn't, if a city has that name. */
const IN_TOWN_M = 10_000;
/**
 * The one of the things found that is meant, if any. The search's first hit is right nearly
 * always: a town, a region or a sight is it wherever it is. Only what many towns have by the same
 * name is the one near the map in view (the Münsterplatz there, not the one in Bern), and of
 * words every town has ("the castle") only that. `abroad`: whether the first hit has the name in
 * another language.
 */
export async function pick(
  all: Place[],
  words: string,
  near: LngLat | undefined,
  abroad: () => Promise<boolean>,
): Promise<Place | undefined> {
  const found = all.filter((p) => !isAirfield(p, words));
  const [first] = found;
  if (!first) return undefined;
  const meant = found.filter((p) => isMeant(p, words, near));
  const called = meant.filter((p) => isCalled(p, words));
  const inView = meant.filter((p) => isNear(p, near));
  const away = (p: Place) => (near ? distanceM(near, p.lngLat) : Infinity);
  if (isEverywhere(words)) {
    const city = called.find((p) => p.category === "place=city");
    const here = city ? inView.filter((p) => p !== city && away(p) < IN_TOWN_M) : inView;
    // ("the castle" is no bus stop of that name, if there is a castle)
    const [best] = STATION_WORDS.test(plain(words))
      ? here
      : here.sort((a, b) => Number(isStop(a)) - Number(isStop(b)));
    return best ?? city;
  }
  // ("at the Neckar" is no snack bar of that name)
  const river = found.some((p) => isRiver(p) && isCalled(p, words));
  const sure = (p: Place | undefined) =>
    p && river && (BUSINESS.test(p.category ?? "") || !isCalled(p, words)) ? undefined : p;
  // Ehingen (Donau) and Geislingen an der Steige: the town near here, by its short name
  const small = /^place=(town|village|hamlet|suburb)$|^boundary=administrative$/;
  const short = found.filter((p) => isShort(p, words) && !isCalled(p, words));
  if (!isNear(first, near) && small.test(first.category ?? "")) {
    const [here] = short.filter((p) => away(p) < REGION_M);
    if (here) return here;
  }
  // ("in der Neustadt" in Dresden is the quarter, and no town by the sea; Berlin stays Berlin)
  const quarter = called.find(
    (p) =>
      /^(place=(suburb|quarter|neighbourhood)|boundary=administrative)$/.test(p.category ?? "") &&
      away(p) < IN_TOWN_M,
  );
  if (quarter && !isNear(first, near) && small.test(first.category ?? "")) return quarter;
  // (Freiburg: the canton or the city?)
  if (first.category === "place=state" && short.some((p) => away(p) < away(first)))
    return undefined;
  // (nor is Brunnen a municipality in Bavaria, seen from Luzern)
  const village = called.find((p) => p.category === "place=village" && isNear(p, near));
  if (first.category === "boundary=administrative" && !isNear(first, near) && village)
    return village;
  if (meant.includes(first)) {
    if (!isLocal(first) || (isNear(first, near) && isCalled(first, words))) return sure(first);
    const other =
      called.find((p) => away(p) < IN_TOWN_M) ?? called.find((p) => SIGHT.test(p.category ?? ""));
    if (other) return sure(other);
    // (three villages of that name, and none is near: we ask)
    const villages = called.filter((p) =>
      /^place=(village|suburb|quarter)$/.test(p.category ?? ""),
    );
    if (villages.some((p) => distanceM(p.lngLat, first.lngLat) > NEAR_M)) return undefined;
    if (called[0]) return sure(called[0]);
  }
  const alias = found.slice(0, 3).find((p) => isAlias(p, words));
  if (alias) return alias;
  // ("Den Bosch" may be 's-Hertogenbosch: then what only has the word in its name isn't sure)
  const within = (p: Place) => plain(p.localName ?? p.name).includes(plain(words));
  if (found.slice(0, 3).some((p) => isBig(p) && !meant.includes(p) && within(p))) return undefined;
  if (meant.includes(first)) return sure(first);
  if (first === all[0] && isTown(first) && (await abroad())) return first;
  return isBig(first) ? undefined : sure(inView[0] ?? meant.find(isTown));
}

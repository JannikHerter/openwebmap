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
  /^(place|boundary)=/.test(found.category ?? "");
/** A town of some size: "Münster" is one, the village called "Altstadt" isn't meant. */
const BIG = /^place=(city|town)$/;
/** A river: the search knows one point of it, and that isn't where somebody means. */
export const isRiver = (found: Place) => /^waterway=/.test(found.category ?? "");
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
  const close = isNear(found, near);
  const same =
    sameName(found.name, words) || (!!found.localName && sameName(found.localName, words));
  const big = same && BIG.test(category);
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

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

/** Shops and the like: somebody who means one says its name. */
const BUSINESS =
  /^(shop|office|craft)=|^amenity=(restaurant|cafe|fast_food|bar|pub|biergarten|ice_cream|nightclub)$/;
/** Known by what they are, in any language: "main station" is "Ulm Hauptbahnhof". */
const LANDMARK = /^(railway|public_transport|aeroway|place|boundary|natural|waterway)=/;
const TOWN = /^(city|county|state|country)$/;
/**
 * The search always finds something: for a word we misread as a place's name ("somewhere fancy")
 * a nail studio. So what it found has to have that name, else we ask. (Towns have one in every
 * language: "Munich" is München.)
 */
export function isMeant(found: Place, words: string): boolean {
  const category = found.category ?? "";
  if (sameName(found.name, words)) return true;
  if (BUSINESS.test(category)) return false;
  if (TOWN.test(found.kind ?? "") || LANDMARK.test(category)) return true;
  const its = ` ${normalize([found.name, found.localName, found.address].join(" "))} `.replace(
    /[^\p{L}\p{N}]+/gu,
    " ",
  );
  return normalize(words)
    .split(/[^\p{L}\p{N}]+/u)
    .every((word) => its.includes(` ${word}`));
}

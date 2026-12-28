/**
 * Parsers for the open media sources. Pure functions over the APIs' JSON, unit-tested
 * against real responses in test/fixtures.
 */

import type { PhotoVia } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { licenseUrl as knownLicense } from "@openwebmap/shared/licenses";

/** An extra Wikidata view needs a credit the clients can link before it joins the gallery. */
export type CommonsVia = PhotoVia | "view";

/** A photo before its URL is turned into one of our proxy URLs. */
export interface RawPhoto {
  src: string;
  /** A smaller version for the card, where the source has one (Panoramax's thumbnail). */
  smallSrc?: string;
  width?: number;
  height?: number;
  kind: "photo" | "street";
  author?: string;
  license?: string;
  licenseUrl?: string;
  sourceUrl: string;
  source: "Wikimedia Commons" | "Panoramax";
  takenAt?: string;
  /** How it was found (see PlacePhoto.via). */
  via?: PhotoVia;
}

// --- Wikimedia Commons -----------------------------------------------------------------

/**
 * Commons file titles from OSM tags. `image` may be a Commons URL, "File:…" or an arbitrary
 * web URL; only Commons files are used (we can show their licence and author).
 */
export function commonsTitlesFromTags(tags: { image?: string; commons?: string }): {
  files: string[];
  category?: string;
} {
  const files: string[] = [];
  let category: string | undefined;
  const add = (value: string | undefined) => {
    for (const part of (value ?? "").split(";")) {
      const v = part.trim();
      if (!v) continue;
      const fromUrl = /commons\.wikimedia\.org\/wiki\/((?:File|Category):[^?#]+)/i.exec(v);
      const title = fromUrl?.[1] ? decodeURIComponent(fromUrl[1].replaceAll("_", " ")) : v;
      if (/^File:/i.test(title)) files.push(`File:${title.slice(5)}`);
      else if (/^Category:/i.test(title)) category ??= `Category:${title.slice(9)}`;
    }
  };
  add(tags.image);
  add(tags.commons);
  return { files: [...new Set(files)], ...(category ? { category } : {}) };
}

export function stripHtml(html: string | undefined): string | undefined {
  if (!html) return undefined;
  const text = html
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text || undefined;
}

/** Request the same reuse instructions for every gallery batch and street panorama. */
export const COMMONS_CREDIT_FIELDS =
  "Artist|LicenseShortName|LicenseUrl|Credit|Permission|Attribution";

// Commons' standard source line for panoramas imported from Mapillary asks for the artist.
const MAPILLARY_CREDIT =
  "This file comes from Mapillary, a service for sharing geotagged photos. All photos are under a CC BY-SA 4.0 license meaning the individual photographer must be credited for each image.";

interface CommonsCredit {
  license: string;
  author?: string;
  licenseUrl?: string;
}

/** Only credits both clients can give as plain text with links to the file and licence. */
export function commonsCredit(meta: Record<string, { value?: string }>): CommonsCredit | undefined {
  // Either field can specify different wording or require a link, even on CC files.
  if (meta.Permission?.value || meta.Attribution?.value) return undefined;
  const license = stripHtml(meta.LicenseShortName?.value);
  if (!license) return undefined;
  const credit: CommonsCredit = { license };
  if (license !== "Public domain") {
    const url = knownLicense(license);
    if (!url?.startsWith("https://creativecommons.org/")) return undefined;
    // The clients link by name. Don't substitute a different version or national port.
    const given = meta.LicenseUrl?.value
      ?.replace(/^http:/, "https:")
      .replace(/\/(?:deed\.[a-z-]+)?$/i, "");
    if (given && given !== url.slice(0, -1)) return undefined;
    credit.licenseUrl = url;
  }

  const artist = meta.Artist?.value;
  const author = stripHtml(artist);
  // Android gallery tiles take 40 characters. Never cut off a co-author or reuse note.
  if (author) {
    if (author.length > 40 || /<br\b/i.test(artist ?? "")) return undefined;
    credit.author = author;
  }
  if (credit.licenseUrl?.startsWith("https://creativecommons.org/licenses/")) {
    if (!author) return undefined;
    // Credit is the source, not a substitute for Artist. Skip unfamiliar instructions.
    const source = stripHtml(meta.Credit?.value);
    if (
      source &&
      source !== "Own work" &&
      !(source === MAPILLARY_CREDIT && license === "CC BY-SA 4.0")
    )
      return undefined;
  }
  return credit;
}

interface CommonsImageInfoResponse {
  query?: {
    pages?: Array<{
      title: string;
      missing?: boolean;
      imageinfo?: Array<{
        thumburl?: string;
        thumbwidth?: number;
        thumbheight?: number;
        descriptionurl?: string;
        extmetadata?: Record<string, { value?: string }>;
      }>;
    }>;
  };
}

/** Files that show no photo of the place: logos, coats of arms, maps, plans, flags … */
const NOT_A_PHOTO =
  /(^|[\s_(:-])(logo|wappen|coat[\s_]of[\s_]arms|blason|wapen|map|karte|kaart|plan|grundriss|plattegrond|signature|icon|flag|flagge|vlag|diagram|schema)([\s_).,-]|$)/i;

export const fileKey = (title: string) =>
  title
    .replace(/^File:/i, "")
    .replaceAll("_", " ")
    .trim();

/**
 * Photos from a Commons imageinfo answer, in the order the files were asked for (`order`;
 * the API sorts by title), without logos, maps and the like, nor very wide or tall images
 * (banners, panoramas that show up as a strip).
 */
export function parseCommonsImageInfo(
  json: CommonsImageInfoResponse,
  order: string[] = [],
  viaOf: ReadonlyMap<string, CommonsVia> = new Map(),
): RawPhoto[] {
  const out: RawPhoto[] = [];
  const rank = new Map(order.map((t, i) => [fileKey(t), i]));
  const pages = [...(json.query?.pages ?? [])].sort(
    (a, b) => (rank.get(fileKey(a.title)) ?? 99) - (rank.get(fileKey(b.title)) ?? 99),
  );
  for (const page of pages) {
    const info = page.imageinfo?.[0];
    if (page.missing || !info?.thumburl) continue;
    if (NOT_A_PHOTO.test(fileKey(page.title))) continue;
    const ratio = info.thumbwidth && info.thumbheight ? info.thumbwidth / info.thumbheight : 1;
    if (ratio > 3 || ratio < 1 / 3) continue;
    const credit = commonsCredit(info.extmetadata ?? {});
    if (!credit) continue;
    const via = viaOf.get(fileKey(page.title));
    if (via === "view" && (!credit.author || !credit.licenseUrl)) continue;
    const photo: RawPhoto = {
      ...credit,
      src: info.thumburl,
      kind: "photo",
      source: "Wikimedia Commons",
      sourceUrl:
        info.descriptionurl ??
        `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replaceAll(" ", "_"))}`,
    };
    if (via) photo.via = via === "view" ? "wikidata" : via;
    if (info.thumbwidth) photo.width = info.thumbwidth;
    if (info.thumbheight) photo.height = info.thumbheight;
    out.push(photo);
  }
  return out;
}

export function parseCommonsCategory(json: {
  query?: { categorymembers?: Array<{ title: string }> };
}): string[] {
  return (json.query?.categorymembers ?? [])
    .map((m) => m.title)
    .filter((t) => /\.(jpe?g|png|webp)$/i.test(t));
}

/** File titles of a Commons full-text search (`list=search`), in the order of the answer. */
export function parseCommonsSearch(json: {
  query?: { search?: Array<{ title: string }> };
}): string[] {
  return (json.query?.search ?? []).map((r) => r.title).filter((t) => /^File:.+\.jpe?g$/i.test(t));
}

/** Files of a Commons geosearch (`list=geosearch`, namespace 6), nearest first. */
export function parseCommonsGeosearch(json: {
  query?: { geosearch?: Array<{ title: string; dist?: number }> };
}): Array<{ title: string; dist: number }> {
  return (json.query?.geosearch ?? [])
    .filter((r) => /^File:.+\.jpe?g$/i.test(r.title))
    .map((r) => ({ title: r.title, dist: r.dist ?? 0 }))
    .sort((a, b) => a.dist - b.dist);
}

/**
 * Words that say what a place is, not which one it is. A name's type word has to be in the
 * title too: without it, "Apotheke am Neumarkt" finds photos of the Neumarkt and
 * "Paul-Lincke-Apotheke" the Paul-Lincke-Ufer (shops are often named after their street).
 */
const TYPE_WORDS = new Set(
  (
    "restaurant ristorante trattoria cafe koffie coffee eetcafe bar pub kneipe bistro " +
    "brasserie imbiss snackbar kebab doner pizzeria grill hotel hostel pension apotheke " +
    "apotheek pharmacy pharmacie baeckerei backerei bakery bakkerij bakker boulangerie " +
    "patisserie konditorei shop store winkel boutique supermarkt supermarket kiosk kirche kerk " +
    "church eglise kapelle chapel museum musee station bahnhof"
  ).split(" "),
);

/** Words that tell nothing at all: articles, prepositions, company forms. */
const FILLER_WORDS = new Set(
  (
    "the de het een la le les l der die das den dem zum zur zu am im an in und and en et of " +
    "van von du des au aux da di del st sint saint gmbh co kg bv nv"
  ).split(" "),
);

function normalizeWords(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Does a Commons file's title name the place? The words of its name (or of one of its
 * names: "Le Paon - De Pauw") have to be words of the title, apart from articles and the
 * like; at least 4 letters that are not a type word ("Bakery Cafe" has no name of its own).
 * A name without a type word stays the weak case ("St-Jean" finds "Jean-Yves").
 * A photo found near a place is only used when it does: a geosearch around a snack bar
 * otherwise answers with the underground station next door. Measured on 65 matches in
 * 8 cities (2026-12): about half were right without the type-word rule, most with it.
 */
export function titleNamesPlace(name: string, title: string): boolean {
  const words = new Set(
    normalizeWords(title.replace(/^File:/i, "").replace(/\.[a-z]+$/i, "")).split(" "),
  );
  return nameParts(name).some((tokens) => tokens.every((w) => FILLER_WORDS.has(w) || words.has(w)));
}

/**
 * Could a title name the place? Not when no part of its name is a name of its own: a
 * dropped pin's coordinates, or a type word alone ("Restaurant"). Its nearby search is
 * then not asked at all.
 */
export function nameCanMatch(name: string): boolean {
  return nameParts(name).length > 0;
}

/** The words of each of a place's names that can stand for it (see `titleNamesPlace`). */
function nameParts(name: string): string[][] {
  return name
    .split(/\s+[-–/|]\s+|;/)
    .map((part) => [...new Set(normalizeWords(part).split(" ").filter(Boolean))])
    .filter((tokens) => {
      const distinct = tokens.filter((w) => !TYPE_WORDS.has(w) && !FILLER_WORDS.has(w));
      return distinct.join("").length >= 4 && !distinct.every((w) => /^\d+$/.test(w));
    });
}

// --- Wikidata / Wikipedia ----------------------------------------------------------------

interface WikidataClaim<T> {
  rank?: "preferred" | "normal" | "deprecated";
  mainsnak?: { datavalue?: { value?: T } };
}

interface WikidataEntityResponse {
  entities?: Record<
    string,
    {
      descriptions?: Record<string, { value: string }>;
      claims?: {
        P18?: Array<WikidataClaim<string>>;
        /** Interior and night views on Commons. */
        P5775?: Array<WikidataClaim<string>>;
        P3451?: Array<WikidataClaim<string>>;
        P625?: Array<WikidataClaim<{ latitude?: number; longitude?: number }>>;
        /** street address (monolingual text) */
        P6375?: Array<WikidataClaim<{ text?: string; language?: string }>>;
        /** postal code */
        P281?: Array<WikidataClaim<string>>;
        /** phone number */
        P1329?: Array<WikidataClaim<string>>;
      };
      sitelinks?: Record<string, { title: string }>;
    }
  >;
}

/**
 * Wikipedia language codes that aren't the BCP 47 tag of their language (`als` is Alemannic,
 * not Tosk Albanian): the clients name the language of a text from its tag.
 */
const WIKI_TO_BCP47: Record<string, string> = {
  als: "gsw",
  simple: "en",
  "be-x-old": "be-tarask",
  "bat-smg": "sgs",
  "fiu-vro": "vro",
  "roa-rup": "rup",
  "zh-classical": "lzh",
  "zh-min-nan": "nan",
  "zh-yue": "yue",
  nrm: "nrf",
};

/** A wiki's language code (`de`, `als`) → the BCP 47 tag of the text's language. */
export function wikiLanguageTag(code: string): string {
  return WIKI_TO_BCP47[code] ?? code;
}

/**
 * The order in which a place's texts are tried: the UI language, then English (read by more
 * of our users than the local language of a place abroad), then the language of the OSM
 * `wikipedia` tag (usually the local one), then the region's languages.
 */
export function textLanguages(lang: string, tagLang?: string): string[] {
  return [...new Set([lang, "en", ...(tagLang ? [tagLang] : []), "de", "nl", "fr"])];
}

/** A property's values, best rank first, without deprecated ones. */
function claimValues<T>(claims: Array<WikidataClaim<T>> | undefined): T[] {
  const rank = (c: WikidataClaim<T>) => (c.rank === "preferred" ? 0 : 1);
  return (claims ?? [])
    .filter((c) => c.rank !== "deprecated")
    .sort((a, b) => rank(a) - rank(b))
    .map((c) => c.mainsnak?.datavalue?.value)
    .filter((v): v is T => v !== undefined && v !== null);
}

/** Wikidata's free-text values as one plain line: "Stationsplein 41<br />2515BV Den Haag" → "Stationsplein 41, 2515BV Den Haag". */
function plainLine(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*,\s*(,\s*)*/g, ", ")
    .trim()
    .slice(0, 160);
}

/** Address and phone of a Wikidata item (CC0), for places whose OSM data lacks them. */
export function parseWikidataContact(
  json: WikidataEntityResponse,
  lang: string,
): { address?: string; postcode?: string; phone?: string } {
  const claims = Object.values(json.entities ?? {})[0]?.claims;
  if (!claims) return {};
  const out: { address?: string; postcode?: string; phone?: string } = {};
  // Brussels has one per language: the user's, else the first (best ranked)
  const addresses = claimValues(claims.P6375).filter((v) => v.text?.trim());
  const address = addresses.find((v) => v.language === lang) ?? addresses[0];
  if (address?.text) out.address = plainLine(address.text);
  const postcode = claimValues(claims.P281).find((v) =>
    /^[A-Z0-9][A-Z0-9 -]{2,9}$/i.test(v.trim()),
  );
  if (postcode) out.postcode = postcode.trim();
  const phone = claimValues(claims.P1329).find((v) => /^\+?[0-9][0-9 ()./-]{5,24}$/.test(v.trim()));
  if (phone) out.phone = phone.trim();
  return out;
}

export function parseWikidata(
  json: WikidataEntityResponse,
  lang: string,
  tagLang?: string,
): {
  images: string[];
  /** Additional views, only for a place whose coordinates match the item. */
  views: string[];
  /**
   * The item's coordinates (P625), [lon, lat]. A chain's or a company's item has none
   * (Rossmann, Kruidvat), or those of its head office (REWE, Carrefour).
   */
  coords?: [number, number];
  description?: { text: string; lang: string };
  wikipedia?: { lang: string; title: string };
  wikivoyage?: { lang: string; title: string };
} {
  const entity = Object.values(json.entities ?? {})[0];
  if (!entity) return { images: [], views: [] };
  const images = (entity.claims?.P18 ?? [])
    .map((c) => c.mainsnak?.datavalue?.value)
    .filter((v): v is string => typeof v === "string")
    .map((v) => `File:${v}`);
  const views = [...claimValues(entity.claims?.P5775), ...claimValues(entity.claims?.P3451)]
    .filter((v) => typeof v === "string" && /^[^|]+\.(?:jpe?g|png|webp)$/i.test(v))
    .map((v) => `File:${v}`);
  const result: ReturnType<typeof parseWikidata> = { images, views };
  const at = entity.claims?.P625?.[0]?.mainsnak?.datavalue?.value;
  if (typeof at?.longitude === "number" && typeof at.latitude === "number")
    result.coords = [at.longitude, at.latitude];
  // a description says what the place is ("museum in Germany"): only the UI language and
  // English are worth it (the card already names the kind of place in the UI language)
  for (const l of [lang, "en"]) {
    const text = entity.descriptions?.[l]?.value;
    if (text) {
      result.description = { text, lang: l };
      break;
    }
  }
  const order = textLanguages(lang, tagLang);
  // sitelink keys spell a wiki's dashes as underscores (be_x_oldwiki)
  const site = (l: string, project: string) =>
    entity.sitelinks?.[`${l.replaceAll("-", "_")}${project}`];
  for (const l of order) {
    const link = site(l, "wiki");
    if (link) {
      result.wikipedia = { lang: l, title: link.title };
      break;
    }
  }
  for (const l of order) {
    const link = site(l, "wikivoyage");
    if (link) {
      result.wikivoyage = { lang: l, title: link.title };
      break;
    }
  }
  return result;
}

/** OSM `wikipedia=de:Title` → { lang, title }. */
export function parseWikipediaTag(
  tag: string | undefined,
): { lang: string; title: string } | undefined {
  const m = /^([a-z-]{2,12}):(.+)$/.exec(tag?.trim() ?? "");
  return m?.[1] && m[2] ? { lang: m[1], title: m[2] } : undefined;
}

export function parseWikipediaSummary(json: {
  extract?: string;
  type?: string;
  content_urls?: { desktop?: { page?: string } };
}): { text: string; url?: string } | undefined {
  if (!json.extract || json.type === "disambiguation") return undefined;
  // Take one continuous prefix. Matching sentence bodies can skip everything before
  // an internal full stop (e.g. "Mit täglich 329.000" became "000").
  let end: number | undefined;
  for (const match of json.extract.matchAll(/[.!?](?:\s|$)/g)) {
    const next = match.index + match[0].length;
    if (next > 320 && end) break;
    end = next;
  }
  const text = json.extract.slice(0, end).trim();
  const result: { text: string; url?: string } = { text };
  const url = json.content_urls?.desktop?.page;
  if (url) result.url = url;
  return result;
}

/**
 * The article's lead image as a Commons file ("File:…"), from a page summary: for places
 * whose Wikidata item has no image (P18) yet. Only JPEGs: an article's lead image is often a
 * locator map ("Neubörger in EL.svg"), a coat of arms ("DEU Ermstedt COA.svg") or a logo,
 * nearly always an SVG or PNG. Files uploaded to one Wikipedia only (not Commons) are left out.
 */
export function wikipediaSummaryImage(json: {
  originalimage?: { source?: string };
  thumbnail?: { source?: string };
}): string | undefined {
  const src = json.originalimage?.source ?? json.thumbnail?.source;
  // …/wikipedia/commons/thumb/c/c6/<file>/3840px-<file> or …/wikipedia/commons/c/c6/<file>
  const m = /\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/.exec(src ?? "");
  if (!m?.[1]) return undefined;
  let name: string;
  try {
    name = decodeURIComponent(m[1]).replaceAll("_", " ");
  } catch {
    return undefined;
  }
  return /\.jpe?g$/i.test(name) ? `File:${name}` : undefined;
}

/** The Wikidata item a page summary names ("Q153852"). */
export function wikipediaSummaryItem(json: { wikibase_item?: string }): string | undefined {
  return /^Q\d+$/.test(json.wikibase_item ?? "") ? json.wikibase_item : undefined;
}

// --- Panoramax -----------------------------------------------------------------------------

interface PanoramaxSearchResponse {
  features?: Array<{
    id?: string;
    geometry?: { coordinates?: [number, number] };
    properties?: { datetime?: string; license?: string; "view:azimuth"?: number };
    assets?: { thumb?: { href?: string }; sd?: { href?: string } };
    providers?: Array<{ name?: string }>;
    links?: Array<{ rel?: string; href?: string }>;
  }>;
}

/**
 * Picture ids of an OSM `panoramax` tag ("<uuid>" or "<uuid>;<uuid>"; clients join the
 * numbered keys `panoramax:0` … into it), at most 3.
 */
export function panoramaxIdsFromTag(tag: string | undefined): string[] {
  const ids = (tag ?? "")
    .split(";")
    .map((v) => v.trim().toLowerCase())
    .filter((v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v));
  return [...new Set(ids)].slice(0, 3);
}

/** The person who took a picture: the last producer (the first is often the instance). */
function panoramaxAuthor(providers: Array<{ name?: string }> | undefined): string | undefined {
  return [...(providers ?? [])].reverse().find((p) => p.name)?.name;
}

/**
 * The pictures an OSM object links to with its `panoramax` tag: a mapper chose them as
 * pictures of this object (often the shop front, from MapComplete), so they are photos of
 * the place, in the tag's order.
 */
export function parsePanoramaxTagged(json: PanoramaxSearchResponse, ids: string[]): RawPhoto[] {
  const out: RawPhoto[] = [];
  for (const id of ids) {
    const f = json.features?.find((x) => x.id === id);
    const src = f?.assets?.sd?.href ?? f?.assets?.thumb?.href;
    if (!f || !src) continue;
    if (!openLicense(f.properties?.license)) continue;
    const thumb = f.assets?.thumb?.href;
    const photo: RawPhoto = {
      src,
      ...(thumb && thumb !== src ? { smallSrc: thumb } : {}),
      kind: "photo",
      source: "Panoramax",
      sourceUrl: `https://api.panoramax.xyz/#focus=pic&pic=${id}`,
      via: "osm",
    };
    const license = f.properties?.license;
    if (license) photo.license = formatLicense(license);
    const author = panoramaxAuthor(f.providers);
    if (author) photo.author = author;
    if (f.properties?.datetime) photo.takenAt = f.properties.datetime;
    out.push(photo);
  }
  return out;
}

/** Non-commercial or no-derivatives: not open data, not shown. */
const NOT_OPEN = /(^|[-_ ])(NC|ND)([-_ ]|$)/i;

/** False for a non-commercial or no-derivatives licence (no licence: the instance's default). */
export function openLicense(license: string | undefined): boolean {
  return !license || !NOT_OPEN.test(license);
}

/** "CC-BY-SA-4.0" → "CC BY-SA 4.0" */
export function formatLicense(id: string): string {
  return id
    .replace(/^CC-BY-SA-/i, "CC BY-SA ")
    .replace(/^CC-BY-/i, "CC BY ")
    .replace(/^CC0-?1?\.?0?$/i, "CC0");
}

const rad = Math.PI / 180;

function bearing(from: [number, number], to: [number, number]): number {
  const y = Math.sin((to[0] - from[0]) * rad) * Math.cos(to[1] * rad);
  const x =
    Math.cos(from[1] * rad) * Math.sin(to[1] * rad) -
    Math.sin(from[1] * rad) * Math.cos(to[1] * rad) * Math.cos((to[0] - from[0]) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

/**
 * Street-level photos that look at the place: taken within `maxDistanceM` and with the camera
 * pointing at it (within `maxAngle`; pictures without a direction are left out). Closest
 * and newest first. The defaults are strict: of the pictures within 60 m and ±45°, only a
 * quarter showed the place itself (a sample of 15 shops and bars, 2026-12); the others a
 * road, a tunnel or the shop next door.
 */
export function selectPanoramax(
  json: PanoramaxSearchResponse,
  target: [number, number],
  maxDistanceM = 25,
  limit = 3,
  maxAngle = 25,
): RawPhoto[] {
  const candidates: Array<{ photo: RawPhoto; score: number }> = [];
  for (const f of json.features ?? []) {
    const pos = f.geometry?.coordinates;
    const src = f.assets?.sd?.href ?? f.assets?.thumb?.href;
    if (!pos || !src) continue;
    // MapComplete's uploads are close-ups of the object someone mapped (a defibrillator, a
    // bench), not a view of the street: not the photo of another place nearby
    if (/^https:\/\/panoramax\.mapcomplete\.org\//.test(src)) continue;
    if (!openLicense(f.properties?.license)) continue;
    const d = distanceM(pos, target);
    if (d > maxDistanceM || d < 3) continue;
    const azimuth = f.properties?.["view:azimuth"];
    if (typeof azimuth !== "number") continue;
    const diff = Math.abs(((bearing(pos, target) - azimuth + 540) % 360) - 180);
    if (diff > maxAngle) continue;
    const thumb = f.assets?.thumb?.href;
    const photo: RawPhoto = {
      src,
      ...(thumb && thumb !== src ? { smallSrc: thumb } : {}),
      kind: "street",
      source: "Panoramax",
      sourceUrl: f.id ? `https://api.panoramax.xyz/#focus=pic&pic=${f.id}` : "https://panoramax.fr",
      via: "street",
    };
    const license = f.properties?.license;
    if (license) photo.license = formatLicense(license);
    const author = panoramaxAuthor(f.providers);
    if (author) photo.author = author;
    if (f.properties?.datetime) photo.takenAt = f.properties.datetime;
    const ageYears = f.properties?.datetime
      ? (Date.now() - Date.parse(f.properties.datetime)) / (365 * 86_400_000)
      : 10;
    candidates.push({ photo, score: d + ageYears * 5 });
  }
  return candidates
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((c) => c.photo);
}

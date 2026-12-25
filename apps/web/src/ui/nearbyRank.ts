/**
 * Order and filters of the "nearby" list from what OSM says about the places (no ratings: open
 * data has none to speak of, see docs/research/2026-12-nearby-results.md).
 *
 * - Relevance: a notable place (a Wikidata item, a Wikipedia article, a photo, hotel stars) a
 *   bit further away comes before a plain one next door, as Google's "relevance" does with
 *   ratings. Only for the kinds of place people choose between (restaurants, sights); a
 *   pharmacy or a cash machine is wanted nearest first.
 * - Filters: chips made from the tags the results have (cuisine, vegan, outdoor seating …), so
 *   no chip leads to an empty list and none is offered that the area's data can't answer.
 *
 * The Android app's core/model/NearbyRank.kt is a port of this file: change both.
 */

import { distanceM, type LngLat } from "../lib/geo.ts";

type Tags = Record<string, string> | undefined;

/** Tags that show a place is looked after by mappers (and likely still there as mapped). */
const DETAIL_TAGS = [
  "opening_hours",
  "website",
  "contact:website",
  "phone",
  "contact:phone",
  "cuisine",
  "wheelchair",
  "outdoor_seating",
  "diet:vegetarian",
  "diet:vegan",
];

/**
 * How notable a place is, from 0 (a name and a kind) to about 2.3 (an article, a photo, five
 * stars and full details). A Wikidata item counts most: someone thought the place worth an
 * entry of its own. A chain's branch often carries the brand's item instead of its own, so
 * there it counts only with an article.
 */
export function notability(tags: Tags): number {
  if (!tags) return 0;
  let score = 0;
  const article = !!tags.wikipedia;
  if (tags.wikidata && (article || !tags.brand)) score += 1;
  if (article) score += 0.5;
  if (tags.image || tags.wikimedia_commons) score += 0.25;
  const stars = Number.parseFloat(tags.stars ?? "");
  if (stars > 0) score += Math.min(stars, 5) * 0.1;
  const details = new Set(DETAIL_TAGS.filter((k) => tags[k]).map((k) => k.replace("contact:", "")));
  score += Math.min(details.size, 6) * 0.05;
  return score;
}

/**
 * Notability against distance: each doubling of (150 m + distance) costs as much as a Wikidata
 * item gains. A museum with an article 450 m away comes before a plain one 150 m away, not
 * before one 50 m away.
 */
export function relevance(tags: Tags, distanceM: number): number {
  return notability(tags) - Math.log2(1 + Math.max(0, distanceM) / 150);
}

/** Most relevant first; equal ones nearest first. Doesn't change `list`. */
export function byRelevance<T extends { tags?: Record<string, string>; distance: number }>(
  list: readonly T[],
): T[] {
  return list
    .map((p) => ({ p, score: relevance(p.tags, p.distance) }))
    .sort((a, b) => b.score - a.score || a.p.distance - b.p.distance)
    .map(({ p }) => p);
}

// --- filters ---------------------------------------------------------------------------------

export type FilterGroup = "kind" | "brand" | "attr" | "cuisine";
export type Attr =
  | "vegetarian"
  | "vegan"
  | "glutenFree"
  | "halal"
  | "kosher"
  | "outdoor"
  | "wheelchair"
  | "takeaway"
  | "free";

/** "kind:museum", "brand:Aral" (as spelled in the list), "attr:vegan", "cuisine:pizza" */
export type FilterKey = `${FilterGroup}:${string}`;

export interface FilterOption {
  key: FilterKey;
  group: FilterGroup;
  value: string;
  count: number;
  /** A brand behind "More brands". */
  more?: true;
}

const yes = (v: string | undefined) => v === "yes" || v === "only" || v === "designated";

/** Each attribute's tag, and which places pass. A place without the tag doesn't say. */
const ATTRS: Record<Attr, [tag: string, test: (tags: Record<string, string>) => boolean]> = {
  vegetarian: ["diet:vegetarian", (t) => yes(t["diet:vegetarian"]) || yes(t["diet:vegan"])],
  vegan: ["diet:vegan", (t) => yes(t["diet:vegan"])],
  glutenFree: ["diet:gluten_free", (t) => yes(t["diet:gluten_free"])],
  // "limited" (some dishes) is not halal or kosher
  halal: ["diet:halal", (t) => yes(t["diet:halal"])],
  kosher: ["diet:kosher", (t) => yes(t["diet:kosher"])],
  // "sidewalk", "garden", "terrace", "pedestrian_zone" … say where, all mean yes
  outdoor: ["outdoor_seating", (t) => !!t.outdoor_seating && t.outdoor_seating !== "no"],
  wheelchair: ["wheelchair", (t) => t.wheelchair === "yes" || t.wheelchair === "designated"],
  takeaway: ["takeaway", (t) => yes(t.takeaway)],
  free: ["fee", (t) => t.fee === "no"],
};

export const ATTR_ORDER = Object.keys(ATTRS) as Attr[];

/** "regional;german" → ["regional", "german"] */
function cuisines(tags: Tags): string[] {
  return (tags?.cuisine ?? "")
    .split(";")
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
}

/** The OSM value of a place's kind: "amenity=fast_food" → "fast_food". */
function kindOf(category: string | undefined): string {
  return category?.split("=")[1] ?? "";
}

interface Filterable {
  category?: string;
  /** The same object found under other tags too (a museum that is an attraction). */
  otherCategories?: string[];
  tags?: Record<string, string>;
}

/** All kinds of a place, once each. */
function kindsOf(p: Filterable): string[] {
  return [...new Set([p.category, ...(p.otherCategories ?? [])].map(kindOf).filter(Boolean))];
}

/**
 * Whose place it is: its brand. A charging station's operator first: 85 % of them name it in
 * OSM and the live feeds name nothing else, half as many have a brand.
 */
function brandsOf({ category, tags }: Filterable): string[] {
  const names = (category === "amenity=charging_station" && tags?.operator) || tags?.brand || "";
  return names.split(";").filter((name) => brandKeys(name).length);
}

/**
 * The names a brand goes by, the whole one last: "EnBW Energie AG" → enbw, enbwenergie,
 * enbwenergieag. So "ARAL" is "Aral", and "Esso Express", "Aral AG" and "BP FERMIN" (feeds add
 * the company or the station) are found under the shorter name.
 */
function brandKeys(name: string): string[] {
  const known = keysOfBrand.get(name);
  if (known) return known;
  let joined = "";
  const keys = name
    .normalize("NFKD")
    .replace(/[\p{M}'’`]/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => {
      joined += word;
      return joined;
    })
    .filter((key) => key.length > 1 || key === joined);
  keysOfBrand.set(name, keys);
  return keys;
}
/** A list asks for the same few names thousands of times. */
const keysOfBrand = new Map<string, string[]>();

const brandKey = (name: string) => brandKeys(name).at(-1) ?? "";

function has(p: Filterable, group: FilterGroup, value: string): boolean {
  if (group === "kind") return kindsOf(p).includes(value);
  if (group === "cuisine") return cuisines(p.tags).includes(value);
  if (group === "brand") return brandsOf(p).some((b) => brandKeys(b).includes(brandKey(value)));
  return !!p.tags && !!ATTRS[value as Attr]?.[1](p.tags);
}

/** Has it, or nobody mapped whether it does. */
function mayHave(p: Filterable, group: FilterGroup, value: string): boolean {
  if (has(p, group, value)) return true;
  if (group === "kind") return false;
  if (group === "brand") return !brandsOf(p).length;
  return !p.tags?.[group === "cuisine" ? "cuisine" : ATTRS[value as Attr]?.[0]];
}

function parse(key: FilterKey): [FilterGroup, string] {
  const i = key.indexOf(":");
  return [key.slice(0, i) as FilterGroup, key.slice(i + 1)];
}

/** What has to hold, each by one of its chips: pizza or burger, vegan, outdoor seating. */
export function filterParts(active: Iterable<FilterKey>): FilterKey[][] {
  const parts = new Map<string, FilterKey[]>();
  for (const key of active) {
    const [group] = parse(key);
    const part = group === "attr" ? key : group;
    parts.set(part, [...(parts.get(part) ?? []), key]);
  }
  return [...parts.values()];
}

/**
 * The place passes the active filters: any of a group's (pizza or burger), and every group
 * (vegan and outdoor seating). Places without the tag don't pass: the filter promises it.
 */
export function matchesFilters(p: Filterable, active: Iterable<FilterKey>, test = has): boolean {
  return filterParts(active).every((part) => part.some((key) => test(p, ...parse(key))));
}

/** The filters hide places that may well pass: nobody mapped whether they are halal. */
export function hidesUnknown(places: readonly Filterable[], active: Iterable<FilterKey>): boolean {
  return places.some((p) => !matchesFilters(p, active) && matchesFilters(p, active, mayHave));
}

/**
 * What to ask the search for (`osm_extra`) to find more places further away that pass the
 * filters few places do: one restaurant in a hundred says that it is halal, a brand has one or
 * two of the nearest stations. A brand in the spellings of `places`; empty: nothing to ask.
 */
export function furtherExtra(active: Iterable<FilterKey>, places: readonly Filterable[]): string[] {
  return filterParts(active).flatMap((part) => {
    const [[group, value]] = part.map(parse) as [[FilterGroup, string]];
    if (group === "attr" && (value === "halal" || value === "kosher"))
      return `${ATTRS[value][0]}:yes,only`;
    if (group !== "brand") return [];
    const wanted = part.map((key) => brandKey(parse(key)[1]));
    const names = [...part.map((key) => parse(key)[1]), ...places.flatMap(brandsOf)]
      .filter((name) => brandKeys(name).some((key) => wanted.includes(key)))
      .map((name) => name.trim().toLowerCase())
      // the parameter's own signs
      .filter((name) => !/[,|:]/.test(name));
    const values = [...new Set(names)].slice(0, 16).join();
    if (!values) return [];
    const charging = places.some((p) => p.category === "amenity=charging_station");
    return `brand:${values}${charging ? `|operator:${values}` : ""}`;
  });
}

type Listed = Filterable & { id: string; lngLat: LngLat };

/**
 * The places found further away that the list doesn't have yet. A live feed's station (its id is
 * "source:…", as an Overture place's) is the same as one of that kind and brand up to 150 m away.
 */
export function notListed<P extends Listed>(
  found: readonly P[],
  listed: readonly Listed[],
  active: Iterable<FilterKey>,
): P[] {
  const ids = new Set(listed.map((p) => p.id));
  const brands = [...active].filter((key) => key.startsWith("brand:"));
  const feed = listed.filter((p) => /^(?!overture:).+:/.test(p.id) && matchesFilters(p, brands));
  return found.filter(
    (p) =>
      !ids.has(p.id) &&
      !feed.some((f) => f.category === p.category && distanceM(f.lngLat, p.lngLat) < 150),
  );
}

/** Of the filters that left nothing: those no place passes, else all (none passes every one). */
export function emptiedBy<P, F extends { test: (p: P) => boolean }>(
  places: readonly P[],
  filters: F[],
): F[] {
  const alone = filters.filter(({ test }) => !places.some(test));
  return alone.length ? alone : filters;
}

const MAX_CUISINES = 6;
const MAX_KINDS = 5;
/** Brands with a chip at once; the rest are behind "More brands" (a city has 10 to 40). */
const MAX_BRANDS = 3;

/**
 * The brands of the places, the most frequent first, spelled as most of them do. A longer name
 * joins the shorter one it begins with when the list has that too. None when each has one
 * place: the list says as much. Chips that are on stay as they are.
 */
function brandOptions(places: readonly Filterable[], active: string[]): FilterOption[] {
  const spelled = new Map<string, Map<string, number>>();
  for (const value of active) spelled.set(brandKey(value), new Map([[value, Infinity]]));
  for (const name of places.flatMap(brandsOf)) {
    const key = brandKey(name);
    const names = spelled.get(key) ?? new Map<string, number>();
    spelled.set(key, names.set(name.trim(), (names.get(name.trim()) ?? 0) + 1));
  }
  const options = [...spelled]
    .filter(
      ([key, names]) =>
        active.some((value) => names.has(value)) ||
        brandKeys([...names.keys()][0] ?? "").every((k) => k === key || !spelled.has(k)),
    )
    .map(([, names]): FilterOption => {
      const [value = ""] = [...names].sort((a, b) => b[1] - a[1])[0] ?? [];
      const count = places.filter((p) => has(p, "brand", value)).length;
      return { key: `brand:${value}`, group: "brand", value, count };
    })
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  const isOn = (o: FilterOption) => active.includes(o.value);
  const several = options.some((o) => o.count > 1 && o.count < places.length);
  const offered = options.filter((o) => isOn(o) || (several && o.count < places.length));
  const first = offered.filter((o, i) => isOn(o) || (i < MAX_BRANDS && o.count > 1));
  if (offered.length - first.length < 2) return offered;
  return offered.map((o) => (first.includes(o) ? o : { ...o, more: true }));
}

/**
 * Chips for the list: kinds (when there are several: museums, parks), `brands` where wanted (not
 * among restaurants: their kitchen and terrace tell them apart), attributes, then the most
 * common cuisines. A chip is offered when some places have it but not all (then it would
 * filter nothing), and always while it is on. `labelled` drops values with no name in the
 * user's language (a raw "theme_park" in a German list looks broken).
 */
export function filterOptions(
  places: readonly Filterable[],
  active: ReadonlySet<FilterKey>,
  labelled: (group: FilterGroup, value: string) => boolean = () => true,
  brands = false,
): FilterOption[] {
  // each chip counted among the places it would choose from: those of the other chips that are
  // on (and of the other attributes: they add up), so no chip leads to an empty list
  const baseOf = (group: FilterGroup) => {
    const others =
      group === "attr" ? active : new Set([...active].filter((k) => parse(k)[0] !== group));
    return places.filter((p) => matchesFilters(p, others));
  };
  const offer = (group: FilterGroup, value: string, n: number, total: number, min: number) =>
    active.has(`${group}:${value}`) || (n >= min && n < total && labelled(group, value));
  const out: FilterOption[] = [];
  const push = (group: FilterGroup, value: string, n: number) =>
    out.push({ key: `${group}:${value}`, group, value, count: n });

  const kindBase = baseOf("kind");
  const kinds = new Map<string, number>();
  for (const p of kindBase) for (const k of kindsOf(p)) kinds.set(k, (kinds.get(k) ?? 0) + 1);
  const shownKinds =
    kinds.size > 1
      ? [...kinds]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .filter(([k, n]) => offer("kind", k, n, kindBase.length, 2))
          .slice(0, MAX_KINDS)
      : [];
  // an active kind stays too (else "Search this area" in a park-only area keeps filtering for
  // museums, with no chip left to switch that off)
  for (const key of active) {
    const [group, value] = parse(key);
    if (group === "kind" && !shownKinds.some(([k]) => k === value))
      shownKinds.push([value, kinds.get(value) ?? 0]);
  }
  for (const [k, n] of shownKinds) push("kind", k, n);

  const activeBrands = [...active].map(parse).flatMap(([g, value]) => (g === "brand" ? value : []));
  if (brands || activeBrands.length) out.push(...brandOptions(baseOf("brand"), activeBrands));

  const attrBase = baseOf("attr");
  for (const a of ATTR_ORDER) {
    const n = attrBase.reduce((sum, p) => sum + (has(p, "attr", a) ? 1 : 0), 0);
    if (offer("attr", a, n, attrBase.length, 1)) push("attr", a, n);
  }

  const cuisineBase = baseOf("cuisine");
  const byCuisine = new Map<string, number>();
  for (const p of cuisineBase)
    for (const c of new Set(cuisines(p.tags))) byCuisine.set(c, (byCuisine.get(c) ?? 0) + 1);
  const shown = [...byCuisine]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .filter(([c, n]) => offer("cuisine", c, n, cuisineBase.length, 2))
    .slice(0, MAX_CUISINES);
  // an active cuisine stays even when it isn't among the most common any more
  for (const key of active) {
    const [group, value] = parse(key);
    if (group === "cuisine" && !shown.some(([c]) => c === value))
      shown.push([value, byCuisine.get(value) ?? 0]);
  }
  for (const [c, n] of shown) push("cuisine", c, n);
  return out;
}

/**
 * The tags a row's media request names: wikidata, wikipedia, image, commons. A branch's
 * wikidata without an article is often the brand's item (as in `notability`): left out, else
 * the chain's photo and "fast food restaurant chain" would describe another place.
 */
export function mediaQuery(tags: Tags): Record<string, string> {
  const q: Record<string, string> = {};
  if (!tags) return q;
  if (tags.wikidata && (tags.wikipedia || !tags.brand)) q.wikidata = tags.wikidata;
  if (tags.wikipedia) q.wikipedia = tags.wikipedia;
  if (tags.image) q.image = tags.image;
  if (tags.wikimedia_commons) q.commons = tags.wikimedia_commons;
  return q;
}

/** Tags that name a picture or an article the places service can make a thumbnail of. */
export function hasMediaTags(tags: Tags): boolean {
  return Object.keys(mediaQuery(tags)).length > 0;
}

const FREE_LICENSE = /^(cc0|pd\b|public domain)/i;
/**
 * Licences whose credit a row gives in full (author, licence, a link): Creative Commons and the
 * public domain. Not GFDL-only files (they ask for the licence text), nor rarer ones.
 */
const ROW_LICENSE = /^(cc[\s-]|cc0|pd\b|public domain)/i;

/**
 * A photo a list may show: one whose credit can be given (a Creative Commons licence, and an
 * author unless it is in the public domain or under CC0), else "© Wikimedia Commons" would name
 * the host instead.
 */
export function creditable(photo: { author?: string; license?: string }): boolean {
  const license = photo.license?.trim();
  if (!license || !ROW_LICENSE.test(license)) return false;
  return FREE_LICENSE.test(license) || !!photo.author?.trim();
}

/** "© author · licence · source"; no "©" for a picture in the public domain or under CC0. */
export function photoCredit(photo: { author?: string; license?: string; source?: string }): string {
  const parts = [photo.author, photo.license, photo.source].filter(Boolean).join(" · ");
  return FREE_LICENSE.test(photo.license ?? "") ? parts : `© ${parts}`;
}

/**
 * The list's lookup, wider and wider (`stepsKm`) until `enough` of its places count, or the
 * widest step's answer. `counted` is what the list will show of an answer: with "open now" on,
 * only the open places, so a first step full of closed supermarkets on a Sunday doesn't end
 * the search before the open one at the station.
 */
export async function widenUntil<T>(
  stepsKm: readonly number[],
  lookup: (km: number, further: number[]) => Promise<{ answer: T; km?: number }>,
  counted: (answer: T) => number | Promise<number>,
  enough: number,
): Promise<{ answer: T; km: number }> {
  let last: { answer: T; km: number } | undefined;
  let canWiden = true;
  for (const [i, km] of stepsKm.entries()) {
    // The server may already have tried several steps. If deduplication or filters
    // leave too few rows, resume just beyond the radius it answered.
    if (last && km <= last.km) continue;
    const result = await lookup(km, canWiden ? stepsKm.slice(i + 1) : []);
    // No radius reported: keep the rest of this search on the legacy API.
    canWiden = result.km !== undefined;
    last = { answer: result.answer, km: result.km ?? km };
    if ((await counted(last.answer)) >= enough) break;
  }
  if (!last) throw new Error("widenUntil: no radius");
  return last;
}

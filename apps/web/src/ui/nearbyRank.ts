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

export type FilterGroup = "kind" | "attr" | "cuisine";
export type Attr =
  | "vegetarian"
  | "vegan"
  | "glutenFree"
  | "outdoor"
  | "wheelchair"
  | "takeaway"
  | "free";

/** "kind:museum", "attr:vegan", "cuisine:pizza" */
export type FilterKey = `${FilterGroup}:${string}`;

export interface FilterOption {
  key: FilterKey;
  group: FilterGroup;
  value: string;
  count: number;
}

const yes = (v: string | undefined) => v === "yes" || v === "only" || v === "designated";

const ATTRS: Record<Attr, (tags: Record<string, string>) => boolean> = {
  vegetarian: (t) => yes(t["diet:vegetarian"]) || yes(t["diet:vegan"]),
  vegan: (t) => yes(t["diet:vegan"]),
  glutenFree: (t) => yes(t["diet:gluten_free"]),
  // "sidewalk", "garden", "terrace", "pedestrian_zone" … say where, all mean yes
  outdoor: (t) => !!t.outdoor_seating && t.outdoor_seating !== "no",
  wheelchair: (t) => t.wheelchair === "yes" || t.wheelchair === "designated",
  takeaway: (t) => yes(t.takeaway),
  free: (t) => t.fee === "no",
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

function has(p: Filterable, group: FilterGroup, value: string): boolean {
  if (group === "kind") return kindsOf(p).includes(value);
  if (group === "cuisine") return cuisines(p.tags).includes(value);
  const test = ATTRS[value as Attr];
  return !!test && !!p.tags && test(p.tags);
}

function parse(key: FilterKey): [FilterGroup, string] {
  const i = key.indexOf(":");
  return [key.slice(0, i) as FilterGroup, key.slice(i + 1)];
}

/**
 * The place passes the active filters: any of a group's (pizza or burger), and every group
 * (vegan and outdoor seating). Places without the tag don't pass: the filter promises it.
 */
export function matchesFilters(active: ReadonlySet<FilterKey>): (p: Filterable) => boolean {
  if (!active.size) return () => true;
  const byGroup = new Map<FilterGroup, string[]>();
  for (const key of active) {
    const [group, value] = parse(key);
    const values = byGroup.get(group);
    if (values) values.push(value);
    else byGroup.set(group, [value]);
  }
  return (p) => {
    for (const [group, values] of byGroup) {
      if (group === "attr") {
        if (!values.every((v) => has(p, group, v))) return false;
      } else if (!values.some((v) => has(p, group, v))) return false;
    }
    return true;
  };
}

const MAX_CUISINES = 6;
const MAX_KINDS = 5;

/**
 * Chips for the list: kinds (when there are several: museums, parks), attributes, then the
 * most common cuisines. A chip is offered when some places have it but not all (then it would
 * filter nothing), and always while it is on. `labelled` drops values with no name in the
 * user's language (a raw "theme_park" in a German list looks broken).
 */
export function filterOptions(
  places: readonly Filterable[],
  active: ReadonlySet<FilterKey>,
  labelled: (group: FilterGroup, value: string) => boolean = () => true,
): FilterOption[] {
  // each chip counted among the places it would choose from: those of the other chips that are
  // on (and of the other attributes: they add up), so no chip leads to an empty list
  const baseOf = (group: FilterGroup) => {
    const others =
      group === "attr" ? active : new Set([...active].filter((k) => parse(k)[0] !== group));
    return places.filter(matchesFilters(others));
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

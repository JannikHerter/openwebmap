/**
 * Hit rules of the geocoder evaluation (pure; the same for every engine). Tested in
 * rules.test.ts.
 *
 * - Search for a known place: the result is the same OSM object; or has the same osm_key and
 *   the same normalized name (`name` or its name:de/nl/en/fr: the engine answers in the language
 *   asked for) within 1 km — objects split into several ways, e.g. streets and rivers; for
 *   highway/waterway/railway also within 3 km when in the same city (long streets), or when the
 *   expected centroid is inside the result's extent grown by 200 m (an engine that merges the
 *   ways of a street into one result); place and boundary count as one key (a town's node and
 *   its municipality, within 5 km); or has the same name, of whatever kind, within 100 m (one
 *   place mapped twice: a museum node in a castle building); or, for
 *   addresses, the same normalized street and house number within 300 m; or one of the
 *   objects listed as also right (`also`: the same station as a node and a building). A
 *   hand-picked place (`exact`) is only its own object or one listed in `also`.
 * - Postcode: a postcode result (osm_value/type "postcode") of that postcode (upper case, no
 *   spaces) within 5 km. Typed with a place ("35750 Saint-Gonlay"), also the settlement of exactly
 *   that name with that postcode, within 5 km: it is the place typed, and a postcode's own entry
 *   may name another of its villages.
 * - category_near: @1 = the first result is the true nearest matching document (same OSM
 *   object, within 15 m of it, or a near-tie of it); @5 = the share of the true 5 nearest found
 *   in the first 10 results.
 * - reverse: @1 = the result is the true nearest document (same OSM object, same street and
 *   house number, or no more than 3 m farther away than it: a tie). An expected empty answer is
 *   right when the answer is empty.
 * - common_near (a name with hundreds of instances, near one of them): a result is right when
 *   it has that name and is one of the instances nearest to the map (at most 500 m or 25 %
 *   farther than the nearest), by the known-place rules (another way of the same street …) or
 *   by its own distance to the map point.
 */
import {
  distanceM,
  type ExpectedPlace,
  type ItemExpect,
  type NearbyExpect,
  type NearestNamedExpect,
  type Neighbour,
  normalizeName,
  type PhotonFeature,
  type PostcodeExpect,
  type Query,
  type ReverseExpect,
} from "./common.ts";

export const NAME_RADIUS_M = 1000;
/** Same name, any kind of object, this close: the same place mapped as two objects. */
export const SAME_SPOT_M = 100;
/** Ways of the same street (waterway, railway) in the same town count up to this far apart. */
export const LINEAR_RADIUS_M = 3000;
const LINEAR_KEYS = new Set(["highway", "waterway", "railway"]);
/** place=* and boundary=administrative of a town count as the same within this distance. */
export const SETTLEMENT_RADIUS_M = 5000;
/** A merged result's extent is grown by this much. */
export const EXTENT_MARGIN_M = 200;
export const ADDRESS_RADIUS_M = 300;
export const POSTCODE_RADIUS_M = 5000;
export const NEARBY_SAME_M = 15;
/** common_near: instances this much (or this share) farther than the nearest also count. */
export const NEAREST_TOLERANCE_M = 500;
export const NEAREST_TOLERANCE_SHARE = 0.25;
export const REVERSE_TIE_M = 3;

export interface Score {
  /** 1 if right at rank 1 (category_near/reverse: see above), else 0. */
  at1: number;
  /** Recall at 5 (0..1; a fraction for category_near). */
  at5: number;
  /** 0-based rank of the first right result, -1 if none (search categories). */
  rank: number;
  /** The engine answered with no results. */
  empty: boolean;
}

const coords = (f: PhotonFeature) => f.geometry?.coordinates ?? [Number.NaN, Number.NaN];
const distTo = (f: PhotonFeature, lon: number, lat: number) => {
  const [x, y] = coords(f);
  return distanceM(x, y, lon, lat);
};

/** House numbers compare case-insensitively without spaces ("12 A" = "12a"). */
export const normalizeHousenumber = (s: string) => s.toLowerCase().replace(/\s+/g, "");

/** Postcodes compare upper case without spaces ("1012 ab" = "1012AB"). */
export const normalizePostcode = (s: string) => s.toUpperCase().replace(/\s+/g, "");

/** Same street name; Brussels' bilingual names ("Rue Neuve - Nieuwstraat") match either side. */
export function sameStreet(a: string, b: string): boolean {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (na === nb) return true;
  const sides = (s: string) => s.split(" - ").map((x) => x.trim());
  const sa = sides(na);
  const sb = sides(nb);
  return sa.some((x) => sb.includes(x));
}

/** The same OSM object (both sides need an id). */
export function sameOsm(f: PhotonFeature, p: { osm_type?: string; osm_id?: number }): boolean {
  const q = f.properties;
  return (
    p.osm_type !== undefined &&
    p.osm_id !== undefined &&
    q.osm_type === p.osm_type &&
    Number(q.osm_id) === p.osm_id
  );
}

/** Same street and house number (both sides need them). */
export function sameAddress(f: PhotonFeature, p: { street?: string; housenumber?: string }) {
  const q = f.properties;
  return (
    !!p.street &&
    !!p.housenumber &&
    !!q.street &&
    !!q.housenumber &&
    sameStreet(q.street, p.street) &&
    normalizeHousenumber(q.housenumber) === normalizeHousenumber(p.housenumber)
  );
}

/** Settlements: the place node/relation and the municipality boundary are the same thing. */
const keyGroup = (key: string | undefined) => (key === "boundary" ? "place" : (key ?? ""));

/** Whether (lon, lat) lies in a Photon extent ([minLon, maxLat, maxLon, minLat]) grown by `m`. */
export function inExtent(extent: number[] | undefined, lon: number, lat: number, m: number) {
  if (extent?.length !== 4) return false;
  const [minLon, maxLat, maxLon, minLat] = extent as [number, number, number, number];
  const dLat = m / 111_195;
  const dLon = m / (111_195 * Math.cos((lat * Math.PI) / 180));
  return (
    lon >= Math.min(minLon, maxLon) - dLon &&
    lon <= Math.max(minLon, maxLon) + dLon &&
    lat >= Math.min(minLat, maxLat) - dLat &&
    lat <= Math.max(minLat, maxLat) + dLat
  );
}

/** Whether a search result is the expected place. */
export function isExpectedPlace(f: PhotonFeature, p: ExpectedPlace, address = false): boolean {
  if (sameOsm(f, p)) return true;
  const q = f.properties;
  const dist = distTo(f, p.lon, p.lat);
  // the result's name is in the language asked for: any of the place's names
  const same =
    !!p.name &&
    !!q.name &&
    [p.name, ...(p.names ?? [])].some((n) => normalizeName(n) === normalizeName(q.name ?? ""));
  // the same place mapped twice (museum node in a castle building, station and its building)
  if (same && dist <= SAME_SPOT_M) return true;
  if (same && keyGroup(q.osm_key) === keyGroup(p.osm_key)) {
    const settlement = keyGroup(p.osm_key) === "place";
    if (dist <= (settlement ? SETTLEMENT_RADIUS_M : NAME_RADIUS_M)) return true;
    // one result for several ways (a merged street): the expected way lies in its extent
    if (inExtent(q.extent, p.lon, p.lat, EXTENT_MARGIN_M)) return true;
    // another way of a long street (river, railway) in the same town
    if (
      LINEAR_KEYS.has(p.osm_key ?? "") &&
      p.city &&
      q.city &&
      normalizeName(p.city) === normalizeName(q.city) &&
      dist <= LINEAR_RADIUS_M
    )
      return true;
  }
  return address && sameAddress(f, p) && dist <= ADDRESS_RADIUS_M;
}

const fromRank = (rank: number, empty: boolean): Score => ({
  at1: rank === 0 ? 1 : 0,
  at5: rank >= 0 && rank < 5 ? 1 : 0,
  rank,
  empty,
});

export function scoreItem(features: PhotonFeature[], e: ItemExpect): Score {
  const rank = features.findIndex(
    (f) =>
      (e.exact ? sameOsm(f, e.place) : isExpectedPlace(f, e.place, e.address)) ||
      (e.also ?? []).some((o) => sameOsm(f, o)),
  );
  return fromRank(rank, features.length === 0);
}

export function isPostcode(f: PhotonFeature, e: PostcodeExpect): boolean {
  const q = f.properties;
  if (q.osm_value !== "postcode" && q.type !== "postcode") return false;
  const want = normalizePostcode(e.postcode);
  const got = [q.name, q.postcode].filter((x): x is string => !!x).map(normalizePostcode);
  return got.includes(want) && distTo(f, e.lon, e.lat) <= POSTCODE_RADIUS_M;
}

/** What people call the place they live in (not a square, a farm or an island with its own postcode). */
const SETTLEMENTS = new Set(
  "city town village hamlet municipality borough suburb quarter neighbourhood administrative".split(
    " ",
  ),
);

/** The settlement typed with its postcode: nothing else is in the query. */
export function isPlaceOfPostcode(f: PhotonFeature, e: PostcodeExpect, typed: string): boolean {
  const q = f.properties;
  if (keyGroup(q.osm_key) !== "place" || !SETTLEMENTS.has(q.osm_value ?? "")) return false;
  if (!q.name || !q.postcode) return false;
  const want = normalizePostcode(e.postcode);
  return (
    normalizePostcode(q.postcode) === want &&
    [`${e.postcode} ${q.name}`, `${want} ${q.name}`, `${q.name} ${e.postcode}`].some(
      (whole) => normalizeName(whole) === normalizeName(typed),
    ) &&
    distTo(f, e.lon, e.lat) <= POSTCODE_RADIUS_M
  );
}

export function scorePostcode(features: PhotonFeature[], e: PostcodeExpect, typed = ""): Score {
  const rank = features.findIndex((f) => isPostcode(f, e) || isPlaceOfPostcode(f, e, typed));
  return fromRank(rank, features.length === 0);
}

/** A result is a ground-truth neighbour: same OSM object or within 15 m of it. */
export function isNeighbour(f: PhotonFeature, n: Neighbour): boolean {
  return sameOsm(f, n) || distTo(f, n.lon, n.lat) <= NEARBY_SAME_M;
}

export function scoreNearby(
  features: PhotonFeature[],
  e: NearbyExpect,
  point: { lon: number; lat: number },
  /** The query's osm_tag filters ("amenity:cafe"). */
  tags: string[] = [],
): Score {
  const empty = features.length === 0;
  const truth = e.nearest;
  const first = truth[0];
  if (!first) return { at1: empty ? 1 : 0, at5: empty ? 1 : 0, rank: empty ? 0 : -1, empty };
  const top = features[0];
  // the nearest, or one of the documents tied with it (within 3 m of its distance)
  const at1 =
    !!top &&
    (isNeighbour(top, first) ||
      truth.some((n) => n.dist <= first.dist + REVERSE_TIE_M && isNeighbour(top, n)) ||
      // another matching place exactly as far away
      (tags.includes(`${top.properties.osm_key}:${top.properties.osm_value}`) &&
        Math.abs(distTo(top, point.lon, point.lat) - first.dist) <= 1));
  const want = truth.slice(0, 5);
  const shown = features.slice(0, 10);
  const found = want.filter((n) => shown.some((f) => isNeighbour(f, n))).length;
  const rank = features.findIndex((f) => isNeighbour(f, first));
  return { at1: at1 ? 1 : 0, at5: found / want.length, rank, empty };
}

export function scoreReverse(
  features: PhotonFeature[],
  e: ReverseExpect,
  point: { lon: number; lat: number },
): Score {
  const empty = features.length === 0;
  const want = e.nearest;
  const top = features[0];
  if (!want) return { at1: empty ? 1 : 0, at5: empty ? 1 : 0, rank: empty ? 0 : -1, empty };
  const hit =
    !!top &&
    (sameOsm(top, want) ||
      sameAddress(top, want) ||
      distTo(top, point.lon, point.lat) <= want.dist + REVERSE_TIE_M);
  return { at1: hit ? 1 : 0, at5: hit ? 1 : 0, rank: hit ? 0 : -1, empty };
}

/** Whether a result is one of the nearest instances of a common name. */
export function isNearestNamed(
  f: PhotonFeature,
  e: NearestNamedExpect,
  point: { lon: number; lat: number },
): boolean {
  const first = e.nearest[0];
  if (!first || !f.properties.name) return false;
  if (normalizeName(f.properties.name) !== normalizeName(e.name)) return false;
  const limit = first.dist + Math.max(NEAREST_TOLERANCE_M, first.dist * NEAREST_TOLERANCE_SHARE);
  if (distTo(f, point.lon, point.lat) <= limit) return true;
  return e.nearest.some((n) => n.dist <= limit && isExpectedPlace(f, n));
}

export function scoreNearestNamed(
  features: PhotonFeature[],
  e: NearestNamedExpect,
  point: { lon: number; lat: number },
): Score {
  const rank = features.findIndex((f) => isNearestNamed(f, e, point));
  return fromRank(rank, features.length === 0);
}

/** Scores an engine's answer to a query. */
export function score(q: Query, features: PhotonFeature[]): Score {
  const point = { lon: Number(q.params.lon), lat: Number(q.params.lat) };
  switch (q.expect.kind) {
    case "item":
      return scoreItem(features, q.expect);
    case "postcode":
      return scorePostcode(features, q.expect, String(q.params.q ?? ""));
    case "nearby":
      return scoreNearby(features, q.expect, point, [q.params.osm_tag ?? []].flat());
    case "reverse":
      return scoreReverse(features, q.expect, point);
    case "nearest_named":
      return scoreNearestNamed(features, q.expect, point);
  }
}

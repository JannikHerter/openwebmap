import { distanceM, type LngLat } from "../lib/geo.ts";
import { matchRadius, sameName } from "../place/saved.ts";
import { type Place, placesNamed, searchPlaces } from "../search/photon.ts";
import { isTransitStop } from "../transit/stops.ts";
import { CELL_ERROR_M } from "./google.ts";
import type { ImportItem } from "./item.ts";

/*
 * Finds the places a file has no exact coordinates for, with our own search: by name near the
 * hint a Google link gives, or by address. A wrong place is worse than none, so what isn't surely
 * the one meant is left as it is, for the user to decide.
 */

/** Whether our search could find the item's place: it has none yet, and there is a hint or an address. */
export const canLocate = (item: ImportItem): boolean =>
  !item.found && (item.approximate || (!item.lngLat && !!item.extra.address));

/** A shop or café is this near the hint, a branch of a chain nearer: the next one is another. */
const NEAR_M = 1000;
const BRANCH_M = 300;
/** Things of one name this near each other are at one spot (a tower, its ticket office). */
const ONE_SPOT_M = 600;
const ONE_PLACE_M = 100;

const words = (text: string | undefined): string[] =>
  (text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The same name but for the order of its words and the town: "Volksgarten Köln" is the
 * Volksgarten in Köln.
 */
function called(name: string, p: Place): boolean {
  const wanted = words(name);
  const about = new Set([p.address, p.city, p.addr?.city].flatMap(words));
  return [p.name, p.localName, p.tags?.name].some((n) => {
    if (!n) return false;
    if (sameName(n, name)) return true;
    const own = words(n);
    return (
      own.length > 0 &&
      own.every((w) => wanted.includes(w)) &&
      wanted.every((w) => own.includes(w) || about.has(w))
    );
  });
}

const isPartOfTown = (p: Place): boolean =>
  /^(?:place=(?:borough|suburb|quarter|neighbourhood|city_block)|boundary=statistical)$/.test(
    p.category ?? "",
  );

/** Zero inside a place's own area: a town is where its name is, and everywhere around it. */
function awayFrom(at: LngLat, p: Place): number {
  const [w, s, e, n] = p.bbox ?? [0, 0, 0, 0];
  const inside = p.bbox && at[0] >= w && at[0] <= e && at[1] >= s && at[1] <= n;
  return inside ? 0 : distanceM(p.lngLat, at);
}

/**
 * The place of that name near a hint, of what the search found there (the most important first);
 * undefined if several could be meant. `errorM`: how far off the hint can be.
 */
export function placeNamed(
  name: string,
  hint: LngLat,
  found: Place[],
  errorM = CELL_ERROR_M,
): Place | undefined {
  // only what an encyclopedia knows can be far away: the next branch of a bakery is another one
  const within = (p: Place) =>
    Math.min(errorM, p.tags?.wikidata ? errorM : p.tags?.brand ? BRANCH_M : NEAR_M);
  const named = found.filter((p) => called(name, p) && awayFrom(hint, p) <= errorM);
  const near = named.filter((p) => awayFrom(hint, p) <= within(p));
  // the quarter or the sight it is called after, which the search may know by another name
  if (near.some(isPartOfTown)) return undefined;
  // not a stop or a street named after the place
  const isSight = (p: Place) => !isTransitStop(p) && !p.category?.startsWith("highway=");
  const sights = near.filter(isSight);
  const places = sights.length ? sights : near;
  const [best] = places;
  if (!best) return undefined;
  // A short title may mean a higher-ranked landmark with a longer name. Don't silently
  // substitute a namesake (e.g. the taxi stand outside a museum).
  const wanted = words(name);
  for (const p of found) {
    if (p === best) break;
    if (!p.tags?.wikidata || !isSight(p) || awayFrom(hint, p) > errorM) continue;
    const longer = [p.name, p.localName, p.tags.name].some((n) => {
      const own = words(n);
      return own.length > wanted.length && wanted.every((w) => own.includes(w));
    });
    if (wanted.length && longer) return undefined;
  }
  const elsewhere = (a: Place, b: Place) =>
    distanceM(a.lngLat, b.lngLat) > (a.category === b.category ? ONE_PLACE_M : ONE_SPOT_M);
  // the hint can be so far off that any branch in reach may be meant; a famous one stands out
  const rivals = (p: Place) =>
    (p.tags?.wikidata ? places : sights.length ? named.filter(isSight) : named).filter((other) =>
      elsewhere(other, p),
    );
  if (!rivals(best).length) return best;
  // several: the one at the hint, if the others are clearly further away
  const [nearest] = [...places].sort((a, b) => awayFrom(hint, a) - awayFrom(hint, b));
  if (!nearest || awayFrom(hint, nearest) > BRANCH_M) return undefined;
  const clear = Math.max(ONE_PLACE_M, 3 * awayFrom(hint, nearest));
  return rivals(nearest).every((p) => awayFrom(hint, p) > clear) ? nearest : undefined;
}

/**
 * The place of the index that an imported one with exact coordinates is: of its name, and as near
 * as a label on the map has to be. Asked when its card opens, not at the import: that sends
 * nothing about places whose position the file has.
 */
export async function indexed(place: Place, signal: AbortSignal): Promise<Place | undefined> {
  const found = await placesNamed(place.name, place.lngLat, signal);
  const here = found.filter((p) => distanceM(p.lngLat, place.lngLat) < matchRadius(p));
  return placeNamed(place.name, place.lngLat, here);
}

/**
 * The house an address names: the street, the number and the postcode are all in it, or the town
 * if the address has no postcode. Undefined if there are several (towns of one name).
 */
export function houseAt(address: string, found: Place[]): Place | undefined {
  const wanted = new Set(words(address));
  const has = (text: string | undefined) => {
    const all = words(text);
    return all.length > 0 && all.every((w) => wanted.has(w));
  };
  const houses = found.filter(({ addr }) => {
    if (!has(addr?.housenumber) || !has(addr?.street)) return false;
    if (has(addr?.postcode)) return true;
    // (not the year in "Avenue du 8 Mai 1945")
    const line = words(`${addr?.street} ${addr?.housenumber}`);
    const coded = [...wanted].some((w) => /^\d{4,}$/.test(w) && !line.includes(w));
    return has(addr?.city) && !(addr?.postcode && coded);
  });
  const [first] = houses;
  const one = houses.every((p) => first && distanceM(p.lngLat, first.lngLat) < ONE_PLACE_M);
  return one ? first : undefined;
}

async function locateOne(item: ImportItem, signal: AbortSignal): Promise<ImportItem> {
  const { approximate: _, ...exact } = item;
  const hint = item.lngLat;
  if (hint) {
    const place = placeNamed(item.name, hint, await placesNamed(item.name, hint, signal));
    if (place) return { ...exact, found: place };
  }
  const { address } = item.extra;
  if (!address) return item;
  const house = houseAt(address, await searchPlaces(address, { limit: 5, signal }));
  if (!house || (hint && distanceM(house.lngLat, hint) > CELL_ERROR_M)) return item;
  const place = placeNamed(
    item.name,
    house.lngLat,
    await placesNamed(item.name, house.lngLat, signal),
    ONE_PLACE_M,
  );
  // not in OpenStreetMap: it is still at its address
  return place ? { ...exact, found: place } : { ...exact, lngLat: house.lngLat };
}

/** At a time: hundreds of places must not hold up other people's searches. */
const AT_ONCE = 2;
/** So many failures in a row: the search can't be reached. */
const GIVE_UP = 3;

/**
 * Looks up the items that `canLocate`. `onFound` gets each as it is answered, by its index.
 * Rejects when the search can't be reached; what was found until then has been handed over.
 */
export async function locate(
  items: readonly ImportItem[],
  onFound: (index: number, item: ImportItem) => void,
  signal: AbortSignal,
): Promise<void> {
  const open = items.flatMap((item, i) => (canLocate(item) ? [{ item, i }] : []));
  // a place on three lists is asked for once
  const asked = new Map<string, Promise<ImportItem>>();
  let failures = 0;
  const worker = async () => {
    for (let next = open.shift(); next; next = open.shift()) {
      const { item, i } = next;
      signal.throwIfAborted();
      const key = JSON.stringify([item.name, item.lngLat, item.extra.address]);
      const answer = asked.get(key) ?? locateOne(item, signal);
      asked.set(key, answer);
      try {
        const { extra: _, ...where } = await answer;
        failures = 0;
        onFound(i, { ...where, extra: item.extra });
      } catch (error) {
        asked.delete(key);
        if (signal.aborted || ++failures >= GIVE_UP) {
          open.length = 0;
          throw error;
        }
        onFound(i, item);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
}

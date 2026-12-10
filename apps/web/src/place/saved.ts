import { distanceM } from "../lib/geo.ts";
import { useStored } from "../lib/storage.ts";
import type { Place } from "../search/photon.ts";
import { isTransitStop } from "../transit/stops.ts";

/** Home and work: one place each, reached from the home screen in one tap. */
export type PlaceLabel = "home" | "work";

/** A saved place with what the user added to it (stored on this device only). */
export interface SavedPlace extends Place {
  note?: string;
  /** Name of the user's list ("Holiday 2027"); unset = the general list. */
  list?: string;
  label?: PlaceLabel;
}

export const MAX_SAVED = 100;
export const MAX_NOTE = 1000;
export const MAX_LIST_NAME = 60;

export function useSaved() {
  return useStored<SavedPlace[]>("saved", []);
}

/**
 * Saves a place (first in the list) unless it is saved already. A full list drops its oldest
 * place, never home or work, and never more than that one: a list over the limit (imported
 * before imports kept to it) stays as long as it is.
 */
export function withSaved(saved: SavedPlace[], place: Place): SavedPlace[] {
  if (saved.some((p) => p.id === place.id)) return saved;
  const next: SavedPlace[] = [place, ...saved];
  if (next.length <= MAX_SAVED) return next;
  for (let i = next.length - 1; i > 0; i--)
    if (!next[i]?.label) {
      next.splice(i, 1);
      break;
    }
  return next;
}

/** Changes the note or list of a saved place; empty text removes it. */
export function withDetails(
  saved: SavedPlace[],
  id: string,
  details: { note?: string; list?: string },
): SavedPlace[] {
  return saved.map((p) => {
    if (p.id !== id) return p;
    const next: SavedPlace = { ...p };
    if (details.note !== undefined) {
      const note = details.note.trim().slice(0, MAX_NOTE);
      if (note) next.note = note;
      else delete next.note;
    }
    if (details.list !== undefined) {
      const list = details.list.replace(/\s+/g, " ").trim().slice(0, MAX_LIST_NAME);
      if (list) next.list = list;
      else delete next.list;
    }
    return next;
  });
}

/**
 * Makes the place home or work (saving it if needed), or takes the label away again when it
 * already has it. Only one place has each label.
 */
export function withLabel(saved: SavedPlace[], place: Place, label: PlaceLabel): SavedPlace[] {
  const current = saved.find((p) => p.id === place.id);
  if (current?.label === label) {
    return saved.map((p) => {
      if (p.id !== place.id) return p;
      const { label: _label, ...rest } = p;
      return rest;
    });
  }
  return withSaved(saved, place).map((p) => {
    if (p.id === place.id) return { ...p, label };
    if (p.label !== label) return p;
    const { label: _label, ...rest } = p;
    return rest;
  });
}

/** The user's list names, in the order they first appear. */
export function listNames(saved: SavedPlace[]): string[] {
  return [...new Set(saved.flatMap((p) => (p.list ? [p.list] : [])))];
}

/** Saved places by list: the general list first, then the named ones. */
export function groupByList(saved: SavedPlace[]): Array<{ list?: string; places: SavedPlace[] }> {
  const general = saved.filter((p) => !p.list);
  const groups: Array<{ list?: string; places: SavedPlace[] }> = general.length
    ? [{ places: general }]
    : [];
  for (const list of listNames(saved))
    groups.push({ list, places: saved.filter((p) => p.list === list) });
  return groups;
}

const plainName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Two names of one place: the same letters, whatever the case, spaces and punctuation. */
export function sameName(a: string, b: string): boolean {
  const x = plainName(a);
  return x !== "" && x === plainName(b);
}

/**
 * Whether a place of the search index is the one a label of the map names: the same name, or
 * one name in the other ("Tram Rudolfplatz" and "Rudolfplatz"; not "Café Reichard" and
 * "Dom/Hbf"). Short names count only when they are the same.
 */
export function namesOnePlace(label: string, name: string): boolean {
  const a = plainName(label);
  const b = plainName(name);
  if (!a || !b) return false;
  if (a === b) return true;
  return Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a));
}

/**
 * The place of the search index that a label tapped on the map is, of what the index found
 * near it; undefined if none surely is. As near as a saved place must be (`matchRadius`: 30 m,
 * a branch 100 m away is another branch; a stop 10 m; a large place 150 m); the same name
 * first, then one name in the other; and of the same sort as the map says it is (a station is no café, and no street
 * or square of that name; a park is no café named after it). The Android app's core/model/Saved.kt does the same.
 */
export function resolveTapped(
  label: string,
  tapped: Place,
  near: Place[],
  withinM = matchRadius(tapped),
): Place | undefined {
  // the nearest first: of two branches of one name, the one at the tap
  const away = (p: Place) => distanceM(p.lngLat, tapped.lngLat);
  const close = near.filter((p) => away(p) < withinM).sort((a, b) => away(a) - away(b));
  // (a bus stop is no rail station of its name, also in the index's answer)
  const same = close.filter(
    (p) => sameName(p.name, label) && stopForStop(tapped, p) && busForBus(tapped, p),
  );
  // two of the name about as near as each other: no telling which (the card stays the tapped one)
  const [first, second] = same;
  if (first && second && away(second) - away(first) < AMBIGUOUS_M) return undefined;
  return (
    first ??
    close.find((p) => namesOnePlace(label, p.name) && sameSort(tapped, p) && busForBus(tapped, p))
  );
}

/** Two places of one name nearer to each other's distance than this can't be told apart. */
const AMBIGUOUS_M = 20;

/** The same name needs only this: a stop for a stop (the map and the index may name the sort of a castle that is a museum differently). */
function stopForStop(tapped: Place, p: Place): boolean {
  return !tapped.category || isTransitStop(tapped) === isTransitStop(p);
}

/** One name in the other needs this too: both of a known sort, the same one (a park is no café named after it). */
function sameSort(tapped: Place, p: Place): boolean {
  if (!tapped.category) return true;
  if (isTransitStop(tapped) || isTransitStop(p)) return isTransitStop(tapped) === isTransitStop(p);
  if (!p.category) return true;
  return p.category.split("=")[1] === tapped.category.split("=")[1];
}

/** How close to a tapped label a saved place must be to be it. */
export const SAVED_MATCH_M = 30;

/** … and a stop (a point: its label is where it is saved; the other direction's is across the street). */
export const STOP_MATCH_M = 10;

/**
 * A stop of one direction, a point (a bus or tram stop, a platform): the other direction's
 * stop of its name is across the street. Not a bus station or ferry terminal (often an area,
 * its label far from its saved point).
 */
const POINT_STOPS = new Set(["bus_stop", "tram_stop", "platform", "stop_position"]);
const isPointStop = (tapped: Place) => POINT_STOPS.has(tapped.category?.split("=")[1] ?? "");

/** … and a large one (see `isLarge`). */
export const LARGE_MATCH_M = 150;

/**
 * How close to a tapped label a place (saved, or of the search index's answer: the same for
 * both, a bookmark follows the card) must be to be it. The Android app's `matchRadius` does
 * the same.
 */
export function matchRadius(tapped: Place): number {
  if (isLarge(tapped)) return LARGE_MATCH_M;
  return isPointStop(tapped) ? STOP_MATCH_M : SAVED_MATCH_M;
}

/** Places whose label and saved point can lie far apart: areas, and stations. */
const LARGE_KINDS = new Set([
  "park",
  "garden",
  "zoo",
  "theme_park",
  "castle",
  "university",
  "college",
  "hospital",
  "stadium",
  "cemetery",
  "nature_reserve",
  "forest",
  "airport",
  "aerodrome",
  "sports_centre",
  "campus",
  "station",
  "train_station",
  // (often an area, with its label far from its saved point)
  "bus_station",
  "ferry_terminal",
]);

const isLarge = (tapped: Place) => LARGE_KINDS.has(tapped.category?.split("=")[1] ?? "");

/**
 * A station is no bus stop of its name, and a bus stop no station: saved, one would open (and
 * lose its star) for the other. Unknown sorts say nothing.
 */
function busForBus(tapped: Place, p: Place): boolean {
  // only what is surely one or the other: a stop tagged as a platform or a stop position (as
  // many bus stops are, beside highway=bus_stop) says nothing
  const bus = (c: string | undefined) => !!c?.includes("bus");
  // (railway=…, building=train_station or the map's kinds; public_transport=station is any
  // station, a bus station too)
  const rail = (c: string | undefined) =>
    !!c && !c.startsWith("public_transport=") && RAIL_STATIONS.has(c.split("=")[1] ?? "");
  return !(
    (bus(tapped.category) && rail(p.category)) ||
    (rail(tapped.category) && bus(p.category))
  );
}

/** Sorts that are surely a station of trains (or trams, the underground), never a bus stop. */
const RAIL_STATIONS = new Set([
  "station",
  "halt",
  "train_station",
  "subway_station",
  "light_rail_station",
  "tram_stop",
]);

/** A rough sort, the same for the map's kinds and the index's tags: a bus stop, or not. */
const sortOf = (category: string | undefined) =>
  !category ? "" : category.includes("bus") ? "bus" : (category.split("=")[1] ?? "");

/**
 * The saved place a tapped label is, if one surely is: of the name and sort the label is (as
 * for the search index), where the map shows it, and the only one that could be meant. Where:
 * within 30 m (a saved branch of a chain 100 m away is another branch); a stop within 10 m (the
 * one of the other direction, across the street, has the same name); for a large place (a
 * park, a station, a zoo), whose saved point can lie far from its label, within 150 m. The
 * Android app's `savedTapped` does the same.
 */
export function savedTapped(label: string, tapped: Place, saved: Place[]): Place | undefined {
  const withinM = matchRadius(tapped);
  const candidates = saved.filter(
    (p) =>
      distanceM(p.lngLat, tapped.lngLat) < withinM &&
      busForBus(tapped, p) &&
      ((sameName(p.name, label) && stopForStop(tapped, p)) ||
        (namesOnePlace(label, p.name) && sameSort(tapped, p))),
  );
  if (candidates.length === 1) return candidates[0];
  // two of them (two "Kiosk"s side by side): the one of the tapped sort, or the tapped one itself
  const ofSort = candidates.filter((p) => sortOf(p.category) === sortOf(tapped.category));
  if (ofSort.length === 1) return ofSort[0];
  return candidates.find((p) => p.id === tapped.id);
}

/**
 * A place saved under a provisional id (a label tapped on the map, before the search index
 * said what it is) becomes the place it turned out to be. Saved under that place already: the
 * one entry stays, with its label, note and list (or the provisional one's, where it has none).
 */
export function withResolved(
  saved: SavedPlace[],
  provisionalId: string,
  place: Place,
): SavedPlace[] {
  const provisional = saved.find((p) => p.id === provisionalId);
  if (!provisional || provisionalId === place.id) return saved;
  const { id: _id, name: _name, lngLat: _lngLat, ...added } = provisional;
  const existing = saved.find((p) => p.id === place.id);
  if (!existing)
    return saved.map((p) => (p.id === provisionalId ? { ...place, ...pick(added) } : p));
  const merged: SavedPlace = { ...pick(added), ...existing };
  return saved.filter((p) => p.id !== provisionalId).map((p) => (p === existing ? merged : p));
}

/** What the user added to a saved place (its label, note and list), nothing of the place. */
function pick(p: Partial<SavedPlace>): Partial<SavedPlace> {
  return {
    ...(p.label ? { label: p.label } : {}),
    ...(p.note ? { note: p.note } : {}),
    ...(p.list ? { list: p.list } : {}),
  };
}

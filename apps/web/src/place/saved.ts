import { distanceM } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import { isTransitStop } from "../transit/stops.ts";
import { cleanName, listsOf, withLists } from "./lists.ts";

/** Home and work: one place each, reached from the home screen in one tap. */
export type PlaceLabel = "home" | "work";

/** A saved place with what the user added to it (stored on this device only). */
export interface SavedPlace extends Place {
  note?: string;
  /** Name of the user's list ("Holiday 2027"); unset = on no list. All of them: `listsOf`. */
  list?: string;
  /** The further lists of a place that is on several (lists.ts). */
  moreLists?: string[];
  label?: PlaceLabel;
  /** The user's own word for the place ("Mum", "🏋️ Gym") instead of `label`: one or the other. */
  ownLabel?: string;
}

/**
 * So many fit into every browser's localStorage (5 MiB, in Safari two bytes a character as soon
 * as one isn't Latin): about 600 characters each with all their tags.
 */
export const MAX_SAVED = 3000;
export const MAX_NOTE = 1000;
export const MAX_OWN_LABEL = 40;

/**
 * The place without what the user added to it: an open card or a recent search can still hold
 * that of a place that was removed since.
 */
export function placeOnly(p: SavedPlace): Place {
  // A dated report belongs to this lookup only.
  const {
    facility: _facility,
    note: _n,
    list: _l,
    moreLists: _m,
    label: _h,
    ownLabel: _o,
    ...place
  } = p;
  return place;
}

/**
 * Search calls a way "W123", links and backups "w123". Keep the stored id for edits,
 * preferring the exact entry if an older version already saved both. Pins keep their own ids.
 */
export function findSaved(saved: SavedPlace[], place: Place): SavedPlace | undefined {
  const exact = saved.find((p) => p.id === place.id);
  if (exact || !place.osm) return exact;
  const { type, id } = place.osm;
  return saved.find((p) => p.osm?.type === type && p.osm.id === id);
}

/**
 * Saves a place (first in the list) unless it is saved already. Undefined when the list is
 * full: no place is ever dropped to make room for another.
 */
export function withSaved(saved: SavedPlace[], place: Place): SavedPlace[] | undefined {
  if (findSaved(saved, place)) return saved;
  return saved.length < MAX_SAVED ? [placeOnly(place), ...saved] : undefined;
}

/** Changes the note of a saved place; empty text removes it. */
export function withNote(saved: SavedPlace[], id: string, text: string): SavedPlace[] {
  const note = text.trim().slice(0, MAX_NOTE);
  if ((saved.find((p) => p.id === id)?.note ?? "") === note) return saved;
  return saved.map((p) => {
    if (p.id !== id) return p;
    const { note: _note, ...rest } = p;
    return note ? { ...rest, note } : rest;
  });
}

/**
 * The user's own label for a place (saving it if needed), instead of home or work; empty text
 * removes it. Undefined when there is no room to save it.
 */
export function withOwnLabel(
  saved: SavedPlace[],
  place: Place,
  text: string,
): SavedPlace[] | undefined {
  const ownLabel = cleanName(text, MAX_OWN_LABEL);
  const next = ownLabel ? withSaved(saved, place) : saved;
  if (!next) return undefined;
  const entry = findSaved(next, place);
  return next.map((p) => {
    if (p !== entry) return p;
    const { ownLabel: _own, ...rest } = p;
    if (!ownLabel) return rest;
    const { label: _label, ...unlabelled } = rest;
    return { ...unlabelled, ownLabel };
  });
}

/**
 * Makes the place home or work (saving it if needed), or takes the label away again when it
 * already has it. Only one place has each label. Undefined when there is no room to save it.
 */
export function withLabel(
  saved: SavedPlace[],
  place: Place,
  label: PlaceLabel,
): SavedPlace[] | undefined {
  const next = withSaved(saved, place);
  if (!next) return undefined;
  const current = findSaved(next, place);
  if (current?.label === label) {
    return next.map((p) => {
      if (p !== current) return p;
      const { label: _label, ...rest } = p;
      return rest;
    });
  }
  return next.map((p) => {
    if (p === current) {
      const { ownLabel: _own, ...rest } = p;
      return { ...rest, label };
    }
    if (p.label !== label) return p;
    const { label: _label, ...rest } = p;
    return rest;
  });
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
 * one entry stays, with its label and note (or the provisional one's, where it has none) and the
 * lists of both.
 */
export function withResolved(
  saved: SavedPlace[],
  provisionalId: string,
  place: Place,
): SavedPlace[] {
  const provisional = saved.find((p) => p.id === provisionalId);
  if (!provisional) return saved;
  const existing = findSaved(saved, place);
  if (existing === provisional) return saved;
  const added = addedTo(provisional);
  if (!existing) return saved.map((p) => (p === provisional ? { ...place, ...added } : p));
  const { label: _label, ownLabel: _own, ...unlabelled } = added;
  const merged = withLists(
    { ...(existing.label || existing.ownLabel ? unlabelled : added), ...existing },
    [...listsOf(existing), ...listsOf(provisional)],
  );
  return saved.filter((p) => p !== provisional).map((p) => (p === existing ? merged : p));
}

/** What the user added to a saved place (its label, note and lists), nothing of the place. */
function addedTo(p: SavedPlace): Partial<SavedPlace> {
  return {
    ...(p.label ? { label: p.label } : {}),
    ...(p.ownLabel ? { ownLabel: p.ownLabel } : {}),
    ...(p.note ? { note: p.note } : {}),
    ...(p.list ? { list: p.list } : {}),
    ...(p.moreLists ? { moreLists: p.moreLists } : {}),
  };
}

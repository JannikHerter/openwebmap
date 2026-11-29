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
 * place, never home or work.
 */
export function withSaved(saved: SavedPlace[], place: Place): SavedPlace[] {
  if (saved.some((p) => p.id === place.id)) return saved;
  const next: SavedPlace[] = [place, ...saved];
  for (let i = next.length - 1; next.length > MAX_SAVED && i > 0; i--)
    if (!next[i]?.label) next.splice(i, 1);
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
 * near it; undefined if none surely is. Within 150 m; the same name first, then one name in
 * the other; and of the same sort as the map says it is (a station is no café, and no street
 * or square of that name; a park is no café named after it). The Android app's core/model/Saved.kt does the same.
 */
export function resolveTapped(
  label: string,
  tapped: Place,
  near: Place[],
  withinM = 150,
): Place | undefined {
  const close = near.filter((p) => distanceM(p.lngLat, tapped.lngLat) < withinM);
  const sameSort = (p: Place): boolean => {
    if (!tapped.category) return true;
    if (isTransitStop(tapped) || isTransitStop(p))
      return isTransitStop(tapped) === isTransitStop(p);
    // both of a known sort: the same one (a park is no café named after it)
    if (!p.category) return true;
    return p.category.split("=")[1] === tapped.category.split("=")[1];
  };
  // the same name: only a stop for a stop (the map and the index may name the sort of a castle
  // that is a museum differently); one name in the other: of the same sort too
  const stopForStop = (p: Place) => !tapped.category || isTransitStop(tapped) === isTransitStop(p);
  return (
    close.find((p) => sameName(p.name, label) && stopForStop(p)) ??
    close.find((p) => namesOnePlace(label, p.name) && sameSort(p))
  );
}

/** How close to a tapped label a saved place must be to be it. */
export const SAVED_MATCH_M = 30;

/**
 * The saved place a tapped label is, if one surely is: of the same name or sort as for the
 * search index, but where the map shows it (a saved branch of a chain 100 m away is another
 * branch), and the only one that could be meant. The Android app's `savedTapped` does the same.
 */
export function savedTapped(label: string, tapped: Place, saved: Place[]): Place | undefined {
  const candidates = saved.filter(
    (p) => distanceM(p.lngLat, tapped.lngLat) < SAVED_MATCH_M && namesOnePlace(label, p.name),
  );
  if (candidates.length > 1) return candidates.find((p) => p.id === tapped.id);
  return resolveTapped(label, tapped, candidates, SAVED_MATCH_M);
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

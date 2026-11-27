import { useStored } from "../lib/storage.ts";
import type { Place } from "../search/photon.ts";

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

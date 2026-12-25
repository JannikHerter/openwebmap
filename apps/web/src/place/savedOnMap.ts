import type { Map as MapLibreMap } from "maplibre-gl";
import { readStored, useStored, writeStored } from "../lib/storage.ts";
import { listNames, listsOf, splitEmoji } from "./lists.ts";
import type { SavedPlace } from "./saved.ts";
import { readSaved } from "./savedStore.ts";

/*
 * The saved places on the map: which are shown, with what icon, and which one is under a click.
 * SavedLayer.tsx draws them. The Android app's core/model/SavedOnMap.kt does the same.
 */

/** The layer that draws them. A click on it is handled by MapInteractions, as one on a label. */
export const SAVED_LAYER = "owm-saved";
/** Their names, under the icons: no name takes the room of another place's icon. */
export const SAVED_NAMES_LAYER = "owm-saved-names";

/** From this zoom on (a town with its surroundings): farther out they would only cover the map. */
export const SAVED_MIN_ZOOM = 10;

const HIDDEN = "hidden-lists";
const NONE: string[] = [];

/**
 * The lists that are switched off on the map, by name ("": the places on no list), kept on this
 * device. Not a part of the places: another device, or whoever gets a list, sees it.
 */
export function useHiddenLists(): [string[], typeof setListHidden] {
  const [hidden] = useStored(HIDDEN, NONE);
  return [hidden, setListHidden];
}

export function setListHidden(list: string, hide: boolean) {
  const others = readStored(HIDDEN, NONE).filter((l) => l !== list);
  writeStored(HIDDEN, hide ? [...others, list] : others);
}

/**
 * A renamed list stays as it was, on or off. One that became part of another is as that one is
 * (and its own name is kept: "Undo" brings the list back).
 */
export function renameHidden(from: string, to: string, merged: boolean) {
  if (merged || from === to) return;
  setListHidden(to, readStored(HIDDEN, NONE).includes(from));
  setListHidden(from, false);
}

/** Forgets lists that are gone, so that a new one of an old name is shown. */
export function tidyHidden() {
  const hidden = readStored(HIDDEN, NONE);
  if (!hidden.length) return;
  const names = new Set(["", ...listNames(readSaved())]);
  const kept = hidden.filter((l) => names.has(l));
  if (kept.length < hidden.length) writeStored(HIDDEN, kept);
}

export interface ShownPlace {
  place: SavedPlace;
  /** The emoji on the map: of the user's label, else of the first of its lists that is shown. */
  icon: string;
  /** The user's own word for it, else its name. */
  name: string;
}

const LABEL_ICONS = { home: "🏠", work: "💼" };

/** The places to draw: those with a list that isn't switched off, the ones with a label first. */
export function placesShown(saved: SavedPlace[], hidden: string[]): ShownPlace[] {
  const off = new Set(hidden);
  const shown = saved.flatMap((place): ShownPlace[] => {
    const lists = listsOf(place);
    const visible = (lists.length ? lists : [""]).filter((l) => !off.has(l));
    if (!visible.length) return [];
    const own = splitEmoji(place.ownLabel ?? "");
    const icon =
      own.emoji ??
      (place.label ? LABEL_ICONS[place.label] : undefined) ??
      visible.map((l) => splitEmoji(l).emoji).find(Boolean) ??
      "⭐";
    return [{ place, icon, name: own.text || place.name }];
  });
  const labelled = (s: ShownPlace) => (s.place.label || s.place.ownLabel ? 0 : 1);
  return shown.sort((a, b) => labelled(a) - labelled(b));
}

/** The saved place drawn under a point (a few pixels around it count, as for labels). */
export function savedAt(map: MapLibreMap, at: { x: number; y: number }): SavedPlace | undefined {
  if (!map.getLayer(SAVED_LAYER) || !map.getLayer(SAVED_NAMES_LAYER)) return undefined;
  const r = 6;
  const box: [[number, number], [number, number]] = [
    [at.x - r, at.y - r],
    [at.x + r, at.y + r],
  ];
  const id = map.queryRenderedFeatures(box, { layers: [SAVED_LAYER, SAVED_NAMES_LAYER] })[0]
    ?.properties?.id;
  return id === undefined ? undefined : readSaved().find((p) => p.id === String(id));
}

import { useEffect, useSyncExternalStore } from "react";
import { REQUEST_TIMEOUT_MS } from "../lib/http.ts";
import { language } from "../lib/i18n.ts";
import type { KindId, ListedId } from "../state.tsx";
import { isKind } from "../ui/categories.ts";
import { type KindWords, normalize } from "./intent.ts";

/**
 * The kinds of place only the search knows ("Spielplatz", "apteka", "dentist"): the shared table
 * of ~270 kinds in the apps' languages (packages/shared/src/place-kinds.ts), next to the
 * categories of ui/categories.ts. It loads when the search is used, not with the app
 * (kindTable.ts). The Android app's core/model/PlaceKinds.kt is a port of both files.
 */
export interface PlaceKind {
  id: KindId;
  name: string;
  /** What to ask the search index for (`osm_tag`): "leisure:playground". */
  osmTags: string[];
  ranked: boolean;
}

export interface PlaceKinds {
  words: KindWords;
  kinds: ReadonlyMap<string, PlaceKind>;
}

/** Undefined until asked for; null when it could not be loaded (offline, a new release). */
let loaded: PlaceKinds | null | undefined;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

export function loadPlaceKinds(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  loading ??= Promise.race([
    import("./kindTable.ts"),
    // the results wait for it: no longer than for a request
    new Promise<never>((_, reject) => {
      timer = setTimeout(reject, REQUEST_TIMEOUT_MS);
    }),
  ])
    .finally(() => clearTimeout(timer))
    .then(({ PLACE_KINDS, placeKinds }) => {
      loaded = placeKinds(PLACE_KINDS, language);
    })
    .catch(() => {
      loaded = null;
      // the next search tries again
      loading = undefined;
    })
    .then(() => {
      for (const changed of listeners) changed();
    });
  return loading;
}

/** For a search made without the table: waits for it. False if it could not be loaded. */
export async function awaitPlaceKinds(): Promise<boolean> {
  if (loaded === undefined) await loadPlaceKinds();
  return !!loaded;
}

/** Shorter words are as likely the start of a name (the geocoder's list leaves them out too). */
const MIN_LETTERS = 4;

/**
 * Whether the whole search is the word for a kind of place ("museum", "hastane") and no town's
 * name: the words the geocoder ranks the nearest first for (engine's kinds.txt). Loads the table.
 */
export async function isKindWord(query: string): Promise<boolean> {
  const word = normalize(query);
  if ([...word].length < MIN_LETTERS || !(await awaitPlaceKinds())) return false;
  return !!loaded?.words.phrases.has(word) && !loaded.words.alsoNames.has(word);
}

const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
  };
};

/** The table once it is there: loaded when `wanted`. Null when it could not be loaded. */
export function usePlaceKinds(wanted: boolean): PlaceKinds | null | undefined {
  useEffect(() => {
    if (wanted) void loadPlaceKinds();
  }, [wanted]);
  return useSyncExternalStore(subscribe, () => loaded);
}

export const kindOf = (id: ListedId): PlaceKind | undefined =>
  isKind(id) ? loaded?.kinds.get(id) : undefined;

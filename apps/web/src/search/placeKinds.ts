import type { KindTable } from "@openwebmap/shared/place-kinds";
import { useEffect, useSyncExternalStore } from "react";
import { language } from "../lib/i18n.ts";
import type { KindId, ListedId } from "../state.tsx";
import { isKind } from "../ui/categories.ts";
import { type KindWords, normalize } from "./intent.ts";

/**
 * The kinds of place only the search knows ("Spielplatz", "apteka", "dentist"): the shared table
 * of ~270 kinds in the apps' languages (packages/shared/src/place-kinds.ts), next to the
 * categories of ui/categories.ts. It loads when the search is used, not with the app. The
 * Android app's core/model/PlaceKinds.kt is a port of this file.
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

/** Shorter words count in the app's own language only: "bed", "sko", "eis". */
const MIN_LETTERS = 4;

/** The table as the search needs it, with the words and names of the app's language first. */
export function placeKinds(table: KindTable, lang: string): PlaceKinds {
  const alsoNames = new Set(table.alsoNames.map(normalize));
  const phrases = new Map<string, ListedId>();
  let own = phrases;
  const languages = [lang, ...Object.keys(table.kinds[0]?.names ?? {}).filter((l) => l !== lang)];
  for (const l of languages) {
    for (const { id, category, names } of table.kinds)
      for (const word of names[l]?.split("|") ?? []) {
        const phrase = normalize(word);
        const foreign = l !== lang && (phrase.length < MIN_LETTERS || alsoNames.has(phrase));
        if (!foreign && !phrases.has(phrase)) phrases.set(phrase, (category ?? id) as ListedId);
      }
    if (l === lang) own = new Map(phrases);
  }
  const kinds = new Map(
    table.kinds
      .filter((k) => !k.category)
      .map(({ id, tags, ranked, names }): [string, PlaceKind] => [
        id,
        {
          id: id as KindId,
          name: (names[lang] ?? names.en ?? id).split("|")[0] as string,
          osmTags: tags ?? [id.replace("=", ":")],
          ranked: !!ranked,
        },
      ]),
  );
  const maxWords = Math.max(...[...phrases.keys()].map((p) => p.split(" ").length));
  const onePerTown = new Set(
    table.kinds.filter((k) => k.onePerTown).map((k) => (k.category ?? k.id) as ListedId),
  );
  return { words: { phrases, own, alsoNames, onePerTown, maxWords }, kinds };
}

/** Undefined until asked for; null when it could not be loaded (offline, a new release). */
let loaded: PlaceKinds | null | undefined;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

export function loadPlaceKinds(): Promise<void> {
  loading ??= import("@openwebmap/shared/place-kinds")
    .then(({ PLACE_KINDS }) => {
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

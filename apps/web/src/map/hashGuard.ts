import type { Map as MapLibreMap } from "maplibre-gl";

/**
 * The parts of MapLibre's URL hash handler (the map's `hash: "map"` option) used here. They are
 * internal (MapLibre 6.19), and kept in its minified build.
 */
export interface MapHash {
  /** The `moveend` listener. Hash.remove() calls it without an event to get the timer. */
  _updateHash: (event?: unknown) => ReturnType<typeof setTimeout> | null;
  /** Writes the map's view into the URL now. */
  _updateHashUnthrottled: () => void;
  /** The URL's `map=` value, split at "/". */
  _getCurrentHash: () => string[];
  /** Whether that value is a view the map can show. */
  _isValidHash: (hash: string[]) => boolean;
}

/** As MapLibre: Safari allows 100 URL changes in 30 seconds. */
const WRITE_MS = 300;

/** MapLibre's `throttle`: at once, then at most once every `ms`, the last call. */
function throttle(fn: () => void, ms: number): MapHash["_updateHash"] {
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const later = () => {
    timer = null;
    if (!pending) return;
    pending = false;
    fn();
    timer = setTimeout(later, ms);
  };
  return (event) => {
    if (event === undefined) {
      // Hash.remove() clears the returned timer. Forget it too so addTo() can resume.
      const current = timer;
      timer = null;
      pending = false;
      return current;
    }
    pending = true;
    if (!timer) later();
    return timer;
  };
}

/**
 * Keeps MapLibre from writing the map's view over a newer `#map=` in the URL.
 *
 * MapLibre writes the view into the URL when a move ends, and the last move of a quick series
 * 300 ms later. A link opened in the tab (pasted into the address bar) and back/forward change
 * the URL first; MapLibre reads it only on `hashchange`, an event of its own. A write in
 * between, from a move that had just ended or the delayed one, put the old view back, and the
 * map stayed where it was: on a busy machine, where that event comes late, the e2e test
 * "Hamburg, not Aachen" kept showing Hamburg.
 *
 * Now a write first looks whether the URL still holds the view written last. A different
 * view there is newer than the map's: it is left for its `hashchange`, which moves the map.
 */
export function guardHashWrites(map: MapLibreMap): void {
  const hash = (map as unknown as { _hash?: Partial<MapHash> })._hash;
  // no hash option, or a MapLibre whose handler changed: as it was (the smoke e2e test "a
  // #map= link opened right after a move" notices)
  if (
    !hash?._updateHash ||
    !hash._updateHashUnthrottled ||
    !hash._getCurrentHash ||
    !hash._isValidHash
  )
    return;
  const { _updateHashUnthrottled: write, _getCurrentHash: read, _isValidHash: valid } = hash;
  let written = read.call(hash).join("/");
  const guarded = () => {
    const inUrl = read.call(hash);
    if (inUrl.join("/") !== written && valid.call(hash, inUrl)) {
      written = inUrl.join("/");
      return;
    }
    write.call(hash);
    written = read.call(hash).join("/");
  };
  // The constructor's jumpTo and resize already queued a write. Cancel it as Hash.remove()
  // would, before replacing the listener. Otherwise it can run after remove() deletes _map.
  map.off("moveend", hash._updateHash);
  clearTimeout(hash._updateHash() ?? undefined);
  guarded(); // resize may have moved the initial view to fit the bounds
  hash._updateHash = throttle(guarded, WRITE_MS);
  map.on("moveend", hash._updateHash);
}

import { osmId, ownProps } from "../importer/item.ts";
import { listFinder, listNames, listsOf, withLists } from "../place/lists.ts";
import { MAX_SAVED, type SavedPlace } from "../place/saved.ts";
import type { Place } from "../search/photon.ts";

/**
 * Export of saved places, and adding imported ones to them. There are no accounts, so files are
 * how people back up their places or move them to another device or app (Organic Maps, OsmAnd, …
 * read GPX/KML). What reads the files of other apps is in ../importer.
 */

export function toGeoJSON(places: SavedPlace[]): string {
  return JSON.stringify(
    {
      type: "FeatureCollection",
      features: places.map((p) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: p.lngLat },
        properties: {
          name: p.name,
          ...(p.address ? { address: p.address } : {}),
          ...(p.note ? { note: p.note } : {}),
          ...ownProps(p),
        },
      })),
    },
    null,
    2,
  );
}

/**
 * Adds imported places to the saved ones. One that is saved already stays as it is, and is put on
 * the lists it is imported with too (`updated`): a list is imported whole, whatever was saved
 * before. Home and work stay where they are: an imported label only counts if no saved place has
 * it yet. Only as many as fit into the saved places (MAX_SAVED). `saved` itself when there is
 * nothing to do.
 */
export function mergePlaces(
  saved: SavedPlace[],
  imported: SavedPlace[],
): { saved: SavedPlace[]; added: number; updated: number; skipped: number } {
  // Search uses "N123" where GeoJSON uses "n123". Compare the OSM type and number
  // without changing the saved id or treating nearby pins as the same place.
  const key = (p: Place) => (p.osm ? osmId(p.osm) : p.id);
  const named = listFinder(listNames(saved));
  /** The lists each place comes with (a file may have it twice), as the user calls them. */
  const lists = new Map<string, string[]>();
  const fresh = new Map<string, SavedPlace>();
  const ids = new Set(saved.map(key));
  for (const p of imported) {
    const id = key(p);
    if (!ids.has(id)) fresh.set(id, withMissing(fresh.get(id) ?? p, p));
    const into = lists.get(id) ?? [];
    lists.set(id, into);
    for (const typed of listsOf(p)) into.push(named(typed) ?? typed);
  }
  const labels = new Set(saved.flatMap((p) => (p.label ? [p.label] : [])));
  const room = Math.max(0, MAX_SAVED - saved.length);
  const added = [...fresh].slice(0, room).map(([id, p]) => {
    const { label, ...rest } = withLists(p, lists.get(id) ?? []);
    if (!label || labels.has(label)) return rest;
    labels.add(label);
    return { ...rest, label };
  });
  let updated = 0;
  const kept = saved.map((p) => {
    const own = listsOf(p);
    const all = new Set([...own, ...(lists.get(key(p)) ?? [])]);
    if (all.size === own.length) return p;
    updated++;
    return withLists(p, [...all]);
  });
  return {
    saved: added.length || updated ? [...kept, ...added] : saved,
    added: added.length,
    updated,
    skipped: fresh.size - added.length,
  };
}

/** The place with the note and label of another copy of it, where it has none. */
function withMissing(p: SavedPlace, { note, label, ownLabel }: SavedPlace): SavedPlace {
  return {
    ...p,
    ...(!p.note && note ? { note } : {}),
    ...(p.label || p.ownLabel ? {} : label ? { label } : ownLabel ? { ownLabel } : {}),
  };
}

/** Lets the browser save a file (no server round trip). */
export function download(filename: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

import { osmId, ownProps } from "../importer/item.ts";
import { listNamed, listNames, listsOf, withLists } from "../place/lists.ts";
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

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The first list is the waypoint's group, as other apps read it; the rest only we know. */
export function toGPX(places: SavedPlace[]): string {
  const wpts = places
    .map((p) => {
      const tag = (name: string, text: string | undefined) =>
        text ? `<${name}>${xmlEscape(text)}</${name}>` : "";
      const { list: _, ...own } = ownProps(p);
      const more = Object.entries(own).flatMap(([key, value]) =>
        [value].flat().map((v) => tag(`owm:${key}`, v)),
      );
      const parts = [
        tag("name", p.name),
        tag("cmt", p.note),
        tag("desc", p.address),
        tag("type", p.list),
        more.length ? `<extensions>${more.join("")}</extensions>` : "",
      ];
      return `  <wpt lat="${p.lngLat[1].toFixed(7)}" lon="${p.lngLat[0].toFixed(7)}">\n    ${parts.filter(Boolean).join("\n    ")}\n  </wpt>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="OpenWebMap" xmlns="http://www.topografix.com/GPX/1/1" xmlns:owm="https://openwebmap.org/gpx/1">\n${wpts}\n</gpx>\n`;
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
  const names = listNames(saved);
  /** The lists each place comes with (a file may have it twice), as the user calls them. */
  const lists = new Map<string, string[]>();
  const fresh = new Map<string, SavedPlace>();
  const ids = new Set(saved.map(key));
  for (const p of imported) {
    const id = key(p);
    if (!ids.has(id)) fresh.set(id, withMissing(fresh.get(id) ?? p, p));
    const into = lists.get(id) ?? [];
    lists.set(id, into);
    for (const typed of listsOf(p)) {
      const name = listNamed(names, typed) ?? typed;
      if (!names.includes(name)) names.push(name);
      into.push(name);
    }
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

/** A route as a GPX track (+ its waypoints), for bike computers, navigation apps, archive. */
export function toGPXRoute(
  name: string,
  shape: Array<[number, number]>,
  waypoints: Array<{ name: string; lngLat: [number, number] }>,
): string {
  const wpts = waypoints
    .map(
      (w) =>
        `  <wpt lat="${w.lngLat[1].toFixed(7)}" lon="${w.lngLat[0].toFixed(7)}">\n    <name>${xmlEscape(w.name)}</name>\n  </wpt>`,
    )
    .join("\n");
  const pts = shape
    .map(([lon, lat]) => `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="OpenWebMap" xmlns="http://www.topografix.com/GPX/1/1">\n  <metadata><name>${xmlEscape(name)}</name></metadata>\n${wpts}\n  <trk>\n    <name>${xmlEscape(name)}</name>\n    <trkseg>\n${pts}\n    </trkseg>\n  </trk>\n</gpx>\n`;
}

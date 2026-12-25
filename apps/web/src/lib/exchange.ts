import { cleanName, listNamed, listNames, listsOf, withLists } from "../place/lists.ts";
import { OVERTURE_ID, overtureRef, overtureTagsFromRef } from "../place/overture.ts";
import { MAX_NOTE, MAX_OWN_LABEL, MAX_SAVED, type SavedPlace } from "../place/saved.ts";
import type { Place } from "../search/photon.ts";
import type { SavedConnection } from "../transit/connections.ts";
import type { LngLat } from "./geo.ts";

/**
 * Export/import of saved places. There are no accounts, so files are how people back up
 * their places or move them to another device or app (Organic Maps, OsmAnd, … read GPX/KML).
 * Imported files are untrusted: we only take names and coordinates, never markup.
 */

const OSM_TYPES = { node: "n", way: "w", relation: "r" } as const;
const osmId = (osm: NonNullable<Place["osm"]>) => `${OSM_TYPES[osm.type]}${osm.id}`;

/**
 * All that the user saved, for another device: the places as features, and the pinned trips
 * (directions/pins.ts `readPins`) and saved connections (transit/connections.ts `connectionsIn`)
 * beside them, where other apps and older versions pass over them.
 */
export function toGeoJSON(
  places: SavedPlace[],
  trips: string[] = [],
  connections: SavedConnection[] = [],
): string {
  return JSON.stringify(
    {
      type: "FeatureCollection",
      features: places.map((p) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: p.lngLat },
        properties: {
          name: p.name,
          ...(p.address ? { address: p.address } : {}),
          ...(p.category ? { category: p.category } : {}),
          ...(p.osm ? { osm: osmId(p.osm) } : {}),
          // a place from Overture Maps: "<source>/<id>"
          ...(overtureRef(p) ? { overture: overtureRef(p) } : {}),
          ...(p.note ? { note: p.note } : {}),
          // (several lists: the first in `list`, which is all that older versions read)
          ...(p.list ? { list: p.list } : {}),
          ...(p.moreLists?.length ? { moreLists: p.moreLists } : {}),
          ...(p.label ? { label: p.label } : {}),
          ...(p.ownLabel ? { ownLabel: p.ownLabel } : {}),
        },
      })),
      ...(trips.length ? { trips } : {}),
      ...(connections.length
        ? { connections: connections.map(({ now: _, nowAt: _at, ...c }) => c) }
        : {}),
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

export function toGPX(places: SavedPlace[]): string {
  const wpts = places
    .map((p) => {
      const cmt = p.note ? `\n    <cmt>${xmlEscape(p.note)}</cmt>` : "";
      const desc = p.address ? `\n    <desc>${xmlEscape(p.address)}</desc>` : "";
      return `  <wpt lat="${p.lngLat[1].toFixed(7)}" lon="${p.lngLat[0].toFixed(7)}">\n    <name>${xmlEscape(p.name)}</name>${cmt}${desc}\n  </wpt>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="OpenWebMap" xmlns="http://www.topografix.com/GPX/1/1">\n${wpts}\n</gpx>\n`;
}

function xmlUnescape(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&")
    .trim();
}

function validLngLat(lon: number, lat: number): boolean {
  return (
    Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90
  );
}

function makePlace(
  lon: number,
  lat: number,
  name: string | undefined,
  extra: Partial<SavedPlace> = {},
) {
  const clean = (name ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const place: SavedPlace = {
    id: extra.osm
      ? osmId(extra.osm)
      : extra.tags?.[OVERTURE_ID]
        ? `overture:${extra.tags[OVERTURE_ID]}`
        : `pin:${lon.toFixed(6)},${lat.toFixed(6)}`,
    name: clean || `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
    lngLat: [lon, lat],
    ...extra,
  };
  return place;
}

/** A place's lists as `toGeoJSON` writes them. */
function importedLists(props: Record<string, unknown>): Partial<SavedPlace> {
  const more = Array.isArray(props.moreLists) ? props.moreLists : [];
  const names = [props.list, ...more].flatMap((n) => {
    const name = typeof n === "string" ? cleanName(n) : "";
    return name ? [name] : [];
  });
  const { list, moreLists } = withLists({} as SavedPlace, names);
  return { ...(list ? { list } : {}), ...(moreLists ? { moreLists } : {}) };
}

function fromGeoJSON(data: unknown): SavedPlace[] {
  const features =
    (data as { type?: string })?.type === "FeatureCollection"
      ? ((data as { features?: unknown[] }).features ?? [])
      : [data];
  const out: SavedPlace[] = [];
  for (const f of features) {
    const feature = f as {
      geometry?: { type?: string; coordinates?: unknown };
      properties?: Record<string, unknown> | null;
    };
    if (feature?.geometry?.type !== "Point" || !Array.isArray(feature.geometry.coordinates))
      continue;
    const [lon, lat] = feature.geometry.coordinates.map(Number);
    if (lon === undefined || lat === undefined || !validLngLat(lon, lat)) continue;
    const props = feature.properties ?? {};
    const extra: Partial<SavedPlace> = importedLists(props);
    if (typeof props.address === "string") extra.address = props.address.slice(0, 300);
    if (typeof props.note === "string" && props.note.trim())
      extra.note = props.note.trim().slice(0, MAX_NOTE);
    const ownLabel =
      typeof props.ownLabel === "string" ? cleanName(props.ownLabel, MAX_OWN_LABEL) : "";
    if (props.label === "home" || props.label === "work") extra.label = props.label;
    else if (ownLabel) extra.ownLabel = ownLabel;
    if (typeof props.category === "string") extra.category = props.category.slice(0, 100);
    const osm = typeof props.osm === "string" ? /^([nwr])(\d+)$/.exec(props.osm) : null;
    if (osm?.[1] && osm[2]) {
      extra.osm = {
        type: osm[1] === "n" ? "node" : osm[1] === "w" ? "way" : "relation",
        id: Number(osm[2]),
      };
    } else {
      const tags = overtureTagsFromRef(props.overture);
      if (tags) extra.tags = tags;
    }
    const name =
      typeof props.name === "string"
        ? props.name
        : typeof props.title === "string"
          ? props.title
          : undefined;
    out.push(makePlace(lon, lat, name, extra));
  }
  return out;
}

function tagText(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i").exec(xml);
  return m?.[1] !== undefined ? xmlUnescape(m[1]) : undefined;
}

function attr(tag: string, name: string): number {
  const m = new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, "i").exec(tag);
  return m?.[1] !== undefined ? Number(m[1]) : Number.NaN;
}

function fromGPX(xml: string): SavedPlace[] {
  const out: SavedPlace[] = [];
  for (const m of xml.matchAll(/<wpt\b([^>]*)>([\s\S]*?)<\/wpt>|<wpt\b([^>]*)\/>/gi)) {
    const head = m[1] ?? m[3] ?? "";
    const lat = attr(head, "lat");
    const lon = attr(head, "lon");
    if (!validLngLat(lon, lat)) continue;
    const body = m[2] ?? "";
    const desc = tagText(body, "desc");
    const cmt = tagText(body, "cmt");
    out.push(
      makePlace(lon, lat, tagText(body, "name"), {
        ...(desc ? { address: desc.slice(0, 300) } : {}),
        ...(cmt ? { note: cmt.slice(0, MAX_NOTE) } : {}),
      }),
    );
  }
  return out;
}

function fromKML(xml: string): Place[] {
  const out: Place[] = [];
  for (const m of xml.matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi)) {
    const body = m[1] ?? "";
    const point = /<Point\b[^>]*>([\s\S]*?)<\/Point>/i.exec(body)?.[1];
    const coords = point ? tagText(point, "coordinates") : undefined;
    if (!coords) continue;
    const [lon, lat] = coords.split(",").map(Number);
    if (lon === undefined || lat === undefined || !validLngLat(lon, lat)) continue;
    out.push(makePlace(lon, lat, tagText(body.replace(/<Point\b[\s\S]*?<\/Point>/i, ""), "name")));
  }
  return out;
}

/** Places from a GeoJSON, GPX or KML file: all of them, `mergePlaces` says how many fit. */
export function parsePlaces(text: string): SavedPlace[] {
  const trimmed = text.trimStart();
  let places: SavedPlace[] = [];
  if (trimmed.startsWith("{")) {
    try {
      places = fromGeoJSON(JSON.parse(trimmed));
    } catch {
      places = [];
    }
  } else if (/<gpx\b/i.test(trimmed)) {
    places = fromGPX(trimmed);
  } else if (/<kml\b/i.test(trimmed)) {
    places = fromKML(trimmed);
  }
  return places;
}

/**
 * Points of the track in a GPX file, in order; a route (`rtept`) only if there is no track,
 * since files often carry both for the same way.
 */
export function parseTrack(text: string): LngLat[] {
  const track = pointsOf(text, "trkpt");
  return track.length >= 2 ? track : pointsOf(text, "rtept");
}

function pointsOf(text: string, tag: "trkpt" | "rtept"): LngLat[] {
  const points: LngLat[] = [];
  for (const m of text.matchAll(new RegExp(`<${tag}\\b([^>]*)>?`, "gi"))) {
    const attrs = m[1] ?? "";
    const lat = Number(/\blat\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]);
    const lon = Number(/\blon\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]);
    if (validLngLat(lon, lat)) points.push([lon, lat]);
  }
  return points;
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
    if (!ids.has(id) && !fresh.has(id)) fresh.set(id, p);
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

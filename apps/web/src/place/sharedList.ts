import { packText, unpackText } from "../lib/transfer.ts";
import type { Place } from "../search/photon.ts";
import { listNamed, listNames, listsOf, MAX_LIST_NAME, withLists } from "./lists.ts";
import { OVERTURE_ID, overtureId, overtureRef, overtureTagsFromRef } from "./overture.ts";
import { MAX_NOTE, MAX_SAVED, type SavedPlace } from "./saved.ts";

/**
 * Sharing one list of saved places by link, read-only, without a server: the list travels
 * compressed in the link's #fragment (`#list=…`), which browsers never send anywhere. Whoever
 * has the link sees the list on the map and can save a copy. See
 * docs/research/2026-12-shared-lists.md for the comparison with a stored, encrypted list.
 *
 * The format is compact (a link of 50 OSM places stays short enough for a QR code; Overture's,
 * with their ids, about 30) and versioned:
 * `{"v":1,"n":"<list name>","p":[[name, lon, lat, osm, category, address, note, overture, approximate], …]}` with
 * coordinates to 5 decimals (about 1 m) and empty strings for what a place doesn't have
 * (trailing ones left out). `overture` is a place from Overture Maps: "<source>/<id>" (overtureRef;
 * older readers leave it out).
 */
export const LIST_PARAM = "list";

/** A list of places someone shared. */
export interface SharedList {
  name: string;
  places: SavedPlace[];
}

/**
 * The most a link's list holds: a longer one would be cut by whoever opens it (also by the
 * apps already released), so none is made of it. Each place is a dot of its own on the map.
 */
export const MAX_SHARED_PLACES = 200;

/** Above this a link gets cut by some apps: Telegram splits messages at 4096 characters. */
export const LONG_LINK = 4000;

const OSM_TYPES = { node: "n", way: "w", relation: "r" } as const;
const OSM_LETTERS = { n: "node", w: "way", r: "relation" } as const;

const round = (v: number) => Math.round(v * 1e5) / 1e5;

const coordKey = (p: Place) => `${round(p.lngLat[0])},${round(p.lngLat[1])}`;

/**
 * What makes two places the same one, whatever their ids: saved places have ids of different
 * forms (search: "W123", links: "w123"), a place from Overture Maps has its id (two practices
 * of one house share coordinates), and a pin's coordinates are shared to 5 decimals.
 */
export const placeKey = (p: Place) => {
  if (p.osm) return `${p.osm.type}${p.osm.id}`;
  const overture = overtureId(p);
  return overture ? `overture:${overture}` : coordKey(p);
};

/**
 * The places of a list as they are shared: never home or work (that's where someone lives),
 * also not a copy of them saved under another id (`saved`: all the user's saved places),
 * notes only when the user says so (they are written as private), nothing else of what the
 * user added: not their own label for a place ("Mum"), nor its other lists.
 */
export function shareablePlaces(
  places: SavedPlace[],
  withNotes: boolean,
  saved: SavedPlace[] = places,
): SavedPlace[] {
  // (by coordinates too: a copy of home saved as a place there)
  const homes = new Set(saved.filter((p) => p.label).flatMap((p) => [placeKey(p), coordKey(p)]));
  return places.flatMap((p) => {
    if (p.label || homes.has(placeKey(p)) || homes.has(coordKey(p))) return [];
    const { label: _label, ownLabel: _own, list: _list, moreLists: _more, note, ...place } = p;
    return [{ ...place, ...(withNotes && note ? { note } : {}) }];
  });
}

export function encodeList(list: SharedList): string {
  const rows = list.places.map((p) => {
    const row: Array<string | number> = [
      p.name,
      round(p.lngLat[0]),
      round(p.lngLat[1]),
      p.osm ? `${OSM_TYPES[p.osm.type]}${p.osm.id}` : "",
      p.category ?? "",
      p.address ?? "",
      p.note ?? "",
      overtureRef(p) ?? "",
      p.approximate ? "1" : "",
    ];
    while (row.length > 3 && row[row.length - 1] === "") row.pop();
    return row;
  });
  return JSON.stringify({ v: 1, n: list.name, p: rows });
}

const text = (v: unknown, max: number) =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** A shared list from its JSON; undefined for anything else (it's user input). */
export function decodeList(json: string): SharedList | undefined {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return undefined;
  }
  const { v, n, p } = (data ?? {}) as { v?: unknown; n?: unknown; p?: unknown };
  if (v !== 1 || !Array.isArray(p)) return undefined;
  const name = text(n, MAX_LIST_NAME);
  const places: SavedPlace[] = [];
  const keys = new Set<string>();
  for (const row of p.slice(0, MAX_SHARED_PLACES)) {
    if (!Array.isArray(row)) continue;
    const [rawName, rawLon, rawLat, osm, category, address, note, overture, approximate] =
      row as unknown[];
    if (typeof rawLon !== "number" || typeof rawLat !== "number") continue;
    if (
      !Number.isFinite(rawLon) ||
      !Number.isFinite(rawLat) ||
      Math.abs(rawLon) > 180 ||
      Math.abs(rawLat) > 90
    )
      continue;
    // as the link's own: so a pin's id and its place key agree (a hand-made link may say more)
    const [lon, lat] = [round(rawLon), round(rawLat)];
    const osmMatch = typeof osm === "string" ? /^([nwr])([1-9]\d{0,14})$/.exec(osm) : null;
    // (the ids search gives: places saved from a shared list are like the others)
    const tags = osmMatch ? undefined : overtureTagsFromRef(overture);
    const id = osmMatch
      ? osmMatch[0].toUpperCase()
      : tags?.[OVERTURE_ID]
        ? `overture:${tags[OVERTURE_ID]}`
        : `pin:${lon.toFixed(6)},${lat.toFixed(6)}`;
    const placeName = text(rawName, 200) || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    const place: SavedPlace = {
      id,
      name: placeName,
      lngLat: [lon, lat],
      ...(tags ? { tags } : {}),
    };
    if (osmMatch?.[1] && osmMatch[2])
      place.osm = {
        type: OSM_LETTERS[osmMatch[1] as keyof typeof OSM_LETTERS],
        id: Number(osmMatch[2]),
      };
    // the same place twice: once (as "already saved" sees it, placeKey)
    if (keys.has(placeKey(place))) continue;
    keys.add(placeKey(place));
    const cat = text(category, 100);
    if (cat.includes("=")) place.category = cat;
    const addr = text(address, 300);
    if (addr) place.address = addr;
    if (approximate === "1") place.approximate = true;
    // a note keeps its line breaks
    const noteText = typeof note === "string" ? note.trim().slice(0, MAX_NOTE) : "";
    if (noteText) place.note = noteText;
    places.push(place);
  }
  return places.length ? { name, places } : undefined;
}

/** The link of a list already encoded (encodeList). */
export async function linkOfJson(json: string, origin = window.location.origin): Promise<string> {
  return `${origin}/#${LIST_PARAM}=${await packText(json)}`;
}

/** The list in a `#list=` value; undefined for a broken or cut-off link. */
export async function readSharedList(value: string): Promise<SharedList | undefined> {
  const json = await unpackText(value);
  return json === undefined ? undefined : decodeList(json);
}

/**
 * A shared list saved as a copy: its places go into the user's list of its name (`fallbackName`
 * for a list without one), with the sharer's notes, first (the newest). Places already saved
 * stay as they are, and are on that list too. Only as many new ones as fit into the saved places
 * (MAX_SAVED). `saved` itself when there is nothing to do.
 */
export function withSavedCopy(
  saved: SavedPlace[],
  list: SharedList,
  fallbackName: string,
): { saved: SavedPlace[]; added: number; skipped: number; name: string } {
  const name = listNamed(listNames(saved), list.name || fallbackName) ?? fallbackName;
  const own = new Set(saved.map(placeKey));
  const shared = new Set(list.places.map(placeKey));
  const fresh = list.places.filter((p) => !own.has(placeKey(p)));
  const room = Math.max(0, MAX_SAVED - saved.length);
  const added = fresh.slice(0, room).map((p) => ({ ...p, list: name }));
  let changed = added.length > 0;
  const kept = saved.map((p) => {
    // (never home or work: they aren't in the list, a hand-made link may say otherwise)
    if (p.label || !shared.has(placeKey(p)) || listsOf(p).includes(name)) return p;
    changed = true;
    return withLists(p, [...listsOf(p), name]);
  });
  return {
    saved: changed ? [...added, ...kept] : saved,
    added: added.length,
    skipped: fresh.length - added.length,
    name,
  };
}

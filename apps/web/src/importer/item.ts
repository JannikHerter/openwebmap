import { distanceM, type LngLat } from "../lib/geo.ts";
import { cleanName, listsOf, withLists } from "../place/lists.ts";
import { OVERTURE_ID, overtureRef, overtureTagsFromRef } from "../place/overture.ts";
import {
  MAX_NOTE,
  MAX_OWN_LABEL,
  SAVED_MATCH_M,
  type SavedPlace,
  sameName,
} from "../place/saved.ts";
import type { Place } from "../search/photon.ts";

/*
 * What every importer reads a file into. Files are untrusted: only the fields below are taken,
 * all of them as text of a limited length. The Android app's core/importer does the same, on the
 * same test files (fixtures/).
 */

/** A place as a file has it, before it is a saved one. */
export interface ImportItem {
  name: string;
  /** Where it is. None: the file doesn't say, and only the search can find it. */
  lngLat?: LngLat;
  /** `lngLat` is only somewhere near, up to a few kilometres off (google.ts). */
  approximate?: boolean;
  /** What the file adds to the place, its lists among it. */
  extra: Partial<SavedPlace>;
  /** Google's number of the place: two files of one export name the same place by it. */
  cid?: string;
  /** The place of our search index it was found to be (locate.ts). */
  found?: Place;
}

/** A file's places, and whether it has lines or areas too, which can't be saved as places. */
export interface Contents {
  items: ImportItem[];
  shapes?: boolean;
}

const OSM_LETTERS = { node: "n", way: "w", relation: "r" } as const;
const OSM_TYPES = { n: "node", w: "way", r: "relation" } as const;
export const osmId = (osm: NonNullable<Place["osm"]>) => `${OSM_LETTERS[osm.type]}${osm.id}`;

/** A plain decimal ("50.94", "-1e-3"); not what `Number` reads too ("", "0x1f"). */
export function number(text: string | undefined): number {
  const t = text?.trim() ?? "";
  // (the pattern takes ages for a megabyte of digits)
  if (t.length > 40) return Number.NaN;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(t) ? Number(t) : Number.NaN;
}

/** Coordinates that can be a place's. 0, 0 is what apps write when they don't know them. */
export function validLngLat(lon: unknown, lat: unknown): LngLat | undefined {
  if (typeof lon !== "number" || typeof lat !== "number") return undefined;
  const valid = Math.abs(lon) <= 180 && Math.abs(lat) <= 90 && (lon !== 0 || lat !== 0);
  return valid ? [lon, lat] : undefined;
}

const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max).trim() : "";

export const noteFrom = (...parts: Array<string | undefined>): string =>
  [...new Set(parts.map((p) => p?.trim()).filter(Boolean))].join("\n\n");

/** An item from what a file says; undefined without a name and a place. */
export function makeItem(from: {
  name?: string | undefined;
  lngLat?: LngLat | undefined;
  address?: string | undefined;
  note?: string | undefined;
  lists?: Array<string | undefined>;
  extra?: Partial<SavedPlace>;
}): ImportItem | undefined {
  const name = cleanName(from.name ?? "", 200);
  const address = text(from.address, 300);
  const note = text(from.note, MAX_NOTE);
  const lists = (from.lists ?? []).map((l) => cleanName(l ?? "")).filter(Boolean);
  const { lngLat } = from;
  if (!lngLat && !name) return undefined;
  return {
    name: name || `${lngLat?.[1].toFixed(5)}, ${lngLat?.[0].toFixed(5)}`,
    ...(lngLat ? { lngLat } : {}),
    extra: {
      ...withLists({}, lists),
      ...from.extra,
      ...(address ? { address } : {}),
      ...(note ? { note } : {}),
    },
  };
}

/** What our own files keep of a saved place besides its name, position, address and note. */
export function ownProps(p: SavedPlace): Record<string, string | string[]> {
  const overture = overtureRef(p);
  return {
    ...(p.category ? { category: p.category } : {}),
    ...(p.osm ? { osm: osmId(p.osm) } : {}),
    // a place from Overture Maps: "<source>/<id>"
    ...(overture ? { overture } : {}),
    // (several lists: the first in `list`, which is all that older versions read)
    ...(p.list ? { list: p.list } : {}),
    ...(p.moreLists?.length ? { moreLists: p.moreLists } : {}),
    ...(p.label ? { label: p.label } : {}),
    ...(p.ownLabel ? { ownLabel: p.ownLabel } : {}),
  };
}

/** … and reads them back. */
export function fromOwnProps(props: Record<string, unknown>): Partial<SavedPlace> {
  const more = Array.isArray(props.moreLists) ? props.moreLists : [];
  const lists = [props.list, ...more].map((l) => (typeof l === "string" ? cleanName(l) : ""));
  const extra: Partial<SavedPlace> = withLists({}, lists.filter(Boolean));
  const ownLabel = typeof props.ownLabel === "string" ? props.ownLabel : "";
  if (props.label === "home" || props.label === "work") extra.label = props.label;
  else if (cleanName(ownLabel)) extra.ownLabel = cleanName(ownLabel, MAX_OWN_LABEL);
  const category = text(props.category, 100);
  if (category) extra.category = category;
  const osm = /^([nwr])(\d{1,15})$/.exec(typeof props.osm === "string" ? props.osm : "");
  if (osm?.[1] && osm[2]) {
    extra.osm = { type: OSM_TYPES[osm[1] as keyof typeof OSM_TYPES], id: Number(osm[2]) };
  } else {
    const tags = overtureTagsFromRef(props.overture);
    if (tags) extra.tags = tags;
  }
  return extra;
}

function idOf({ extra }: ImportItem, [lon, lat]: LngLat): string {
  if (extra.osm) return osmId(extra.osm);
  const overture = extra.tags?.[OVERTURE_ID];
  return overture ? `overture:${overture}` : `pin:${lon.toFixed(6)},${lat.toFixed(6)}`;
}

/** A degree of latitude is over 100 km. A match can be at most one band away. */
const BAND_DEG = SAVED_MATCH_M / 100_000;
const band = ([, lat]: LngLat) => Math.floor(lat / BAND_DEG);

/** Include neighbours here so each band's candidates stay in saved order. */
function byLatitude(saved: SavedPlace[]) {
  const nearby = new Map<number, Place[]>();
  for (const p of saved) {
    const row = band(p.lngLat);
    for (const key of [row - 1, row, row + 1]) {
      const group = nearby.get(key);
      if (group) group.push(p);
      else nearby.set(key, [p]);
    }
  }
  return nearby;
}

/**
 * The items that have a place, as saved ones. `saved`: what is saved already. A place of the same
 * name at the same spot there is the one that is meant, under whatever id.
 */
export function toSaved(items: ImportItem[], saved: SavedPlace[] = []): SavedPlace[] {
  const names = new Map(saved.map((p) => [p.id, p.name]));
  let nearby: Map<number, Place[]> | undefined;
  return items.flatMap((item) => {
    const { name, extra, found, lngLat } = item;
    if (found) {
      const { list, moreLists, label, ownLabel, note } = extra;
      return [definedOnly({ ...found, list, moreLists, label, ownLabel, note })];
    }
    if (!lngLat) return [];
    let id = idOf(item, lngLat);
    const place: SavedPlace = { id, name, lngLat, ...extra };
    if (id.startsWith("pin:")) {
      // (two shops in one building of a spreadsheet are two places)
      const other = names.get(id);
      if (other !== undefined && other !== name) id += `:${name}`;
      names.set(id, name);
      let same: Place | undefined;
      if (!item.approximate) {
        nearby ??= byLatitude(saved);
        same = nearby.get(band(lngLat))?.find((p) => isAt(p, name, lngLat));
      }
      return [{ ...place, id: same?.id ?? id, ...(same?.osm ? { osm: same.osm } : {}) }];
    }
    return [place];
  });
}

const isAt = (p: Place, name: string, at: LngLat) =>
  Math.abs(p.lngLat[1] - at[1]) < BAND_DEG &&
  distanceM(p.lngLat, at) < SAVED_MATCH_M &&
  sameName(p.name, name);

const definedOnly = (p: { [K in keyof SavedPlace]: SavedPlace[K] | undefined }) =>
  Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as unknown as SavedPlace;

/** A row appears in every list it belongs to, or in the group for no list (""). */
export function reviewLists(item: ImportItem): string[] {
  const lists = listsOf(item.extra);
  return lists.length ? lists : [""];
}

/** A ready row needs a checked list. Rough places passed here were ticked individually. */
export function chosenItems(items: ImportItem[], leftOut: ReadonlySet<string>): ImportItem[] {
  if (!leftOut.size) return items;
  return items.flatMap((item) => {
    const lists = reviewLists(item);
    const kept = lists.filter((list) => !leftOut.has(list));
    if (!kept.length && !item.approximate) return [];
    if (kept.length === lists.length) return [item];
    return [{ ...item, extra: withLists(item.extra, kept) }];
  });
}

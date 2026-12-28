import { isPlacesCsv, readCsv } from "./csv.ts";
import { readGeoJson } from "./geojson.ts";
import { type GpxTrack, MAX_TRACK_FILE_BYTES, parseTracks, readGpx } from "./gpx.ts";
import type { Contents, ImportItem } from "./item.ts";
import { readKml } from "./kml.ts";
import { chunksOf, zipEntries } from "./zip.ts";

/** Bigger ones are no list of places: 3,000 (MAX_SAVED) with long notes take a few megabytes. */
export const MAX_FILE_BYTES = 20_000_000;
/** All files of one import together, unpacked. */
export const MAX_TOTAL_BYTES = 100_000_000;
/** So many places are read: no more than 3,000 can be saved, but a file can have one several times. */
export const MAX_ITEMS = 10_000;
/** What a file is shows at its beginning: so much is read of the others in a ZIP. */
const HEAD_BYTES = 4096;

export interface Imported extends Contents {
  /** A single GPX without places can be followed directly from the import. */
  tracks?: GpxTrack[];
  /** Something was left out because it was too big. */
  tooBig?: boolean;
  /** A file, or one in a ZIP, couldn't be read. */
  damaged?: boolean;
}

type Format = "geojson" | "gpx" | "kml" | "csv";

/** What a text is, by how it begins: names and types of files say little, or nothing on a phone. */
export function formatOf(head: string): Format | undefined {
  const start = head.replace(/^\uFEFF/, "").trimStart();
  if (start.startsWith("{")) return /"Feature(?:Collection)?"/.test(start) ? "geojson" : undefined;
  if (start.startsWith("<")) {
    const root = /<(?:\w+:)?(gpx|kml)\b/i.exec(start)?.[1]?.toLowerCase();
    return root as Format | undefined;
  }
  return isPlacesCsv(start) ? "csv" : undefined;
}

/** A file's name without folders and ending; Takeout splits a long list into "Name(1).csv". */
const titleOf = (path: string) =>
  path
    .slice(path.lastIndexOf("/") + 1)
    .replace(/\.\w+$/, "")
    .replace(/\(\d+\)$/, "")
    .trim();

/** The places in the text of a file; none if it is something else, or damaged. */
export function readText(text: string, path: string): Imported {
  const content = text.replace(/^\uFEFF/, "");
  try {
    switch (formatOf(content.slice(0, HEAD_BYTES))) {
      case "geojson":
        return readGeoJson(content, isLabelled(content, path));
      case "gpx":
        return readGpx(content);
      case "kml":
        return readKml(content);
      case "csv":
        return readCsv(content, titleOf(path));
    }
  } catch {
    // broken JSON, or XML that is none
    return { items: [], damaged: true };
  }
  return { items: [] };
}

/**
 * Google's "My labelled places". Its file and folder have a name in the user's language, but
 * nothing else in an export is GeoJSON without links to Google Maps.
 */
const isLabelled = (json: string, path: string) =>
  /label+ed places\.json$/i.test(path) ||
  (/(?:^|\/)Takeout\//.test(path) && !/google_maps_url|Google Maps URL/.test(json));

/** The endings of the files worth a look in a ZIP. */
const WANTED = /\.(?:csv|json|geojson|gpx|kml)$/i;
const KMZ = /\.kmz$/i;

/** The places in the files a user picked. Everything happens on this device. */
export async function readFiles(
  files: ReadonlyArray<{ name: string; blob: Blob }>,
  limits = { file: MAX_FILE_BYTES, total: MAX_TOTAL_BYTES },
): Promise<Imported> {
  const items: ImportItem[] = [];
  let shapes = false;
  let tracks: GpxTrack[] | undefined;
  let tooBig = false;
  let damaged = false;
  let left = limits.total;

  /** The whole of a file, if it begins like one of ours (`wanted`) and isn't too big. */
  const collect = async (
    chunks: AsyncIterable<Uint8Array>,
    wanted: (head: string) => boolean,
  ): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    const parts: Uint8Array[] = [];
    let size = 0;
    let known = false;
    for await (const chunk of chunks) {
      parts.push(chunk);
      size += chunk.byteLength;
      if (!known && size >= HEAD_BYTES) {
        if (!wanted(decode(joined(parts, size).subarray(0, HEAD_BYTES)))) return undefined;
        known = true;
      }
      if (size > Math.min(limits.file, left)) {
        tooBig = true;
        // (a small ZIP can list the same huge file thousands of times)
        left -= Math.min(size, left);
        return undefined;
      }
    }
    const all = joined(parts, size);
    if (!known && !wanted(decode(all))) return undefined;
    left -= size;
    return all;
  };

  const add = async (name: string, chunks: AsyncIterable<Uint8Array>, standalone = false) => {
    const bytes = await collect(chunks, (head) => formatOf(head) !== undefined);
    if (!bytes) return;
    const text = decode(bytes);
    const read = readText(text, name);
    if (
      standalone &&
      read.shapes &&
      !read.items.length &&
      formatOf(text.slice(0, HEAD_BYTES)) === "gpx"
    ) {
      if (bytes.length > MAX_TRACK_FILE_BYTES) tooBig = true;
      else tracks = parseTracks(text);
    }
    const room = MAX_ITEMS - items.length;
    if (read.items.length > room) tooBig = true;
    items.push(...read.items.slice(0, room));
    shapes ||= read.shapes ?? false;
    damaged ||= read.damaged ?? false;
  };

  const unzip = async (blob: Blob, inside: boolean) => {
    for (const entry of await zipEntries(blob)) {
      try {
        if (WANTED.test(entry.name)) await add(entry.name, entry.chunks());
        // (Takeout packs the maps of Google My Maps as KMZ; other ZIPs in it are files from Drive)
        else if (KMZ.test(entry.name) && !inside) {
          const bytes = await collect(entry.chunks(), () => true);
          if (bytes) await unzip(new Blob([bytes]), true);
        }
      } catch {
        // the others still count
        damaged = true;
      }
    }
  };

  for (const { name, blob } of files) {
    try {
      const start = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
      // (a table can begin with "PK" too)
      if (start.join() === "80,75,3,4") await unzip(blob, false);
      else await add(name, chunksOf(blob.stream()), files.length === 1);
    } catch {
      damaged = true;
    }
  }
  return { items: joinGoogle(items), shapes, tooBig, damaged, ...(tracks ? { tracks } : {}) };
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function joined(parts: Uint8Array[], size: number): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.byteLength;
  }
  return all;
}

/**
 * Google's starred places come with coordinates, its lists without: a place that is on both
 * has them on the list too.
 */
function joinGoogle(items: ImportItem[]): ImportItem[] {
  const exact = new Map<string, ImportItem>();
  for (const item of items)
    if (item.cid && item.lngLat && !item.approximate) exact.set(item.cid, item);
  return items.map((item) => {
    const same = item.cid === undefined ? undefined : exact.get(item.cid);
    if (!same?.lngLat || (item.lngLat && !item.approximate)) return item;
    const { approximate: _, ...rest } = item;
    const { address } = same.extra;
    return {
      ...rest,
      lngLat: same.lngLat,
      extra: { ...(address ? { address } : {}), ...item.extra },
    };
  });
}

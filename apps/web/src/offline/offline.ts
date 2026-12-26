import { PMTiles } from "pmtiles";
import { readStored, writeStored } from "../lib/storage.ts";
import { SPRITE_VERSION } from "../map/basemap/sprite-version.ts";
import { rangeKey, SavingSource } from "./ranges.ts";

export { rangeKey } from "./ranges.ts";

/**
 * Saving a map area for offline use. Every tile range of the basemap archive and of the road
 * shields' goes into a Cache of its own for the area; public/sw.js answers from it while
 * offline.
 */

export type Bbox = [west: number, south: number, east: number, north: number];

export interface OfflineArea {
  id: string;
  /** A refresh replaces the cache, keeping the area's identity and name. */
  cacheId?: string;
  name: string;
  /** The automatic name, retained while the user has given the map another one. */
  originalName?: string;
  bbox: Bbox;
  minZoom: number;
  maxZoom: number;
  tiles: number;
  bytes: number;
  savedAt: string;
}

export interface AreaPlan {
  minZoom: number;
  maxZoom: number;
  tiles: number;
}

const AREAS_KEY = "offline-areas";
export const BASEMAP_URL = "/tiles/basemap.pmtiles";
/** The road number shields' own tiles (style.ts `SHIELD_TILES_SOURCE`). */
const SHIELDS_URL = "/tiles/shields.pmtiles";
export const BASEMAP_MAX_ZOOM = 15;
/** How far out a saved area stays usable, and what one area may hold. */
const ZOOM_OUT_LEVELS = 5;
const ZOOM_IN_LEVELS = 3;
const MAX_TILES = 4000;
const PARALLEL = 6;
/** Mean size of a basemap tile in a city, measured on our archive; for the estimate only. */
const AVERAGE_TILE_BYTES = 45_000;
const FONTS = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic"];
const GLYPH_RANGES = ["0-255", "256-511", "8192-8447"];

export const cacheName = (id: string) => `owm-area-${id}`;
export const archives = [BASEMAP_URL, SHIELDS_URL];

/** Read just this download, even online or when a newer area overlaps it. */
export function savedArchive(area: OfflineArea, kind: "basemap" | "shields"): PMTiles {
  const url = kind === "basemap" ? BASEMAP_URL : SHIELDS_URL;
  return new PMTiles({
    getKey: () => url,
    async getBytes(offset, length, signal) {
      const key = rangeKey(url, `bytes=${offset}-${offset + length - 1}`);
      const hit = await caches.match(key, { cacheName: cacheName(area.cacheId ?? area.id) });
      signal?.throwIfAborted();
      if (!hit) throw new Error("Missing saved map range");
      return { data: await hit.arrayBuffer() };
    },
  });
}

export function tileRange(bbox: Bbox, z: number) {
  const n = 2 ** z;
  const clampY = (lat: number) => Math.max(-85.0511, Math.min(85.0511, lat));
  const tileX = (lon: number) => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
  const tileY = (lat: number) => {
    const rad = (clampY(lat) * Math.PI) / 180;
    const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
    return Math.min(n - 1, Math.max(0, Math.floor(y)));
  };
  return {
    minX: tileX(bbox[0]),
    maxX: tileX(bbox[2]),
    minY: tileY(bbox[3]),
    maxY: tileY(bbox[1]),
  };
}

export function countTiles(bbox: Bbox, minZoom: number, maxZoom: number): number {
  let total = 0;
  for (let z = minZoom; z <= maxZoom; z++) {
    const r = tileRange(bbox, z);
    total += (r.maxX - r.minX + 1) * (r.maxY - r.minY + 1);
  }
  return total;
}

/** The most detail that fits the limit for this view. */
export function planArea(bbox: Bbox, zoom: number): AreaPlan {
  const current = Math.min(BASEMAP_MAX_ZOOM, Math.max(0, Math.floor(zoom)));
  const minZoom = Math.max(0, current - ZOOM_OUT_LEVELS);
  let maxZoom = Math.min(BASEMAP_MAX_ZOOM, current + ZOOM_IN_LEVELS);
  while (maxZoom > minZoom && countTiles(bbox, minZoom, maxZoom) > MAX_TILES) maxZoom -= 1;
  return { minZoom, maxZoom, tiles: countTiles(bbox, minZoom, maxZoom) };
}

export function estimateBytes(plan: AreaPlan): number {
  return plan.tiles * AVERAGE_TILE_BYTES;
}

export function tooLarge(plan: AreaPlan): boolean {
  return plan.tiles > MAX_TILES;
}

export function readAreas(): OfflineArea[] {
  const stored = readStored<unknown>(AREAS_KEY, []);
  return Array.isArray(stored) ? (stored as OfflineArea[]) : [];
}

export const areasKey = AREAS_KEY;

/** Stop the other workers on failure and drain any cache writes before deleting the area. */
async function run(jobs: (() => Promise<void>)[], controller: AbortController) {
  const pending = jobs.values();
  const worker = async () => {
    for (const job of pending) {
      controller.signal.throwIfAborted();
      await job();
    }
  };
  const workers = Array.from({ length: PARALLEL }, worker);
  try {
    await Promise.all(workers);
  } catch (error) {
    controller.abort();
    await Promise.allSettled(workers);
    throw error;
  }
}

/** Every bundle file of this release, from the list the build puts in the page. */
function appFiles(): string[] {
  try {
    const list = JSON.parse(document.getElementById("owm-app-files")?.textContent ?? "[]");
    return Array.isArray(list)
      ? list.filter((f): f is string => typeof f === "string" && f.startsWith("/assets/"))
      : [];
  } catch {
    return [];
  }
}

/** Labels and icons, so the saved map isn't drawn without text; and the app itself. */
async function saveStyleAssets(
  cache: Cache,
  signal: AbortSignal,
  updating: boolean,
): Promise<void> {
  // the app's own files: all of them as the build lists them (views that load on first use
  // too), and whatever is loaded now (the dev server has no list)
  const app = [
    ...appFiles(),
    ...performance
      .getEntriesByType("resource")
      .map((e) => new URL(e.name, window.location.origin))
      .filter((u) => u.origin === window.location.origin && u.pathname.startsWith("/assets/"))
      .map((u) => u.pathname),
  ];
  const urls = [
    "/",
    ...new Set(app),
    ...FONTS.flatMap((font) =>
      GLYPH_RANGES.map((r) => `/map-assets/fonts/${encodeURIComponent(font)}/${r}.pbf`),
    ),
    ...["light", "dark"].flatMap((flavor) =>
      ["", "@2x"].flatMap((scale) =>
        ["json", "png"].map((ext) => `/map-sprites/${SPRITE_VERSION}/${flavor}${scale}.${ext}`),
      ),
    ),
  ];
  await Promise.all(
    urls.map((url) => {
      const saved = cache.add(new Request(new URL(url, window.location.origin), { signal }));
      // An update must not replace a map that has its labels with one that doesn't.
      return updating ? saved : saved.catch(() => {});
    }),
  );
  signal.throwIfAborted();
}

export async function saveArea(
  name: string | Promise<string>,
  bbox: Bbox,
  plan: AreaPlan,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
  update?: { id: string; versions: Map<string, string> },
): Promise<OfflineArea> {
  signal.throwIfAborted();
  const id = update?.id ?? crypto.randomUUID();
  const cache = await caches.open(cacheName(id));
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort);
  try {
    signal.throwIfAborted();
    const basemap = new SavingSource(
      BASEMAP_URL,
      cache,
      controller.signal,
      update?.versions.get(BASEMAP_URL),
    );
    const shields = new SavingSource(
      SHIELDS_URL,
      cache,
      controller.signal,
      update?.versions.get(SHIELDS_URL),
    );
    const tiles: Array<[number, number, number]> = [];
    for (let z = plan.minZoom; z <= plan.maxZoom; z++) {
      const r = tileRange(bbox, z);
      for (let x = r.minX; x <= r.maxX; x++)
        for (let y = r.minY; y <= r.maxY; y++) tiles.push([z, x, y]);
    }
    const total = tiles.length;
    let done = 0;

    await saveStyleAssets(cache, controller.signal, !!update);
    await run(
      tiles.map((tile) => async () => {
        // A coordinate is done once both archives are saved or known to have no tile.
        let remaining = 2;
        const complete = () => {
          controller.signal.throwIfAborted();
          if (--remaining === 0) onProgress(++done, total);
        };
        await basemap.locate(tile, complete);
        await shields.locate(tile, complete);
      }),
      controller,
    );
    await run([...shields.downloads(), ...basemap.downloads()], controller);
    const resolvedName = await name;
    signal.throwIfAborted();

    const area: OfflineArea = {
      id,
      name: resolvedName.slice(0, 80),
      bbox,
      minZoom: plan.minZoom,
      maxZoom: plan.maxZoom,
      tiles: total,
      bytes: basemap.bytes + shields.bytes,
      savedAt: new Date().toISOString(),
    };
    // Updates publish the whole set together (updates.ts).
    if (update) return area;
    writeStored(AREAS_KEY, [area, ...readAreas()]);
    // writeStored tolerates full or disabled storage. An unlisted area would leak its cache.
    if (!readAreas().some((saved) => saved.id === id)) throw new Error("area not stored");
    return area;
  } catch (error) {
    controller.abort();
    await caches.delete(cacheName(id)); // no half-saved areas
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Only the local label changes. Keep the latest download metadata and cache identity. */
export function renameArea(id: string, label: string): boolean {
  const areas = readAreas();
  const area = areas.find((a) => a.id === id);
  if (!area) return false;
  const original = area.originalName ?? area.name;
  const { originalName: _original, ...renamed } = area;
  renamed.name = label.trim() || original;
  // Storage may be full or disabled. Leave the editor open if the name didn't stick.
  return writeStored(
    AREAS_KEY,
    areas.map((a) => {
      if (a !== area) return a;
      return renamed.name === original ? renamed : { ...renamed, originalName: original };
    }),
  );
}

export async function deleteArea(id: string): Promise<void> {
  const areas = readAreas();
  const area = areas.find((a) => a.id === id);
  if (!area) return;
  writeStored(
    AREAS_KEY,
    areas.filter((a) => a.id !== id),
  );
  await caches.delete(cacheName(area.cacheId ?? id));
}

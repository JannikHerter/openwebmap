import { PMTiles, type RangeResponse, type Source } from "pmtiles";
import { readStored, writeStored } from "../lib/storage.ts";
import { SPRITE_VERSION } from "../map/basemap/sprite-version.ts";

/**
 * Saving a map area for offline use. Every tile range of the basemap archive and of the road
 * shields' goes into a Cache of its own for the area; public/sw.js answers from it while
 * offline.
 */

export type Bbox = [west: number, south: number, east: number, north: number];

export interface OfflineArea {
  id: string;
  name: string;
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
const BASEMAP_URL = "/tiles/basemap.pmtiles";
/** The road number shields' own tiles (style.ts `SHIELD_TILES_SOURCE`). */
const SHIELDS_URL = "/tiles/shields.pmtiles";
const BASEMAP_MAX_ZOOM = 15;
/** How far out a saved area stays usable, and what one area may hold. */
const ZOOM_OUT_LEVELS = 5;
const ZOOM_IN_LEVELS = 3;
const MAX_TILES = 4000;
const PARALLEL = 6;
/** Mean size of a basemap tile in a city, measured on our archive; for the estimate only. */
const AVERAGE_TILE_BYTES = 45_000;
const FONTS = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic"];
const GLYPH_RANGES = ["0-255", "256-511", "8192-8447"];

const cacheName = (id: string) => `owm-area-${id}`;
export const rangeKey = (url: string, range: string) =>
  `${url}?owm-range=${encodeURIComponent(range)}`;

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

/** Stores every byte range PMTiles reads while it fetches the area's tiles. */
class SavingSource implements Source {
  bytes = 0;
  private readonly url: string;
  private readonly cache: Cache;
  private readonly seen = new Set<string>();

  constructor(url: string, cache: Cache) {
    this.url = url;
    this.cache = cache;
  }

  getKey() {
    return this.url;
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal): Promise<RangeResponse> {
    const range = `bytes=${offset}-${offset + length - 1}`;
    const res = await fetch(this.url, {
      headers: { range },
      cache: "no-store",
      ...(signal ? { signal } : {}),
    });
    if (res.status !== 206) throw new Error(`tile download: HTTP ${res.status}`);
    const data = await res.arrayBuffer();
    if (!this.seen.has(range)) {
      this.seen.add(range);
      this.bytes += data.byteLength;
      const headers = new Headers();
      for (const name of ["content-range", "content-type", "etag"]) {
        const value = res.headers.get(name);
        if (value) headers.set(name, value);
      }
      headers.set("content-length", String(data.byteLength));
      await this.cache.put(
        new URL(rangeKey(this.url, range), window.location.origin).href,
        new Response(data, { status: 200, headers }),
      );
    }
    const etag = res.headers.get("etag") ?? undefined;
    return { data, ...(etag ? { etag } : {}) };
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
async function saveStyleAssets(cache: Cache): Promise<void> {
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
  await Promise.all(urls.map((url) => cache.add(url).catch(() => {})));
}

export async function saveArea(
  name: string,
  bbox: Bbox,
  plan: AreaPlan,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<OfflineArea> {
  const id = crypto.randomUUID();
  const cache = await caches.open(cacheName(id));
  try {
    const source = new SavingSource(BASEMAP_URL, cache);
    const archive = new PMTiles(source);
    await archive.getHeader();
    // the road shields' tiles of the same area (the map draws its shields from them)
    const shieldSource = new SavingSource(SHIELDS_URL, cache);
    const shields = new PMTiles(shieldSource);
    const shieldZooms = await shields.getHeader();
    await saveStyleAssets(cache);

    const queue: Array<[number, number, number]> = [];
    for (let z = plan.minZoom; z <= plan.maxZoom; z++) {
      const r = tileRange(bbox, z);
      for (let x = r.minX; x <= r.maxX; x++)
        for (let y = r.minY; y <= r.maxY; y++) queue.push([z, x, y]);
    }
    const total = queue.length;
    let done = 0;
    const worker = async () => {
      for (let next = queue.pop(); next; next = queue.pop()) {
        signal.throwIfAborted();
        const [z, x, y] = next;
        await archive.getZxy(z, x, y, signal);
        if (z >= shieldZooms.minZoom && z <= shieldZooms.maxZoom)
          await shields.getZxy(z, x, y, signal);
        done += 1;
        onProgress(done, total);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));

    const area: OfflineArea = {
      id,
      name: name.slice(0, 80),
      bbox,
      minZoom: plan.minZoom,
      maxZoom: plan.maxZoom,
      tiles: total,
      bytes: source.bytes + shieldSource.bytes,
      savedAt: new Date().toISOString(),
    };
    writeStored(AREAS_KEY, [area, ...readAreas()]);
    return area;
  } catch (error) {
    await caches.delete(cacheName(id)); // no half-saved areas
    throw error;
  }
}

export async function deleteArea(id: string): Promise<void> {
  await caches.delete(cacheName(id));
  writeStored(
    AREAS_KEY,
    readAreas().filter((a) => a.id !== id),
  );
}

import type { ServedRegion } from "@openwebmap/shared/served-region";
import type {
  AddProtocolAction,
  Map as MapLibreMap,
  RasterDEMTileSource,
  VectorTileSource,
} from "maplibre-gl";
import { withTimeout } from "../lib/http.ts";
import { refreshRegion, servedTiles } from "../lib/servedRegion.ts";
import { namedTiles, pmtilesArchive, rangeUrl, STALL_MS, setSavedTiles } from "../map/pmtiles.ts";
import { replaced, STYLE_SOURCES } from "../map/style.ts";
import { archives, areasKey, cacheName, rangeKey, readAreas } from "./offline.ts";

/**
 * The service worker (public/sw.js) opens a saved map when the server doesn't answer, or not in
 * time. While one is on screen this looks for the server, and swaps a map that has a newer
 * version there.
 */
const CHECK_EVERY_MS = 10_000;
/** The range every area has. */
const HEADER = "bytes=0-16383";

/** The saved header's ETag, or null when tiles can come from several versions. */
const shown = new Map<string, string | null>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

export function subscribeSavedMap(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const showsSavedMap = () => shown.size > 0;

function show(archive: string, version?: string | null) {
  if (version !== undefined) shown.set(archive, version);
  else shown.delete(archive);
  if (shown.size === 0) {
    clearInterval(timer);
    timer = undefined;
  } else timer ??= setInterval(checkAll, CHECK_EVERY_MS);
  for (const listener of listeners) listener();
}

function checkAll() {
  if (navigator.onLine) for (const archive of shown.keys()) void check(archive);
}

/** One byte, never from the browser's cache: only the server itself says that it is back. */
async function check(archive: string) {
  const response = await fetch(archive, {
    headers: { range: "bytes=0-0" },
    cache: "no-store",
    signal: withTimeout(),
  }).catch(() => undefined);
  if (response?.status !== 206 || !shown.has(archive)) return;
  // Tiles by address: which build is it now? Those of the one from before can still be in the
  // browser's cache. Without an answer the next check tries again.
  if (Object.keys(servedTiles()).length && !(await refreshTiles(true))) return;
  const version = shown.get(archive);
  if (version === undefined) return;
  if (version && response.headers.get("etag") === version) show(archive);
  else await replace(archive);
}

/** Give slow live tiles time to finish, or the one-byte probe can start the
 * same replacement every ten seconds. Only exempt requests started in that interval. */
const refreshing = new Set<string>();

/** The worker tells every tab, and also when its saved copy came too late to be used. */
async function told(archive: string, version: string) {
  const { etag } = await pmtilesArchive(replaced.get(archive) ?? archive).getHeader();
  if (etag === version && shown.get(archive) !== null) show(archive, version);
}

let map: MapLibreMap | undefined;

export function trackSavedMap(instance: MapLibreMap) {
  map = instance;
  instance.once("remove", () => {
    map = undefined;
  });
  checkAll(); // the newer version may have been found before there was a map
}

/**
 * Reads the live version under an address of its own, so nothing read from the saved one (the
 * index, tiles on their way, slices that MapLibre's workers keep) can end up in it. The old tiles
 * stay until the new ones are there. When it doesn't work out, the next check tries again.
 */
async function replace(archive: string) {
  const instance = map;
  if (!instance || replacing.has(archive)) return;
  replacing.add(archive);
  const url = `${archive}?v=${Date.now()}`;
  try {
    if (!namedTiles(archive)) await pmtilesArchive(url).getHeader();
    // MapLibre leaves a tile that is still loading as it is: wait until none is
    await new Promise<void>((resolve) => {
      instance.once("idle", () => resolve());
      instance.once("remove", () => resolve());
      instance.triggerRepaint();
    });
    if (map !== instance) return;
    for (const id of STYLE_SOURCES) {
      const source = instance.getSource<VectorTileSource | RasterDEMTileSource>(id);
      if (source?.url?.startsWith(`pmtiles://${archive}`)) {
        // A terrain tile that is loaded again keeps its neighbours' old edges, and all of its old
        // heights if the new version has none there: start with new ones.
        if (source.type === "raster-dem") instance.style.tileManagers[id]?.clearTiles();
        source.setUrl(`pmtiles://${url}`);
        refreshing.add(url);
        setTimeout(() => refreshing.delete(url), CHECK_EVERY_MS);
      }
    }
    replaced.set(archive, url);
    show(archive);
  } catch {
    // gone again
  } finally {
    replacing.delete(archive);
  }
}
const replacing = new Set<string>();

/** Asks what the server has now (`refreshRegion`), and moves the map on to it. */
export async function refreshTiles(again = false) {
  const before = servedTiles();
  const answered = await refreshRegion({ again });
  if (answered) reopenChanged(before, servedTiles());
  return answered;
}

/**
 * The map began with the tiles the app remembered (servedRegion.ts), and the server has others by
 * now. The browser can still have the old ones, and the map has learnt where they end.
 */
export function reopenChanged(before: ServedRegion["tiles"], now: ServedRegion["tiles"]) {
  for (const [layer, { path }] of Object.entries(before))
    if (now[layer]?.path !== path)
      void replace(new URL(`/tiles/${layer}.pmtiles`, window.location.origin).href);
}

let known = readAreas();
const cacheIds = () => known.map((area) => area.cacheId ?? area.id);

/** A street at a closer zoom can need a font range that neither the download nor the
 * overview used. Only limit the wait where a saved map can draw without the server. */
export function glyphRequest(url: string, type?: string, preview = false) {
  if (type !== "Glyphs") return;
  if (!preview) {
    if (!known.length || !map) return;
    const bounds = map.getBounds();
    if (!known.some((area) => bounds.intersects(area.bbox))) return;
  }
  return { url: `owm-glyph://${url}` };
}

/** MapLibre waits for every glyph before drawing the whole tile. On a failed request it
 * uses local fonts. Keep the URL the service worker knows and time out the body too. */
export const readGlyph: AddProtocolAction = async ({ url }, { signal }) => {
  const response = await fetch(url.slice("owm-glyph://".length), {
    signal: withTimeout(signal, STALL_MS),
  });
  if (!response.ok) throw new Error(`map font: HTTP ${response.status}`);
  return { data: await response.arrayBuffer() };
};

/**
 * The list of areas changed, here or in another tab. A new download, also an update's
 * (updates.ts), is of the server's version. If the map reads the same one, it asks for the header
 * again: the worker then looks which areas have it. If the map reads an older one that no area has
 * any more, it moves to the new one, or nothing saved would fit it without a connection.
 */
async function areasChanged() {
  const before = cacheIds();
  known = readAreas();
  const added = cacheIds().find((id) => !before.includes(id));
  if (!map || !added) return; // renamed or deleted
  for (const path of archives) {
    const versionIn = async (id: string) =>
      (await caches.match(rangeKey(path, HEADER), { cacheName: cacheName(id) }))?.headers.get(
        "etag",
      );
    const archive = new URL(path, window.location.origin).href;
    const { etag } = await pmtilesArchive(replaced.get(archive) ?? archive).getHeader();
    const version = await versionIn(added);
    if (!etag || !version?.startsWith('"')) continue; // nothing to compare
    if (version === etag) {
      await fetch(rangeUrl(`${archive}?v=${Date.now()}`, 0, 16384), {
        headers: { range: HEADER },
        signal: withTimeout(),
      }).catch(() => {});
    } else if (!(await Promise.all(cacheIds().map(versionIn))).includes(etag))
      await replace(archive);
  }
}

if (typeof window !== "undefined") {
  setSavedTiles({
    load: () => import("./savedTiles.ts"),
    available: (url) =>
      known.length > 0 && !refreshing.has(url) && archives.includes(new URL(url).pathname),
    used(url) {
      // Even if the server still has the open header, a tile from another area
      // can be older. Reopen this source on recovery, ignoring late tiles of its predecessor.
      const archive = url.split("?")[0] as string;
      if (url === (replaced.get(archive) ?? archive) && shown.get(archive) !== null)
        show(archive, null);
    },
  });
  window.addEventListener("online", () => {
    checkAll();
    if (map) void refreshTiles(); // if the server was out of reach before
  });
  const changed = (key: string | null) => {
    if (key === areasKey) void areasChanged().catch(() => {});
  };
  window.addEventListener("owm-storage", (e) => changed((e as CustomEvent<string>).detail));
  window.addEventListener("storage", (e) => changed(e.key?.replace(/^owm:/, "") ?? null));
  navigator.serviceWorker?.addEventListener(
    "message",
    ({ data }: MessageEvent<{ archive: string; saved?: string }>) => {
      if (data.saved) void told(data.archive, data.saved).catch(() => {});
      else if (shown.has(data.archive)) void check(data.archive);
    },
  );
}

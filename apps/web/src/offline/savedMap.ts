import type { Map as MapLibreMap, VectorTileSource } from "maplibre-gl";
import { withTimeout } from "../lib/http.ts";
import { pmtilesArchive } from "../map/pmtiles.ts";
import { BASEMAP_SOURCE, SHIELD_TILES_SOURCE } from "../map/style.ts";

/**
 * The service worker (public/sw.js) opens a saved map when the server doesn't answer, or not in
 * time. While one is on screen this looks for the server, and swaps a map that has a newer
 * version there.
 */
const CHECK_EVERY_MS = 10_000;

/** The saved version (ETag) that is shown of each archive. */
const shown = new Map<string, string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

export function subscribeSavedMap(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const showsSavedMap = () => shown.size > 0;

function show(archive: string, version?: string) {
  if (version) shown.set(archive, version);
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
  const version = shown.get(archive);
  if (response?.status !== 206 || !version) return;
  if (response.headers.get("etag") === version) show(archive);
  else await replace(archive);
}

/** Where the map reads an archive now, if not at its plain address (`replace`). */
const replaced = new Map<string, string>();

/** The worker tells every tab, and also when its saved copy came too late to be used. */
async function told(archive: string, version: string) {
  const { etag } = await pmtilesArchive(replaced.get(archive) ?? archive).getHeader();
  if (etag === version) show(archive, version);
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
    await pmtilesArchive(url).getHeader();
    // MapLibre leaves a tile that is still loading as it is: wait until none is
    await new Promise<void>((resolve) => {
      instance.once("idle", () => resolve());
      instance.once("remove", () => resolve());
      instance.triggerRepaint();
    });
    if (map !== instance) return;
    for (const id of [BASEMAP_SOURCE, SHIELD_TILES_SOURCE]) {
      const source = instance.getSource<VectorTileSource>(id);
      if (source?.url?.startsWith(`pmtiles://${archive}`)) source.setUrl(`pmtiles://${url}`);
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

if (typeof window !== "undefined") {
  window.addEventListener("online", checkAll);
  navigator.serviceWorker?.addEventListener(
    "message",
    ({ data }: MessageEvent<{ archive: string; saved?: string }>) => {
      if (data.saved) void told(data.archive, data.saved).catch(() => {});
      else if (shown.has(data.archive)) void check(data.archive);
    },
  );
}

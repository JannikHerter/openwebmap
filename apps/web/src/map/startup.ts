import type { NamedTiles } from "@openwebmap/shared/served-region";
import { findTile, type RangeResponse, SharedPromiseCache, zxyToTileId } from "pmtiles";
import {
  canPrepare,
  InitialRanges,
  initialRanges,
  isBeyond,
  markGone,
  namedTiles,
  RangeSource,
  rangeUrl,
  readNamedTile,
} from "./pmtiles.ts";

type Camera = { center: [number, number]; zoom: number; pitch: number; bearing: number };
type View = Camera & {
  width: number;
  height: number;
  /** The archives whose tiles have an address each, by URL. */
  named: Record<string, NamedTiles>;
};
type Message =
  | "alive"
  | "done"
  | { gone: string }
  | { archive: string; key?: string; result?: RangeResponse; inFlight?: Set<string> };
const archives = ["basemap", "shields", "overlays"];
const url = (name: string) => `${location.origin}/tiles/${name}.pmtiles`;

let moved = false;
/** Send the same compressed bytes as a normal fetch. The worker needs its own
 * copy for directory lookups. The page consumes each range through RangeSource. */
class StartupSource extends RangeSource {
  private readonly pending = new Set<string>();

  override async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string) {
    if (moved) throw new DOMException("View changed", "AbortError");
    const key = rangeUrl(this.getKey(), offset, length);
    this.pending.add(key);
    let result: RangeResponse | undefined;
    try {
      result = await super.getBytes(offset, length, signal, etag);
      return result;
    } finally {
      this.pending.delete(key);
      postMessage({ archive: this.getKey(), key, result });
    }
  }

  /** No more ranges will follow these: the page fetches any other one itself. */
  reportInFlight() {
    postMessage({ archive: this.getKey(), inFlight: this.pending });
  }
}

/** Whether the style draws nothing of this archive yet. */
const unused = (archive: string, zoom: number) =>
  (archive === url("shields") && zoom < 6) || (archive === url("overlays") && zoom < 16);

/** The tiles in view, as far as the world and the archive's zooms go. */
function tilesIn({ center: [lon, lat], zoom, width, height }: View, maxZoom: number) {
  const z = Math.min(maxZoom, Math.floor(zoom));
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const size = 512 * 2 ** (zoom - z);
  const dx = width / (2 * size);
  const dy = height / (2 * size);
  const tiles: [z: number, x: number, y: number][] = [];
  for (let i = Math.max(0, Math.floor(x - dx)); i < Math.min(n, x + dx); i++)
    for (let j = Math.max(0, Math.floor(y - dy)); j < Math.min(n, y + dy); j++)
      tiles.push([z, i, j]);
  return tiles;
}

/** Tiles with an address each: no index in front of them. */
async function prepareNamedTiles(archive: string, named: NamedTiles, view: View) {
  if (moved || unused(archive, view.zoom) || view.zoom < named.minzoom) return;
  const addresses = tilesIn(view, named.maxzoom)
    .filter((tile) => !isBeyond(named, tile))
    .map((tile) => new URL(`${named.path}/${tile.join("/")}`, archive).href);
  postMessage({ archive, inFlight: new Set(addresses) });
  await Promise.all(
    addresses.map(async (key) => {
      // a failed download is reported to the page, which tries again
      const result = await readNamedTile(key).catch(() => null);
      if (result === undefined) postMessage({ gone: named.path });
      postMessage({ archive, key, result: result ?? undefined });
    }),
  );
}

async function prepareTiles(source: StartupSource, view: View) {
  const {
    center: [lon, lat],
    zoom,
  } = view;
  const index = new SharedPromiseCache();
  const h = await index.getHeader(source);
  if (!h.etag || lon < h.minLon || lon > h.maxLon || lat < h.minLat || lat > h.maxLat) return;
  if (unused(source.getKey(), zoom)) return;
  const downloads: Promise<unknown>[] = [];
  /** Start a tile's download as soon as its own directories are here. */
  const request = async (tile: number) => {
    let offset = h.rootDirectoryOffset;
    let length = h.rootDirectoryLength;
    // the root and at most three levels of leaves, as in PMTiles
    for (let depth = 0; depth < 4; depth++) {
      const entry = findTile(await index.getDirectory(source, offset, length, h), tile);
      if (!entry) return;
      if (entry.runLength > 0) {
        const start = h.tileDataOffset + entry.offset;
        // a failed download is reported to the page, which tries again
        downloads.push(source.getBytes(start, entry.length, undefined, h.etag).catch(() => {}));
        return;
      }
      offset = h.leafDirectoryOffset + entry.offset;
      length = entry.length;
    }
  };
  await Promise.allSettled(tilesIn(view, h.maxZoom).map((tile) => request(zxyToTileId(...tile))));
  // One slow download must not hold up ranges that aren't coming from here.
  source.reportInFlight();
  await Promise.all(downloads);
}

/** Browsers can end a worker without any event (iOS does it to hidden pages), and the map
 * would wait for its ranges forever. So the worker says it is alive until it is done, and
 * the page takes over after some silence. A slow download is no silence, and neither is a
 * busy page: its overdue checks run as one, and the waiting messages come before the next. */
const ALIVE_MS = 500;
const CHECK_MS = 1000;
const SILENT_CHECKS = 3;

let active: Worker | undefined;
let watch: ReturnType<typeof setInterval> | undefined;
export function movedInitialView() {
  active?.postMessage("moved");
}

export function stopInitialTiles() {
  clearInterval(watch);
  active?.terminate();
  active = undefined;
  for (const ranges of initialRanges.values()) ranges.finish();
  initialRanges.clear();
}

/** Start this same module in a worker as soon as it arrives. Starting a worker
 * later can wait behind all of WebGL setup in Chromium. Wait for the app's
 * scripts before asking for any data, so search keeps its bandwidth. */
function launch() {
  const [nav] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (
    location.search ||
    innerWidth >= 768 ||
    !canPrepare() ||
    innerHeight > 1024 ||
    nav?.type === "reload"
  )
    return;
  try {
    active = new Worker(import.meta.url, { type: "module" });
  } catch {
    return;
  }
  const worker = active;
  worker.onerror = stopInitialTiles;
  worker.onmessageerror = stopInitialTiles;
  let silent = 0;
  watch = setInterval(() => {
    if (++silent === SILENT_CHECKS) stopInitialTiles();
  }, CHECK_MS);
  worker.onmessage = ({ data }: MessageEvent<Message>) => {
    silent = 0;
    if (data === "alive") return;
    if (data === "done") return clearInterval(watch);
    if ("gone" in data) return markGone(data.gone);
    const ranges = initialRanges.get(data.archive);
    if (data.key) ranges?.put(data.key, data.result);
    else ranges?.finish(data.inFlight);
  };
}

export function startInitialTiles(view: Camera) {
  if (!active || view.pitch || view.bearing || view.zoom < 5) return stopInitialTiles();
  const named: View["named"] = {};
  for (const archive of archives.map(url)) {
    initialRanges.set(archive, new InitialRanges());
    const tiles = namedTiles(archive);
    if (tiles) named[archive] = tiles;
  }
  active.postMessage({ ...view, width: innerWidth, height: innerHeight, named });
  // Only the default overview has predictable labels. Its four z5 tiles
  // include extended Latin on non-Arabic maps. At [8.6, 51.3], z5.6 the
  // east and south tile boundaries are 182.8 and 255.8 CSS pixels away.
  if (!location.hash) {
    const ranges = ["0-255"];
    if (innerWidth >= 366 && innerHeight >= 512 && document.documentElement.lang !== "ar")
      ranges.push("256-511");
    for (const range of ranges) {
      const link = document.createElement("link");
      link.rel = "preload";
      link.as = "fetch";
      link.crossOrigin = "anonymous";
      link.fetchPriority = "low";
      link.href = `/map-assets/fonts/Noto%20Sans%20Medium/${range}.pbf`;
      document.head.append(link);
    }
  }
}

/**
 * The app's page names MapLibre's files without loading them (`parallelDownloads` in
 * vite.config.ts). Starts their downloads, behind the app's own files.
 */
function preloadMapLibre() {
  for (const held of document.querySelectorAll('link[rel="owm-modulepreload"]')) {
    const link = held.cloneNode() as HTMLLinkElement;
    link.rel = "modulepreload";
    held.replaceWith(link);
  }
}

if (typeof document !== "undefined") {
  if (document.documentElement.hasAttribute("data-app")) {
    launch();
    preloadMapLibre();
  }
} else if (typeof self !== "undefined") {
  postMessage("alive");
  setInterval(() => postMessage("alive"), ALIVE_MS);
  self.onmessage = async ({ data }: MessageEvent<View>) => {
    const sources = archives
      .map(url)
      .filter((archive) => !data.named[archive])
      .map((archive) => new StartupSource(archive));
    self.onmessage = () => {
      moved = true;
      for (const source of sources) source.reportInFlight();
    };
    await Promise.allSettled([
      ...sources.map((source) =>
        prepareTiles(source, data).finally(() => postMessage({ archive: source.getKey() })),
      ),
      ...Object.entries(data.named).map(([archive, tiles]) =>
        prepareNamedTiles(archive, tiles, data).finally(() => postMessage({ archive })),
      ),
    ]);
    postMessage("done");
    self.close();
  };
}

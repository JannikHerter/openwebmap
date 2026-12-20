import { PMTiles, type RangeResponse } from "pmtiles";
import { canPrepare, InitialRanges, initialRanges, RangeSource, rangeUrl } from "./pmtiles.ts";

type Camera = { center: [number, number]; zoom: number; pitch: number; bearing: number };
type View = Camera & { width: number; height: number };
type Message = { archive: string; key?: string; result?: RangeResponse; inFlight?: Set<string> };
const archives = ["basemap", "shields", "overlays"];
const url = (name: string) => `${location.origin}/tiles/${name}.pmtiles`;

let moved = false;
/** Send the same compressed bytes as a normal fetch. The worker needs its own
 * copy for directory lookups. The page consumes each range through RangeSource. */
class StartupSource extends RangeSource {
  readonly pending = new Set<string>();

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
}

async function prepareTiles(
  source: StartupSource,
  { center: [lon, lat], zoom, width, height }: View,
) {
  // Leave tile decompression to the normal map path. PMTiles still decodes the index here.
  const archive = new PMTiles(source, undefined, async (data) => data);
  const h = await archive.getHeader();
  if (!h.etag || lon < h.minLon || lon > h.maxLon || lat < h.minLat || lat > h.maxLat) return;
  if (
    (source.getKey() === url("shields") && zoom < 6) ||
    (source.getKey() === url("overlays") && zoom < 16)
  )
    return;
  const z = Math.min(h.maxZoom, Math.floor(zoom));
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const size = 512 * 2 ** (zoom - z);
  const dx = width / (2 * size);
  const dy = height / (2 * size);
  const pending = [];
  for (let i = Math.floor(x - dx); i < x + dx; i++) {
    for (let j = Math.floor(y - dy); j < y + dy; j++) {
      pending.push(archive.getZxyAttempt(z, i, j));
    }
  }
  await Promise.allSettled(pending);
}

let active: Worker | undefined;
export function movedInitialView() {
  active?.postMessage("moved");
}

export function stopInitialTiles() {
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
  // Only watch for a worker that fails to start. A slow transfer can take much longer.
  const timeout = setTimeout(stopInitialTiles, 8000);
  worker.onmessage = ({ data }: MessageEvent<Message | "ready">) => {
    if (data === "ready") return clearTimeout(timeout);
    const ranges = initialRanges.get(data.archive);
    if (data.key) ranges?.put(data.key, data.result);
    else ranges?.finish(data.inFlight);
  };
}

export function startInitialTiles(view: Camera) {
  if (!active || view.pitch || view.bearing || view.zoom < 5) return stopInitialTiles();
  for (const name of archives) initialRanges.set(url(name), new InitialRanges());
  active.postMessage({ ...view, width: innerWidth, height: innerHeight });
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

if (typeof document !== "undefined") {
  if (document.documentElement.hasAttribute("data-app")) launch();
} else if (typeof self !== "undefined") {
  postMessage("ready");
  self.onmessage = async ({ data }: MessageEvent<View>) => {
    const sources = archives.map((name) => new StartupSource(url(name)));
    self.onmessage = () => {
      moved = true;
      for (const source of sources)
        postMessage({ archive: source.getKey(), inFlight: source.pending });
    };
    await Promise.allSettled(
      sources.map((source) =>
        prepareTiles(source, data).finally(() => postMessage({ archive: source.getKey() })),
      ),
    );
    self.close();
  };
}

import mlcontour from "maplibre-contour";
import type { AddProtocolAction, addProtocol } from "maplibre-gl";

type Bytes = ArrayBuffer | Uint8Array<ArrayBuffer>;
type Reader = (url: string, abort: AbortController) => Promise<Bytes>;

/** The same tile generator in a worker and in the page fallback. */
function contourSource(terrain: Reader, cacheSize: number) {
  const pattern = `pmtiles://${location.origin}/tiles/terrain.pmtiles/{z}/{x}/{y}`;
  const options = { encoding: "terrarium" as const, maxzoom: 12, timeoutMs: 15_000 };
  // Run here. The library's own worker can only fetch regular URLs.
  const source = new mlcontour.DemSource({ url: pattern, worker: false, ...options });
  source.manager = new mlcontour.LocalDemManager({
    demUrlPattern: pattern,
    cacheSize,
    ...options,
    getTile: async (url, abort) => ({
      data: new Blob([await terrain(url, abort)], { type: "image/webp" }),
    }),
  });
  return {
    id: source.contourProtocolId,
    read: async (url: string, abort: AbortController) =>
      (await source.contourProtocolV4({ url }, abort)).data,
    template: source.contourProtocolUrl({
      // Minor and index contours, in metres per zoom. On flat land the terrain archive is exact
      // only next to multiples of 5 m (apps/tiles/src/terrain.rs): other lines need new tiles.
      thresholds: { 11: [50, 250], 12: [20, 100], 13: [10, 50], 14: [5, 25], 15: [5, 25] },
      elevationKey: "ele",
      levelKey: "level",
      contourLayer: "contours",
      overzoom: 1,
    }),
  };
}

// Each request gets a port for its reply and cancellation. The page asks for vector
// tiles, workers ask for terrain. Both readers give out a copy that can be transferred.
function request(
  peer: { postMessage(url: string, options: StructuredSerializeOptions): void },
  url: string,
  signal: AbortSignal,
) {
  return new Promise<Bytes>((resolve, reject) => {
    signal.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    const cancel = () => {
      port1.postMessage(null);
      port1.close();
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    port1.onmessage = ({ data }: MessageEvent<Bytes | string>) => {
      signal.removeEventListener("abort", cancel);
      port1.close();
      if (typeof data === "string") reject(new Error(data));
      else resolve(data);
    };
    peer.postMessage(url, { transfer: [port2] });
  });
}

async function reply(
  { data, ports: [port] }: MessageEvent<string>,
  read: Reader,
  stopped?: AbortSignal,
) {
  if (!port) return;
  const abort = new AbortController();
  const cancel = () => abort.abort();
  port.onmessage = cancel;
  stopped?.addEventListener("abort", cancel, { once: true });
  try {
    const bytes = await read(data, abort);
    port.postMessage(bytes, [bytes instanceof ArrayBuffer ? bytes : bytes.buffer]);
  } catch (error) {
    port.postMessage(String(error));
  } finally {
    stopped?.removeEventListener("abort", cancel);
    port.close();
  }
}

if (typeof window === "undefined" && typeof self !== "undefined") {
  if (
    typeof createImageBitmap === "function" &&
    typeof OffscreenCanvas !== "undefined" &&
    new OffscreenCanvas(1, 1).getContext("2d")
  ) {
    // At most two workers, each decoded DEM costs 1 MiB.
    const source = contourSource((url, abort) => request(self, url, abort.signal), 50);
    self.onmessage = (event) => reply(event, source.read);
  } else {
    self.postMessage(null);
  }
}

function startWorkers(terrain: Reader, count: number) {
  if (!globalThis.Worker || !globalThis.MessageChannel || !AbortSignal.any) return;
  const workers: Worker[] = [];
  const stopped = new AbortController();
  // A blocked worker or missing canvas support must also release in-flight
  // requests. Retry those still needed by the map with the page's generator.
  function stop() {
    stopped.abort();
    for (const worker of workers) worker.terminate();
  }
  try {
    for (let i = 0; i < count; i++) {
      // Load this same lazy chunk from the app cache, including on an offline page.
      const worker = new Worker(import.meta.url, { type: "module", name: "owm-contours" });
      workers.push(worker);
      worker.onerror = stop;
      worker.onmessage = (event) => {
        if (event.data === null) stop();
        else void reply(event, terrain, stopped.signal);
      };
    }
  } catch {
    stop();
    return;
  }
  return { workers, stop, signal: stopped.signal };
}

export function registerContours(
  register: typeof addProtocol,
  pmtiles: AddProtocolAction,
  count: number,
) {
  const terrain: Reader = async (url, abort) => {
    // Share hillshade reads and archive changes across all workers on the page.
    const { data } = await pmtiles({ url, type: "arrayBuffer" }, abort);
    if (!(data instanceof Uint8Array && data.buffer instanceof ArrayBuffer && data.byteLength))
      throw new Error(`no terrain tile ${url}`);
    return data as Uint8Array<ArrayBuffer>;
  };
  const source = contourSource(terrain, 100);
  const start = () => startWorkers(terrain, Math.min(2, count));
  let pool = start();
  function restart() {
    pool?.stop();
    pool = start();
  }
  register(source.id, async ({ url }, abort) => {
    // dem-contour://z/x/y. Keep a column with its cached tiles on pans and revisits.
    const column = Number(url.split("/")[3]);
    while (pool && !pool.signal.aborted) {
      const { workers, signal } = pool;
      const worker = workers[column % workers.length];
      if (!worker) break;
      try {
        return { data: await request(worker, url, AbortSignal.any([abort.signal, signal])) };
      } catch (error) {
        // The map may still need the tile after a restart.
        if (!signal.aborted || abort.signal.aborted) throw error;
      }
    }
    abort.signal.throwIfAborted();
    return { data: await source.read(url, abort) };
  });
  return { template: source.template, restart };
}

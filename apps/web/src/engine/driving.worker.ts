import { EngineHost, type PackFile } from "./host.ts";
import { readRange } from "./read.ts";

/**
 * Driving times on this device, in a thread of their own: a list takes 0.1 to 1 s of computing on
 * a phone, which the map must not feel. See `driving.ts`, which starts it.
 */

/** What the files' manifest says (`route-build` writes it). The module lies next to the data it can read. */
interface Manifest {
  graph: PackFile;
  "hierarchy.car": PackFile;
  /** `route.wasm` without this */
  module?: string;
  /** Closed roads and speeds of now, for this release. Loaded whole: it says nothing about a trip. */
  live?: string;
}

/** Coordinates; without them, that the question of this number isn't wanted any more. */
export type ToWorker = { id: number; from?: [number, number]; to?: [number, number][] };
/** Seconds, null where no road leads. */
export type FromWorker = { id: number } & ({ times: (number | null)[] } | { error: string });

/** Unpacked blocks kept in memory: enough for a town and its surroundings. */
const STORE = 24 << 20;
/** The live file is made anew all the time. It counts for ten minutes. */
const LIVE_MS = 2 * 60_000;

/** the manifest's URL */
const manifest = new URL(self.name, self.location.href);
const running = new Map<number, AbortController>();
let engine: Promise<{ host: EngineHost; live: URL | undefined }> | undefined;
let liveAt = Number.NEGATIVE_INFINITY;
let refreshing: Promise<void> | undefined;

async function get(url: URL, init?: RequestInit) {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function open() {
  const files = (await (await get(manifest)).json()) as Manifest;
  const code = await get(new URL(files.module ?? "route.wasm", manifest));
  const module = await WebAssembly.compile(await code.arrayBuffer());
  const host = await EngineHost.load(module, readRange, STORE);
  for (const name of ["graph", "hierarchy.car"] as const)
    host.dataset(name, [{ ...files[name], url: new URL(files[name].url, manifest).href }]);
  return { host, live: files.live ? new URL(files.live, manifest) : undefined };
}

/** Everyday times are better than none: without the live file it goes on. */
async function loadLive(host: EngineHost, url: URL) {
  try {
    const file = await (await get(url, { cache: "no-cache" })).arrayBuffer();
    await host.ask("route.live", new Uint8Array(file));
  } catch {}
}

/** Questions that come while it loads wait for the same file. */
function refreshLive(host: EngineHost, url: URL) {
  if (performance.now() - liveAt >= LIVE_MS) {
    liveAt = performance.now();
    refreshing = loadLive(host, url);
  }
  return refreshing;
}

async function ask(id: number, from: [number, number], to: [number, number][]) {
  const controller = new AbortController();
  running.set(id, controller);
  try {
    engine ??= open();
    const { host, live } = await engine.catch((error) => {
      engine = undefined; // the next question tries again
      throw error;
    });
    if (live) await refreshLive(host, live);
    // (one place alone would be answered with its route)
    const places = to.length === 1 ? [...to, ...to] : to;
    const question = JSON.stringify({ from, to: places.flat(), now: Date.now() });
    const { answer } = await host.ask(
      "route",
      new TextEncoder().encode(question),
      controller.signal,
    );
    const { times, error } = JSON.parse(new TextDecoder().decode(answer)) as {
      times?: ({ time: number } | null)[];
      error?: string;
    };
    if (!times) throw new Error(error);
    return to.map((_, i) => times[i]?.time ?? null);
  } finally {
    running.delete(id);
  }
}

self.onmessage = async ({ data: { id, from, to } }: MessageEvent<ToWorker>) => {
  if (!from || !to) return running.get(id)?.abort();
  const answer: FromWorker = await ask(id, from, to).then(
    (times) => ({ id, times }),
    (error) => ({ id, error: String(error) }),
  );
  self.postMessage(answer);
};

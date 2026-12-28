import { EngineHost } from "./host.ts";
import { readRange } from "./read.ts";
import { get, readRelease } from "./release.ts";
import routeUrl from "./route.wasm?url";

/**
 * Driving times on this device, in a thread of their own: a list takes 0.1 to 1 s of computing on
 * a phone, which the map must not feel. See `driving.ts`, which starts it.
 */

/** Coordinates; without them, that the question of this number isn't wanted any more. */
export type ToWorker = { id: number; from?: [number, number]; to?: [number, number][] };
/** Seconds, null where no road leads. */
export type FromWorker = { id: number } & ({ times: (number | null)[] } | { error: string });

/** Unpacked blocks kept in memory: enough for a town and its surroundings. */
const STORE = 24 << 20;
/** The live file is made anew all the time. It counts for ten minutes. */
const LIVE_MS = 2 * 60_000;

/** the URL that says which release is in service */
const current = new URL(self.name, self.location.href);
const running = new Map<number, AbortController>();
let engine: Promise<{ host: EngineHost; live: URL | undefined }> | undefined;
let liveAt = Number.NEGATIVE_INFINITY;
let refreshing: Promise<void> | undefined;

async function open() {
  const [release, code] = await Promise.all([
    readRelease(current, ["graph", "hierarchy.car"]),
    get(new URL(routeUrl, self.location.href)),
  ]);
  const module = await WebAssembly.compile(await code.arrayBuffer());
  const host = await EngineHost.load(module, readRange, STORE);
  for (const [name, packs] of release.datasets) host.dataset(name, packs);
  return { host, live: release.live };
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
  engine ??= open();
  const asked = engine;
  let opened = false;
  try {
    const { host, live } = await asked;
    opened = true;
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
  } catch (error) {
    // The next question begins with the release that is in service then: the server keeps the files of
    // one that isn't any more for a day.
    if (engine === asked && !(opened && controller.signal.aborted)) {
      engine = undefined;
      liveAt = Number.NEGATIVE_INFINITY;
    }
    throw error;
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

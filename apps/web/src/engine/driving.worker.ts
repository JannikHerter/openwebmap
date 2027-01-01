import type { EngineHost } from "./host.ts";
import { openedEngine } from "./open.ts";
import { answerQuestions } from "./questions.ts";
import { get } from "./release.ts";
import routeUrl from "./route.wasm?url";

/**
 * Driving times on this device, in a thread of their own: a list takes 0.1 to 1 s of computing on
 * a phone, which the map must not feel. See `driving.ts`, which starts it.
 */

export type Question = { from: [number, number]; to: [number, number][] };
/** Seconds, null where no road leads. */
export type Times = (number | null)[];

/** Unpacked blocks kept in memory: enough for a town and its surroundings. */
const STORE = 24 << 20;
/** The live file is made anew all the time. It counts for ten minutes. */
const LIVE_MS = 2 * 60_000;
/** Longer than that no question waits for it. */
const LIVE_PATIENCE_MS = 10_000;

const withEngine = openedEngine(routeUrl, ["graph", "hierarchy.car"], STORE);
/** when an engine got its live file, and whether it has it already */
const refreshed = new WeakMap<EngineHost, { at: number; done: Promise<void> }>();

/** Everyday times are better than none: without the live file it goes on. */
async function loadLive(host: EngineHost, url: URL) {
  try {
    const signal = AbortSignal.timeout(LIVE_PATIENCE_MS);
    const file = await (await get(url, { cache: "no-cache", signal })).arrayBuffer();
    await host.ask("route.live", new Uint8Array(file));
  } catch {}
}

/** Questions that come while it loads wait for the same file. */
function refreshLive(host: EngineHost, url: URL) {
  let last = refreshed.get(host);
  if (!last || performance.now() - last.at >= LIVE_MS) {
    last = { at: performance.now(), done: loadLive(host, url) };
    refreshed.set(host, last);
  }
  return last.done;
}

answerQuestions<Question, Times>(({ from, to }, signal) =>
  withEngine(signal, async ({ host, live }) => {
    if (live) await refreshLive(host, live);
    // (one place alone would be answered with its route)
    const places = to.length === 1 ? [...to, ...to] : to;
    const question = JSON.stringify({ from, to: places.flat(), now: Date.now() });
    const { answer } = await host.ask("route", new TextEncoder().encode(question), signal);
    const { times, error } = JSON.parse(new TextDecoder().decode(answer)) as {
      times?: ({ time: number } | null)[];
      error?: string;
    };
    if (!times) throw new Error(error);
    return to.map((_, i) => times[i]?.time ?? null);
  }),
);

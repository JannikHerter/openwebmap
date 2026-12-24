import { EngineHost } from "./host.ts";
import { readRange } from "./read.ts";

/**
 * The search in a thread of its own: an answer takes 20 to 100 ms of computing on a phone, which
 * the map and the text field must not feel. See `search.ts`, which starts it.
 */

/** What the files' manifest says. The module lies next to the data that it can read. */
interface Manifest {
  module: string;
  pack: { url: string; len: number; root: number };
}

/** A question (`/api?q=…`), or that the question of this number isn't wanted any more. */
export type ToWorker = { id: number; request: string } | { id: number; cancel: true };
export type FromWorker =
  | { id: number; status: number; body: Uint8Array<ArrayBuffer>; bytes: number; trips: number }
  | { id: number; error: string };

/** Unpacked blocks kept in memory: enough for the searches in a town. */
const STORE = 24 << 20;

/** the manifest's URL */
const manifest = new URL(self.name, self.location.href);
const running = new Map<number, AbortController>();
let engine: Promise<EngineHost> | undefined;

async function open(): Promise<EngineHost> {
  const response = await fetch(manifest);
  if (!response.ok) throw new Error(`${manifest}: HTTP ${response.status}`);
  const { module, pack } = (await response.json()) as Manifest;
  const code = await fetch(new URL(module, manifest));
  if (!code.ok) throw new Error(`${module}: HTTP ${code.status}`);
  const compiled = await WebAssembly.compileStreaming(code);
  const host = await EngineHost.load(compiled, readRange, STORE);
  host.dataset("search", [{ ...pack, url: new URL(pack.url, manifest).href }]);
  return host;
}

async function ask(id: number, request: string): Promise<FromWorker> {
  const controller = new AbortController();
  running.set(id, controller);
  try {
    engine ??= open();
    const host = await engine.catch((error) => {
      engine = undefined; // the next question tries again
      throw error;
    });
    const { answer, cost } = await host.ask(
      "search",
      new TextEncoder().encode(request),
      controller.signal,
    );
    const status = new DataView(answer.buffer, answer.byteOffset).getUint16(0, true);
    return { id, status, body: answer.slice(2), bytes: cost.bytes, trips: cost.roundTrips };
  } catch (error) {
    return { id, error: String(error) };
  } finally {
    running.delete(id);
  }
}

self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  if ("cancel" in data) return running.get(data.id)?.abort();
  const answer = await ask(data.id, data.request);
  if ("body" in answer) self.postMessage(answer, { transfer: [answer.body.buffer] });
  else self.postMessage(answer);
};

import { openedEngine } from "./open.ts";
import { answerQuestions } from "./questions.ts";
import searchUrl from "./search.wasm?url";

/**
 * The search in a thread of its own: an answer takes 20 to 100 ms of computing on a phone, which
 * the map and the text field must not feel. See `deviceSearch.ts`, which starts it.
 */

export type Answer = { status: number; body: Uint8Array<ArrayBuffer> };

/** Unpacked blocks kept in memory: enough for the searches in a town. */
const STORE = 24 << 20;

const withEngine = openedEngine(searchUrl, ["search"], STORE);

answerQuestions<string, Answer>((request, signal) =>
  withEngine(signal, async ({ host }) => {
    const { answer } = await host.ask("search", new TextEncoder().encode(request), signal);
    // (engine/crates/owm-ffi/src/engine.rs, `Search`)
    const status = new DataView(answer.buffer, answer.byteOffset).getUint16(0, true);
    return { status, body: answer.slice(2) };
  }),
);

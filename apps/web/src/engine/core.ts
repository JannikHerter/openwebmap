import coreUrl from "./core.wasm?url";
import { Reader } from "./wire.ts";

/**
 * The logic the apps share, in Rust (engine/crates/owm-core): pure functions that take a
 * request and give an answer at once. Compiled to WebAssembly, 20 kB, and loaded by the first view
 * that needs it.
 */
interface Exports {
  memory: WebAssembly.Memory;
  owm_alloc(length: number): number;
  owm_dealloc(at: number, length: number): void;
  owm_call(kind: number, kindLength: number, request: number, length: number, out: number): number;
}

export interface Core {
  /** `kind`: the function, as `call` in engine/crates/owm-ffi/src/call.rs names it. */
  call(kind: string, request: Uint8Array): Reader;
}

const utf8 = new TextEncoder();
/** A download that takes longer won't come: whoever waits for it goes on without. */
const LOAD_MS = 20_000;
let loading: Promise<Core> | undefined;
let loaded: Core | undefined;

/** Undefined until `loadCore` has finished. */
export const loadedCore = () => loaded;

/** Rejects when it can't be downloaded; the next call tries again. */
export function loadCore(): Promise<Core> {
  loading ??= load().then(
    (core) => {
      loaded = core;
      return core;
    },
    (error) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

async function load(): Promise<Core> {
  const response = await fetch(coreUrl, { signal: AbortSignal.timeout(LOAD_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
  const wasm = instance.exports as unknown as Exports;

  /** Calls with a copy of the bytes in the module's memory. */
  function having<T>(bytes: Uint8Array, call: (at: number, length: number) => T): T {
    const at = wasm.owm_alloc(bytes.length);
    if (!at) throw new Error("no memory left for the shared code");
    new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
    const result = call(at, bytes.length);
    wasm.owm_dealloc(at, bytes.length);
    return result;
  }

  return {
    call(kind, request) {
      try {
        return having(utf8.encode(kind), (kind, kindLength) =>
          having(request, (at, length) =>
            // where the answer is: two numbers
            having(new Uint8Array(8), (out) => {
              if (!wasm.owm_call(kind, kindLength, at, length, out))
                throw new Error("the shared code doesn't understand the request");
              const [answer = 0, size = 0] = new Uint32Array(wasm.memory.buffer, out, 2);
              const bytes = new Uint8Array(wasm.memory.buffer, answer, size).slice();
              wasm.owm_dealloc(answer, size);
              return new Reader(bytes);
            }),
          ),
        );
      } catch (error) {
        // A panic leaves its memory as it was: start over with a fresh one.
        loading = undefined;
        loaded = undefined;
        throw error;
      }
    },
  };
}

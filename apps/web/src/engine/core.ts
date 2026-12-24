import coreUrl from "./core.wasm?url";
import navUrl from "./nav.wasm?url";
import { Reader } from "./wire.ts";

/**
 * The logic the apps share, in Rust (engine/crates/owm-core), compiled to WebAssembly: one module
 * per area, each about 20 kB, loaded by the first view that needs it. A module answers at once.
 */
interface Exports {
  memory: WebAssembly.Memory;
  owm_alloc(length: number): number;
  owm_dealloc(at: number, length: number): void;
  owm_call(kind: number, kindLength: number, request: number, length: number, out: number): number;
  owm_keep(kind: number, kindLength: number, request: number, length: number): number;
  owm_ask(handle: number, request: number, length: number, out: number): number;
  owm_drop(handle: number): void;
}

/** `kind`: as `call` and `keep` in engine/crates/owm-ffi/src name it. */
export interface Core {
  /** A pure function. */
  call(kind: string, request: Uint8Array): Reader;
  /** Something that stays in the module until it is dropped. */
  keep(kind: string, request: Uint8Array): Kept;
}

export interface Kept {
  ask(request: Uint8Array): Reader;
  drop(): void;
}

const utf8 = new TextEncoder();

class Module {
  /** Undefined until `load` has finished. */
  loaded: Core | undefined;
  private loading: Promise<Core> | undefined;
  private readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  /** Rejects when it can't be downloaded; the next call tries again. */
  load(): Promise<Core> {
    this.loading ??= this.start().then(
      (core) => {
        this.loaded = core;
        return core;
      },
      (error) => {
        this.loading = undefined;
        throw error;
      },
    );
    return this.loading;
  }

  private async start(): Promise<Core> {
    const response = await fetch(this.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
    const wasm = instance.exports as unknown as Exports;

    /** Calls with a copy of the bytes in the module's memory. */
    function having<T>(bytes: Uint8Array, call: (at: number, length: number) => T): T {
      const at = wasm.owm_alloc(bytes.length);
      new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
      const result = call(at, bytes.length);
      wasm.owm_dealloc(at, bytes.length);
      return result;
    }

    const misunderstood = () => new Error("the shared code doesn't understand the request");

    /** The answer that a call writes the place of: two numbers. */
    const answerOf = (call: (out: number) => number): Reader =>
      having(new Uint8Array(8), (out) => {
        if (!call(out)) throw misunderstood();
        const [answer = 0, size = 0] = new Uint32Array(wasm.memory.buffer, out, 2);
        const bytes = new Uint8Array(wasm.memory.buffer, answer, size).slice();
        wasm.owm_dealloc(answer, size);
        return new Reader(bytes);
      });

    const guarded = <T>(run: () => T): T => {
      try {
        return run();
      } catch (error) {
        // A panic leaves its memory as it was: start over with a fresh one.
        this.loading = undefined;
        this.loaded = undefined;
        throw error;
      }
    };

    const core: Core = {
      call: (kind, request) =>
        guarded(() =>
          having(utf8.encode(kind), (kind, kindLength) =>
            having(request, (at, length) =>
              answerOf((out) => wasm.owm_call(kind, kindLength, at, length, out)),
            ),
          ),
        ),
      keep: (kind, request) =>
        guarded(() => {
          const handle = having(utf8.encode(kind), (kind, kindLength) =>
            having(request, (at, length) => wasm.owm_keep(kind, kindLength, at, length)),
          );
          if (!handle) throw misunderstood();
          return {
            ask: (request) =>
              guarded(() =>
                having(request, (at, length) =>
                  answerOf((out) => wasm.owm_ask(handle, at, length, out)),
                ),
              ),
            // (after a panic the module is gone, and what it kept with it)
            drop: () => {
              if (this.loaded === core) wasm.owm_drop(handle);
            },
          };
        }),
    };
    return core;
  }
}

const core = new Module(coreUrl);
/** Opening hours and other pure functions. */
export const loadCore = () => core.load();
/** Undefined until `loadCore` has finished. */
export const loadedCore = () => core.loaded;

const nav = new Module(navUrl);
/** A trip being driven. */
export const loadNav = () => nav.load();
/** Undefined until `loadNav` has finished. */
export const loadedNav = () => nav.loaded;

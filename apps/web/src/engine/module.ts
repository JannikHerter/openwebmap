import { Reader } from "./wire.ts";

/**
 * The logic the apps share, in Rust (engine/crates/owm-core), compiled to WebAssembly: one module
 * per area, each about 10 to 20 kB, loaded by the first view that needs it. A module answers at once.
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
const NO_NAME = new Uint8Array(0);
/** A download that takes longer won't come: whoever waits for it goes on without. */
const LOAD_MS = 20_000;

export class Module {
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
    const response = await fetch(this.url, { signal: AbortSignal.timeout(LOAD_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return this.open(await response.arrayBuffer());
  }

  /** From its bytes (a script reads them from the disk). */
  async open(module: BufferSource): Promise<Core> {
    const { instance } = await WebAssembly.instantiate(module, {});
    const wasm = instance.exports as unknown as Exports;

    /** The names of the questions as bytes. */
    const kinds = new Map<string, Uint8Array>();
    const nameOf = (kind: string) => {
      const name = kinds.get(kind) ?? utf8.encode(kind);
      kinds.set(kind, name);
      return name;
    };

    let bytes = new Uint8Array(wasm.memory.buffer);
    let view = new DataView(wasm.memory.buffer);
    /** After a call: memory that grew is a new buffer, and the old one is empty. */
    const look = () => {
      if (bytes.length) return;
      bytes = new Uint8Array(wasm.memory.buffer);
      view = new DataView(wasm.memory.buffer);
    };

    /**
     * Calls with one piece of memory for all: where the answer is to be written (two numbers, at `desk`),
     * the question's name, the request. Nothing is kept for the next call: a module of pure functions
     * (engine/crates/owm-ffi/src/arena.rs) starts over when all is given back.
     */
    const send = <T>(
      name: Uint8Array,
      request: Uint8Array,
      call: (desk: number, at: number) => T,
    ): T => {
      const at = 8 + name.length;
      const length = at + request.length;
      const desk = wasm.owm_alloc(length);
      if (!desk) throw new Error("no memory left for the shared code");
      look();
      bytes.set(name, desk + 8);
      bytes.set(request, desk + at);
      const result = call(desk, desk + at);
      wasm.owm_dealloc(desk, length);
      return result;
    };

    const understood = <T>(answer: T | undefined): T => {
      if (!answer) throw new Error("the shared code doesn't understand the request");
      return answer;
    };

    /** (A question it doesn't understand throws only after its memory is given back: whoever still has
     * this module can go on with it.) */
    const answer = (done: number, desk: number): Reader | undefined => {
      if (!done) return undefined;
      look();
      const at = view.getUint32(desk, true);
      const size = view.getUint32(desk + 4, true);
      const copy = wasm.memory.buffer.slice(at, at + size);
      wasm.owm_dealloc(at, size);
      return new Reader(new DataView(copy));
    };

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
        guarded(() => {
          const name = nameOf(kind);
          return understood(
            send(name, request, (desk, at) =>
              answer(wasm.owm_call(desk + 8, name.length, at, request.length, desk), desk),
            ),
          );
        }),
      keep: (kind, request) =>
        guarded(() => {
          const name = nameOf(kind);
          const handle = understood(
            send(name, request, (desk, at) =>
              wasm.owm_keep(desk + 8, name.length, at, request.length),
            ),
          );
          return {
            ask: (request) =>
              guarded(() =>
                understood(
                  send(NO_NAME, request, (desk, at) =>
                    answer(wasm.owm_ask(handle, at, request.length, desk), desk),
                  ),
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

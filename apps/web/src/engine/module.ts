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
}

export interface Core {
  /** `kind`: the function, as `call` in engine/crates/owm-ffi/src/call.rs names it. */
  call(kind: string, request: Uint8Array): Reader;
}

const utf8 = new TextEncoder();
/** A download that takes longer won't come: whoever waits for it goes on without. */
const LOAD_MS = 20_000;

export class Module {
  /** Undefined until `load` has finished. */
  loaded: Core | undefined;
  private loading: Promise<Core> | undefined;
  /** The download, until it is opened. */
  private file: Promise<ArrayBuffer> | undefined;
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

  /**
   * Only downloads it, for a `load` that comes soon: opening it takes the page's time, and holds up
   * what is about to be shown.
   */
  prepare() {
    if (!this.loading) this.download().catch(() => {});
  }

  private async start(): Promise<Core> {
    const file = await this.download();
    this.file = undefined;
    return this.open(file);
  }

  private download(): Promise<ArrayBuffer> {
    const get = async () => {
      const response = await fetch(this.url, { signal: AbortSignal.timeout(LOAD_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    };
    this.file ??= get().catch((error) => {
      this.file = undefined;
      throw error;
    });
    return this.file;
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

    return {
      call: (kind, request) => {
        try {
          const name = nameOf(kind);
          // One piece of memory for all: where the answer is (two numbers), the name, the request. None is
          // kept for the next call: engine/crates/owm-ffi/src/arena.rs starts over when all is given back.
          const at = 8 + name.length;
          const length = at + request.length;
          const desk = wasm.owm_alloc(length);
          if (!desk) throw new Error("no memory left for the shared code");
          look();
          bytes.set(name, desk + 8);
          bytes.set(request, desk + at);
          if (!wasm.owm_call(desk + 8, name.length, desk + at, request.length, desk)) {
            // (whoever still has this module can go on with it)
            wasm.owm_dealloc(desk, length);
            throw new Error("the shared code doesn't understand the request");
          }
          look();
          const answer = view.getUint32(desk, true);
          const size = view.getUint32(desk + 4, true);
          const copy = wasm.memory.buffer.slice(answer, answer + size);
          wasm.owm_dealloc(answer, size);
          wasm.owm_dealloc(desk, length);
          return new Reader(new DataView(copy));
        } catch (error) {
          // A panic leaves its memory as it was: start over with a fresh one.
          this.loading = undefined;
          this.loaded = undefined;
          throw error;
        }
      },
    };
  }
}

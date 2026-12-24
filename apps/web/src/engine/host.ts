/**
 * Runs the engine (engine/crates/owm-ffi, Rust compiled to WebAssembly): search and the like on
 * this device, from static files read by byte range. The engine never loads anything itself. It
 * says which ranges it misses; this host loads them all at once, hands them over and asks again.
 */

import { type ByteRange, without } from "./ranges.ts";

/** A file of the engine's data, as the manifest describes it. */
export interface PackFile {
  url: string;
  /** its length in bytes */
  len: number;
  /** where its table of contents starts */
  root: number;
}

export type ReadRange = (
  url: string,
  offset: number,
  length: number,
  signal: AbortSignal,
) => Promise<Uint8Array>;

/** What a question loaded itself: not what was on its way already, for another one. */
export interface Cost {
  roundTrips: number;
  requests: number;
  bytes: number;
}

interface Exports {
  memory: WebAssembly.Memory;
  owm_alloc(length: number): number;
  owm_dealloc(at: number, length: number): void;
  owm_engine(budget: number): number;
  owm_open(engine: number, length: bigint, root: bigint): number;
  owm_dataset(
    engine: number,
    name: number,
    nameLength: number,
    packs: number,
    length: number,
  ): void;
  owm_start(
    engine: number,
    kind: number,
    kindLength: number,
    request: number,
    length: number,
  ): number;
  owm_step(engine: number, job: number): number;
  owm_wants(engine: number, out: number): void;
  owm_provide(engine: number, pack: number, offset: bigint, at: number, length: number): void;
  owm_output(engine: number, job: number, out: number): void;
  owm_close(engine: number, job: number): void;
}

interface PackRange extends ByteRange {
  pack: number;
}

const LOAD = 0;
const DONE = 1;

/** Unpacked blocks kept in memory. */
const BUDGET = 64 << 20;

export class EngineHost {
  private readonly urls: string[] = [];
  /** what is on its way, for every question that needs some of it */
  private readonly loading = new Set<PackRange & { done: Promise<void> }>();
  /** room for the {pointer, length} the engine answers with */
  private readonly out: number;

  private readonly wasm: Exports;
  private readonly read: ReadRange;
  private readonly engine: number;

  private constructor(wasm: Exports, read: ReadRange, engine: number) {
    this.wasm = wasm;
    this.read = read;
    this.engine = engine;
    this.out = wasm.owm_alloc(8);
  }

  static async load(
    module: WebAssembly.Module,
    read: ReadRange,
    budget = BUDGET,
  ): Promise<EngineHost> {
    const { exports } = await WebAssembly.instantiate(module, {});
    const wasm = exports as unknown as Exports;
    return new EngineHost(wasm, read, wasm.owm_engine(budget));
  }

  /** Names a stack of files, the newest first. */
  dataset(name: string, files: PackFile[]) {
    const ids = files.map((file) => {
      const id = this.wasm.owm_open(this.engine, BigInt(file.len), BigInt(file.root));
      this.urls[id] = file.url;
      return id;
    });
    this.with(utf8.encode(name), (name, nameLength) =>
      this.with(new Uint8Array(Uint32Array.from(ids).buffer), (packs, length) =>
        this.wasm.owm_dataset(this.engine, name, nameLength, packs, length),
      ),
    );
  }

  /**
   * Asks the engine something. Rejects when a range can't be loaded, the data is damaged, or the
   * signal aborts (what is loading goes on: the next question probably needs it).
   */
  async ask(
    kind: string,
    request: Uint8Array,
    signal?: AbortSignal,
  ): Promise<{ answer: Uint8Array; cost: Cost }> {
    signal?.throwIfAborted();
    const job = this.with(utf8.encode(kind), (kind, kindLength) =>
      this.with(request, (at, length) =>
        this.wasm.owm_start(this.engine, kind, kindLength, at, length),
      ),
    );
    if (job === 0) throw new Error(`The engine has no "${kind}"`);
    const cost: Cost = { roundTrips: 0, requests: 0, bytes: 0 };
    const asked = new Set<string>();
    try {
      for (;;) {
        // each step in a task of its own: what was cancelled meanwhile doesn't compute any more
        await nextTask();
        signal?.throwIfAborted();
        const state = this.wasm.owm_step(this.engine, job);
        if (state === DONE) {
          this.wasm.owm_output(this.engine, job, this.out);
          return { answer: this.bytes().slice(), cost };
        }
        if (state !== LOAD) throw new Error("The engine's data is damaged");
        const ranges = this.wants();
        // the same ranges again: they came, and still don't help
        if (ranges.every((r) => asked.has(r.key))) throw new Error("The engine got no further");
        for (const r of ranges) asked.add(r.key);
        cost.roundTrips++;
        const waiting = ranges.map((r) => this.fetch(r, cost));
        await abortable(Promise.all(waiting), signal);
      }
    } finally {
      this.wasm.owm_close(this.engine, job);
    }
  }

  /**
   * Loads what of a range isn't on its way yet, and waits for all of it. (The engine's ranges start and
   * end where blocks do, so the parts have whole blocks again.)
   */
  private fetch(range: PackRange, cost: Cost): Promise<unknown> {
    const { pack, offset, length } = range;
    const running = [...this.loading].filter(
      (l) => l.pack === pack && l.offset < offset + length && offset < l.offset + l.length,
    );
    const parts = without(range, running).map((part) => {
      cost.requests++;
      cost.bytes += part.length;
      const load = { pack, ...part, done: this.load({ pack, ...part }) };
      this.loading.add(load);
      return load.done.finally(() => this.loading.delete(load));
    });
    return Promise.all([...running.map((l) => l.done), ...parts]);
  }

  private async load({ pack, offset, length }: PackRange): Promise<void> {
    const url = this.urls[pack];
    if (url === undefined) throw new Error("The engine wants a file nobody opened");
    const bytes = await this.read(url, offset, length, AbortSignal.timeout(20_000));
    if (bytes.length !== length)
      throw new Error(`${url}: ${bytes.length} instead of ${length} bytes`);
    this.with(bytes, (at, length) =>
      this.wasm.owm_provide(this.engine, pack, BigInt(offset), at, length),
    );
  }

  private wants() {
    this.wasm.owm_wants(this.engine, this.out);
    const bytes = this.bytes();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    return Array.from({ length: bytes.length / 16 }, (_, i) => {
      const pack = view.getUint32(i * 16, true);
      const length = view.getUint32(i * 16 + 4, true);
      const offset = Number(view.getBigUint64(i * 16 + 8, true));
      return { key: `${pack}/${offset}/${length}`, pack, offset, length };
    });
  }

  /** What the engine wrote to `out`: valid until it is called again. */
  private bytes(): Uint8Array {
    const [at = 0, length = 0] = new Uint32Array(this.wasm.memory.buffer, this.out, 2);
    return new Uint8Array(this.wasm.memory.buffer, at, length);
  }

  /** Calls the engine with a copy of the bytes in its memory. */
  private with<T>(bytes: Uint8Array, call: (at: number, length: number) => T): T {
    const at = this.wasm.owm_alloc(bytes.length);
    new Uint8Array(this.wasm.memory.buffer, at, bytes.length).set(bytes);
    try {
      return call(at, bytes.length);
    } finally {
      this.wasm.owm_dealloc(at, bytes.length);
    }
  }
}

const tasks = new MessageChannel();
const steps: (() => void)[] = [];
tasks.port1.onmessage = () => steps.shift()?.();

function nextTask(): Promise<void> {
  return new Promise((go) => {
    steps.push(go);
    tasks.port2.postMessage(null);
  });
}

const utf8 = new TextEncoder();

function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

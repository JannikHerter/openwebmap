import * as crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { Transform } from "node:stream";
import vm from "node:vm";
import * as zlib from "node:zlib";
import { type Program, program } from "./bundle.ts";
import type { Files } from "./files.ts";
import type { Kernel, Owner, Scheduled } from "./kernel.ts";
import { type Network, NetworkError, type WireRequest, type WireResponse } from "./network.ts";
import type { Random } from "./random.ts";

/** … and a page, which has its own events, elements and files. */
const SHARED_WITH_PAGES = [
  "Headers",
  "Request",
  "Response",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "TextDecoder",
  "TextEncoder",
  "AbortController",
  "structuredClone",
] as const;

/** What a process of the bottle lives in. */
export interface Surroundings {
  kernel: Kernel;
  network: Network;
  files: Files;
  /** A line a process logged. */
  log(process: string, line: string): void;
  /** A process ended by itself. `error`: nobody caught it, as Node ends a process then. */
  ended(process: SimProcess, code: number, error?: unknown): void;
  /** How long a message to another thread takes, now and then long (a write of many edges). */
  threadDelay?(random: Random): number;
  /** Past bugs put back, by file. */
  patch?: { name: string; apply: (file: string, source: string) => string };
}

export interface ProcessOptions {
  name: string;
  entry: string;
  env?: Record<string, string>;
  pid?: number;
  /** How far this computer's clock is off (ms). */
  skew?: number;
  /** The time zone it is set to: UTC, as in our containers, if nothing is said. */
  zone?: string;
  /** Another kind of global scope than Node's: a browser's page (phone.ts). */
  page?: {
    context: vm.Context;
    program: () => Promise<Program>;
    /** Its own globals, after the clock, timers and randomness are the bottle's. */
    fill: (process: SimProcess, global: Record<string, unknown>) => void;
  };
  /** A thread of another process. */
  thread?: { data: unknown; port: ThreadPort };
}

/** `process.exit()` doesn't return: this ends the code that called it. */
class Exit extends Error {}

/** One class for all: Node never lets go of a class made from a native one, nor of what it knows. */
class Database extends DatabaseSync {
  override exec(sql: string) {
    // nothing waits for the disk in here
    super.exec(sql.replace(/PRAGMA synchronous = \w+/g, "PRAGMA synchronous = OFF"));
  }
}

class ThreadPort extends EventEmitter {
  postMessage: (value: unknown, transfer?: unknown) => void = () => {};
  close: () => void = () => {};
  ref() {}
  unref() {}
}

let lastPid = 100;

/** The kernel whose code runs now: Node reports an unhandled rejection only per real process. */
let running: Kernel | undefined;
process.on("unhandledRejection", (error) => {
  const owner = running?.current;
  if (!owner) throw error;
  owner.failed(error);
});

/** What a Node program finds in its global scope and that needs no clock, network or randomness. */
const SHARED = [
  "Buffer",
  "URL",
  "URLSearchParams",
  "TextDecoder",
  "TextEncoder",
  "Headers",
  "Request",
  "Response",
  "FormData",
  "Blob",
  "File",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "TextDecoderStream",
  "TextEncoderStream",
  "AbortController",
  "DOMException",
  "Event",
  "EventTarget",
  "CustomEvent",
  "structuredClone",
  "atob",
  "btoa",
  "queueMicrotask",
] as const;

/**
 * A process of the bottle: one of our real programs, unchanged, in a global scope of its own (a
 * V8 context) whose clock, timers, network, randomness, files and threads belong to the bottle.
 * Killing it means that nothing of it happens any more.
 */
export class SimProcess implements Owner {
  readonly name: string;
  readonly pid: number;
  readonly random: Random;
  readonly zone: string;
  alive = true;
  /** Whoever ended it meant to. */
  expected = false;
  readonly signals = new EventEmitter();
  readonly context: vm.Context;
  readonly startedAt: number;
  readonly around: Surroundings;
  private readonly options: ProcessOptions;
  private readonly timers = new Map<number, Scheduled>();
  private lastTimer = 0;
  private readonly opened = new Set<number>();
  private readonly databases = new Set<DatabaseSync>();
  private readonly threads = new Set<SimProcess>();
  private readonly closing: Array<() => void> = [];

  constructor(around: Surroundings, options: ProcessOptions) {
    this.around = around;
    this.options = options;
    this.name = options.name;
    this.zone = options.zone ?? "UTC";
    this.pid = options.pid ?? ++lastPid;
    this.startedAt = around.kernel.now;
    this.random = around.kernel.random.fork(`process ${options.name}`).fork(this.startedAt);
    this.context = options.page?.context ?? vm.createContext({});
    this.fillGlobals();
  }

  static resetPids(): void {
    lastPid = 100;
  }

  now(): number {
    return Math.floor(this.around.kernel.now + (this.options.skew ?? 0));
  }

  /** Runs the program's start. It goes on in the events it schedules. */
  async start(): Promise<void> {
    const { kernel, patch } = this.around;
    running = kernel;
    const code = await (this.options.page?.program() ?? program(this.options.entry, patch));
    const module = await this.load(code);
    await kernel.happen(this, "starts", () => {
      module.evaluate().catch((error) => this.failed(error));
    });
  }

  /** Ends it as `kill -9` or a power cut does: at once, nothing is tidied up. */
  kill(): void {
    if (!this.alive) return;
    this.alive = false;
    for (const thread of this.threads) thread.kill();
    for (const timer of this.timers.values()) timer.cancelled = true;
    this.timers.clear();
    for (const close of this.closing) close();
    this.around.network.dropped(this);
    this.around.files.closeAll(this.opened);
    for (const db of this.databases) if (db.isOpen) db.close();
  }

  /** What it has open now. */
  holds(): { timers: number; files: number } {
    return { timers: this.timers.size, files: this.opened.size };
  }

  /** Asks it to end, as `docker stop` does first. */
  signal(name: "SIGTERM" | "SIGINT"): void {
    this.around.kernel.after(0, this, name, () => {
      if (!this.signals.emit(name)) this.exit(1);
    });
  }

  private exit(code: number, error?: unknown): void {
    if (!this.alive) return;
    this.around.kernel.note(`${this.name} exits ${code}`);
    this.kill();
    this.around.ended(this, code, error);
  }

  failed(error: unknown): void {
    if (error instanceof Exit || !this.alive) return;
    const { thread } = this.options;
    if (thread) {
      this.kill();
      thread.port.emit("died", error);
      return;
    }
    this.log(`uncaught: ${(error as Error)?.stack ?? error}`);
    this.exit(1, error);
  }

  log(line: string): void {
    this.around.log(this.name, line);
  }

  // --- the program's surroundings ------------------------------------------------------

  private async load(code: Program): Promise<vm.SourceTextModule> {
    const { context } = this;
    const module = new vm.SourceTextModule(code.code, {
      identifier: `${code.entry}#${code.id}`,
      context,
      importModuleDynamically: async (specifier: string) => {
        const builtin = this.builtin(specifier);
        await builtin.link(() => {
          throw new Error("no imports");
        });
        await builtin.evaluate();
        return builtin;
      },
    });
    await module.link((specifier) => this.builtin(specifier));
    return module;
  }

  private builtin(specifier: string): vm.SyntheticModule {
    const values = this.module(specifier.replace(/^node:/, ""));
    const names = [...new Set([...Object.keys(values), "default"])];
    return new vm.SyntheticModule(
      names,
      function (this: vm.SyntheticModule) {
        for (const name of names)
          this.setExport(name, name === "default" ? (values.default ?? values) : values[name]);
      },
      { context: this.context, identifier: specifier },
    );
  }

  private module(name: string): Record<string, unknown> {
    const real = (id: string) => process.getBuiltinModule(id) as unknown as Record<string, unknown>;
    switch (name) {
      case "fs":
        return this.around.files.module(this.opened);
      case "fs/promises":
        return this.module("fs").promises as Record<string, unknown>;
      case "crypto":
        return {
          ...real("crypto"),
          randomUUID: () => this.random.uuid(),
          randomBytes: (n: number) => Buffer.from(this.random.bytes(n)),
          randomInt: (a: number, b?: number) =>
            b === undefined ? this.random.int(0, a - 1) : this.random.int(a, b - 1),
          webcrypto: this.context.crypto,
        };
      case "os":
        return { ...real("os"), hostname: () => "bottle", tmpdir: () => "/bottle/tmp" };
      case "zlib":
        return { ...real("zlib"), ...ZLIB };
      case "sqlite":
        return { ...real("sqlite"), DatabaseSync: this.database() };
      case "worker_threads":
        return this.workerThreads();
      case "timers":
        return { ...real("timers"), setTimeout: this.context.setTimeout };
      case "@hono/node-server":
        return {
          serve: (options: ServeOptions, ready?: (info: object) => void) =>
            this.serve(options, ready),
        };
      case "net":
        // how long a host may take to connect: the network here has its own pace
        return { setDefaultAutoSelectFamilyAttemptTimeout: () => {} };
      case "path":
      case "url":
      case "util":
      case "stream":
      case "events":
      case "buffer":
      case "assert":
      case "string_decoder":
        return real(name);
      case "v8":
        return {
          ...real("v8"),
          getHeapStatistics: () => ({ used_heap_size: 5e7, heap_size_limit: 5e8 }),
        };
      default:
        throw new Error(
          `${name} isn't in the bottle yet: add what the service uses of it in packages/bottle/src/sim/process.ts`,
        );
    }
  }

  private fillGlobals(): void {
    const { kernel } = this.around;
    const global = this.context as Record<string, unknown>;
    const { page } = this.options;
    for (const name of page ? SHARED_WITH_PAGES : SHARED)
      global[name] = (globalThis as Record<string, unknown>)[name];
    if (!page) global.global = global;
    const { random } = this;
    const now = () => this.now();
    (vm.runInContext(CLOCK, this.context) as (now: () => number, random: () => number) => void)(
      now,
      () => random.next(),
    );
    const begin = kernel.now;
    const perf = () => kernel.now - begin;
    const set = (name: string, value: unknown) =>
      Object.defineProperty(global, name, {
        value,
        configurable: true,
        writable: true,
        enumerable: true,
      });
    set("performance", {
      now: perf,
      timeOrigin: begin,
      mark() {},
      measure() {},
      getEntriesByType: () => [],
      getEntriesByName: () => [],
    });
    set("crypto", {
      subtle: subtleOf(kernel),
      randomUUID: () => random.uuid(),
      getRandomValues: <T extends ArrayBufferView>(array: T): T => {
        new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(
          random.bytes(array.byteLength),
        );
        return array;
      },
    });
    const log = (...parts: unknown[]) =>
      this.log(
        parts
          .map((p) => (typeof p === "string" ? p : ((p as Error)?.stack ?? String(p))))
          .join(" "),
      );
    global.console = { log, info: log, warn: log, error: log, debug: log, trace: log };
    this.fillTimers(global);
    global.AbortSignal = this.abortSignal();
    global.fetch = (input: RequestInfo | URL, init?: RequestInit) => this.fetch(input, init);
    // functions, as a constructor that returns something else needs no class
    global.CompressionStream = function CompressionStream(format: "gzip" | "deflate") {
      return wholeStream(format === "gzip" ? zlib.gzipSync : zlib.deflateSync);
    };
    global.DecompressionStream = function DecompressionStream(format: "gzip" | "deflate") {
      return wholeStream(format === "gzip" ? zlib.gunzipSync : zlib.inflateSync);
    };
    if (page) {
      page.fill(this, global);
      return;
    }
    const { signals } = this;
    global.process = {
      env: { NODE_ENV: "production", TZ: this.zone, ...this.options.env },
      pid: this.pid,
      platform: "linux",
      argv: ["node", this.options.entry],
      versions: process.versions,
      version: process.version,
      cwd: () => "/bottle",
      exit: (code = 0) => {
        this.exit(code);
        throw new Exit("process.exit");
      },
      on: signals.on.bind(signals),
      once: signals.once.bind(signals),
      off: signals.off.bind(signals),
      emitWarning: (warning: unknown) => log(String(warning)),
      kill: (pid: number) => {
        // only asked whether it lives (WriterLock): processes of the bottle are told apart
        // by their number, and a dead one's number isn't used again
        if (pid !== this.pid && !living(this.around.kernel).has(pid))
          throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
        return true;
      },
      nextTick: (run: (...args: unknown[]) => void, ...args: unknown[]) =>
        process.nextTick(run, ...args),
      hrtime: Object.assign(() => [Math.floor(perf() / 1000), Math.floor((perf() % 1000) * 1e6)], {
        bigint: () => BigInt(Math.round(perf() * 1e6)),
      }),
      uptime: () => perf() / 1000,
      memoryUsage: Object.assign(
        () => ({ rss: 1e8, heapTotal: 6e7, heapUsed: 5e7, external: 1e6, arrayBuffers: 1e6 }),
        { rss: () => 1e8 },
      ),
      loadEnvFile() {},
      stdout: { write: (text: string) => log(text.trimEnd()) },
      stderr: { write: (text: string) => log(text.trimEnd()) },
    };
    if (!this.options.thread) living(kernel).set(this.pid, this);
  }

  private fillTimers(global: Record<string, unknown>): void {
    const { kernel } = this.around;
    type Callback = (...args: unknown[]) => void;
    const set =
      (repeat: boolean) =>
      (run: Callback, ms = 0, ...args: unknown[]) => {
        const id = ++this.lastTimer;
        const every = Math.max(1, Number(ms) || 0);
        const fire = () => {
          if (repeat) plan();
          else this.timers.delete(id);
          run(...args);
        };
        const plan = () =>
          this.timers.set(id, kernel.after(every, this, repeat ? "interval" : "timeout", fire));
        plan();
        const timer = {
          ref: () => timer,
          unref: () => timer,
          hasRef: () => true,
          refresh: () => {
            clear(timer);
            plan();
            return timer;
          },
          close: () => clear(timer),
          [Symbol.toPrimitive]: () => id,
          [Symbol.dispose]: () => clear(timer),
        };
        return timer;
      };
    const clear = (timer: unknown) => {
      if (timer === undefined || timer === null) return;
      const id = Number(timer);
      const planned = this.timers.get(id);
      if (planned) planned.cancelled = true;
      this.timers.delete(id);
    };
    global.setTimeout = set(false);
    global.setInterval = set(true);
    global.clearTimeout = clear;
    global.clearInterval = clear;
    global.clearImmediate = clear;
    global.setImmediate = (run: Callback, ...args: unknown[]) => {
      const id = ++this.lastTimer;
      this.timers.set(
        id,
        kernel.after(0, this, "immediate", () => {
          this.timers.delete(id);
          run(...args);
        }),
      );
      return { [Symbol.toPrimitive]: () => id, unref() {}, ref() {} };
    };
  }

  /** `AbortSignal` whose `timeout` waits for the bottle's clock. */
  private abortSignal(): typeof AbortSignal {
    const { kernel } = this.around;
    const timeout = (ms: number) => {
      const controller = new AbortController();
      kernel.after(ms, this, "abort timeout", () =>
        controller.abort(
          new DOMException("The operation was aborted due to timeout", "TimeoutError"),
        ),
      );
      return controller.signal;
    };
    return new Proxy(AbortSignal, {
      get: (target, key) => (key === "timeout" ? timeout : Reflect.get(target, key, target)),
    });
  }

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    const { signal } = request;
    signal.throwIfAborted();
    const wire: WireRequest = {
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body: request.body ? new Uint8Array(await request.arrayBuffer()) : null,
      from: this.name,
    };
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      this.around.network.send(wire, this, (result) => {
        signal.removeEventListener("abort", abort);
        if (result instanceof NetworkError)
          reject(Object.assign(new TypeError("fetch failed"), { cause: result }));
        else resolve(responseOf(result));
      });
    });
  }

  private serve(options: ServeOptions, ready?: (info: object) => void) {
    const { kernel, network } = this.around;
    const port = options.port ?? 3000;
    const host = `${this.options.name}:${port}`;
    const close = network.listen(host, this, async (request) => {
      const { method, headers, body } = request;
      const url = new URL(request.url);
      const response = await options.fetch(
        new Request(url, {
          method,
          headers,
          ...(body && { body: body as Uint8Array<ArrayBuffer> }),
        }),
        { incoming: { socket: { remoteAddress: "10.0.0.2" } }, outgoing: {} },
      );
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: new Uint8Array(await response.arrayBuffer()),
      };
    });
    this.closing.push(close);
    kernel.after(0, this, "listens", () => ready?.({ address: "0.0.0.0", port, family: "IPv4" }));
    return Object.assign(new EventEmitter(), {
      close: (done?: () => void) => {
        close();
        done?.();
      },
      address: () => ({ address: "0.0.0.0", port, family: "IPv4" }),
    });
  }

  private database() {
    const { files } = this.around;
    const { databases } = this;
    // (`new` on a function that returns an object gives that object)
    function Opened(path: string, options?: object) {
      const database = new Database(
        path === ":memory:" ? path : files.toWrite(path),
        options ?? {},
      );
      databases.add(database);
      return database;
    }
    return Opened;
  }

  private workerThreads(): Record<string, unknown> {
    const { around, options } = this;
    const { kernel } = around;
    const owner = this;
    const delays = this.random.fork("threads");
    const delay = () => around.threadDelay?.(delays) ?? 0;
    class Worker extends EventEmitter {
      private readonly port = new ThreadPort();
      private readonly thread: SimProcess;
      private readonly waiting: unknown[] = [];
      private started = false;
      constructor(file: URL | string, { workerData }: { workerData?: unknown } = {}) {
        super();
        const path =
          file instanceof URL || String(file).startsWith("file:")
            ? new URL(file).pathname
            : String(file);
        this.thread = new SimProcess(around, {
          name: `${options.name}/thread`,
          entry: path,
          ...(options.env && { env: options.env }),
          pid: owner.pid,
          thread: { data: structuredClone(workerData), port: this.port },
        });
        owner.threads.add(this.thread);
        // messages keep their order in each direction
        let there = 0;
        let here = 0;
        const deliver = (value: unknown) => {
          there = Math.max(there, kernel.now + delay());
          kernel.at(there, this.thread, "message", () => this.port.emit("message", value));
        };
        this.deliver = deliver;
        this.port.postMessage = (value, transfer) => {
          const copy = clone(value, transfer);
          here = Math.max(here, kernel.now + delay());
          kernel.at(here, owner, "message", () => this.emit("message", copy));
        };
        this.port.close = () => {
          this.thread.kill();
          kernel.after(0, owner, "thread ends", () => this.emit("exit", 0));
        };
        this.port.on("died", (error) =>
          kernel.after(0, owner, "thread died", () => {
            if (!this.emit("error", error)) owner.failed(error);
          }),
        );
        // loading its code is work outside the bottle's time
        kernel.between.push(async () => {
          if (!this.thread.alive) return;
          await this.thread.start();
          this.started = true;
          for (const value of this.waiting) deliver(value);
        });
      }
      private readonly deliver: (value: unknown) => void;
      postMessage(value: unknown, transfer?: unknown) {
        const copy = clone(value, transfer);
        if (this.started) this.deliver(copy);
        else this.waiting.push(copy);
      }
      terminate() {
        this.thread.kill();
        return Promise.resolve(0);
      }
      ref() {}
      unref() {}
    }
    return {
      Worker,
      isMainThread: !options.thread,
      parentPort: options.thread?.port ?? null,
      workerData: options.thread?.data ?? null,
      threadId: options.thread ? 1 : 0,
    };
  }
}

interface ServeOptions {
  fetch: (request: Request, env: object) => Response | Promise<Response>;
  port?: number;
  hostname?: string;
}

const processes = new WeakMap<Kernel, Map<number, SimProcess>>();
/** The processes of a world by number, dead ones left out. */
export function living(kernel: Kernel): Map<number, SimProcess> {
  let map = processes.get(kernel);
  if (!map) {
    map = new Map();
    processes.set(kernel, map);
  }
  for (const [pid, process] of map) if (!process.alive) map.delete(pid);
  return map;
}

const clone = (value: unknown, transfer: unknown) =>
  structuredClone(value, {
    transfer: (Array.isArray(transfer) ? transfer : []) as ArrayBuffer[],
  });

export function responseOf(result: WireResponse): Response {
  const { status, headers, body, cutAt } = result;
  const nothing = status === 204 || status === 304;
  const plain = decoded(headers, body);
  const content = nothing
    ? null
    : cutAt === undefined
      ? plain
      : new ReadableStream({
          start(controller) {
            controller.enqueue(plain.subarray(0, cutAt));
          },
          pull(controller) {
            controller.error(new TypeError("terminated"));
          },
        });
  return new Response(content as BodyInit | null, { status, headers });
}

/** `fetch` unpacks what the server packed. */
function decoded(headers: Record<string, string>, body: Uint8Array): Uint8Array {
  if (headers["content-encoding"] === "gzip" && body.length) return zlib.gunzipSync(body);
  return body;
}

/** Web Crypto works on real threads: the kernel waits for them, a hash is made at once. */
function subtleOf(kernel: Kernel): SubtleCrypto {
  const { subtle } = crypto.webcrypto;
  return new Proxy(subtle, {
    get(target, name) {
      if (name === "digest")
        return async (
          algorithm: string | { name: string },
          data: ArrayBufferView | ArrayBuffer,
        ) => {
          const hash = typeof algorithm === "string" ? algorithm : algorithm.name;
          const bytes = ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data);
          const made = crypto.createHash(hash.replace("-", "").toLowerCase()).update(bytes);
          return new Uint8Array(made.digest()).buffer;
        };
      const real = Reflect.get(target, name) as unknown;
      if (typeof real !== "function") return real;
      return (...args: unknown[]) => kernel.hold(real.apply(target, args) as Promise<unknown>);
    },
  }) as SubtleCrypto;
}

/** A stream that works on everything at once: no thread of zlib's, whose timing is real. */
function wholeStream(work: (all: Uint8Array) => Uint8Array): TransformStream {
  const parts: Uint8Array[] = [];
  return new TransformStream({
    transform: (chunk: Uint8Array) => void parts.push(chunk),
    flush(controller) {
      controller.enqueue(new Uint8Array(work(Buffer.concat(parts))));
    },
  });
}

/** zlib without its threads: the same results, at once. */
const ZLIB = {
  gzip(data: zlib.InputType, ...rest: unknown[]) {
    const done = rest.at(-1) as (error: Error | null, result?: Buffer) => void;
    const result = zlib.gzipSync(data);
    process.nextTick(done, null, result);
  },
  createGunzip() {
    const parts: Uint8Array[] = [];
    return new Transform({
      transform(chunk, _encoding, done) {
        parts.push(chunk);
        done();
      },
      flush(done) {
        const all = Buffer.concat(parts);
        try {
          this.push(zlib.gunzipSync(all));
          done();
        } catch (error) {
          // what could be read comes first, as from the stream, then the error
          try {
            this.push(zlib.gunzipSync(all, { finishFlush: zlib.constants.Z_SYNC_FLUSH }));
          } catch {}
          done(error as Error);
        }
      },
    });
  },
};

/** `Date` and `Math.random` of the bottle, made in the program's own realm. */
const CLOCK = `(now, random) => {
  const Real = Date;
  class Bottled extends Real {
    constructor(...args) {
      if (args.length) super(...args);
      else super(now());
    }
    static now() { return now(); }
  }
  Object.defineProperty(Bottled, "name", { value: "Date" });
  globalThis.Date = Bottled;
  Math.random = random;
  const { formatToParts } = Intl.DateTimeFormat.prototype;
  const getter = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, "format").get;
  Object.defineProperty(Intl.DateTimeFormat.prototype, "format", {
    configurable: true,
    get() {
      const real = getter.call(this);
      return (at) => real(at === undefined ? now() : at);
    },
  });
  Intl.DateTimeFormat.prototype.formatToParts = function (at) {
    return formatToParts.call(this, at === undefined ? now() : at);
  };
}`;

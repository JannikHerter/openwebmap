import { createRequire } from "node:module";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterAll, expect, vi } from "vitest";
import { builtinEnvironments } from "vitest/runtime";

/**
 * Runs before each test file. A worker runs many files in one process (`isolate: false` in
 * vite.config.ts), at half the cost of a process per file. Each file still starts from scratch:
 * fresh modules, a page of its own (app tests), a fresh React, and the globals as they were
 * before the first file. What an earlier file left behind is ended or undone here.
 *
 * Still shared: what the other libraries in node_modules remember. If that matters for one, add
 * it to `server.deps.inline` in vite.config.ts.
 */

/** They remember an `act()` that hangs, and which warnings they gave. */
const REACT = /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/;

type Properties = Map<PropertyKey, PropertyDescriptor>;
type Snapshot = Map<object, Properties>;

/** This module is evaluated again for each file, this stays. */
interface Shared {
  globals: Snapshot;
  env: NodeJS.ProcessEnv;
  /** happy-dom's classes: all windows share them. */
  dom?: Snapshot;
  appCompiled?: boolean;
  /** What libraries hold as "react": the functions in it are the current file's. */
  react?: object;
  timers: NodeJS.Timeout[];
  /** Ends the file that ran before, if it has no `afterAll`: none of its tests ran. */
  endFile?: (testsRan?: boolean) => Promise<void>;
}
const SHARED = Symbol.for("owm.testFiles");
const worker = globalThis as { [SHARED]?: Shared };

function properties(object: object): Properties {
  const found: Properties = new Map();
  for (const key of Reflect.ownKeys(object)) {
    const property = Object.getOwnPropertyDescriptor(object, key);
    if (property) found.set(key, property);
  }
  return found;
}

/** The own properties of these objects, and of the classes' prototypes among them. */
function snapshot(objects: unknown[]): Snapshot {
  const taken: Snapshot = new Map();
  const add = (object: unknown) => {
    if (object === null || (typeof object !== "object" && typeof object !== "function")) return;
    if (!taken.has(object)) taken.set(object, properties(object));
  };
  for (const object of objects) {
    add(object);
    if (typeof object === "function") add(object.prototype);
  }
  return taken;
}

/** Vitest's own globals. */
const internal = (key: PropertyKey) => typeof key === "symbol" || /^__vitest/.test(String(key));

/** Puts back what changed since the snapshot, and returns what it can't (once). */
function restore(taken: Snapshot): PropertyKey[] {
  const stuck: PropertyKey[] = [];
  for (const [object, before] of taken) {
    for (const [key, now] of properties(object))
      if (!before.has(key) && !internal(key) && !Reflect.deleteProperty(object, key)) {
        stuck.push(key);
        before.set(key, now);
      }
    for (const [key, was] of before) {
      const now = Object.getOwnPropertyDescriptor(object, key);
      if (now && Object.is(now.value, was.value) && now.get === was.get && now.set === was.set)
        continue;
      if (internal(key) || Reflect.defineProperty(object, key, was)) continue;
      stuck.push(key);
      if (now) before.set(key, now);
    }
  }
  return stuck;
}

/** Timers that a file leaves behind end with it, not in the middle of the next one. */
function endedWithTheFile<F extends object>(start: F): F {
  const tracked = (...args: unknown[]) => {
    const timer = (start as (...args: unknown[]) => NodeJS.Timeout)(...args);
    worker[SHARED]?.timers.push(timer);
    return timer;
  };
  return Object.assign(tracked, start) as F; // `promisify` finds its own version on it
}

function firstFile(): Shared {
  globalThis.setTimeout = endedWithTheFile(setTimeout);
  globalThis.setInterval = endedWithTheFile(setInterval);
  const values = [...properties(globalThis)].map(([key, { value }]) => !internal(key) && value);
  // the last three are behind getters (reading Node's others warns)
  const globals = snapshot([globalThis, ...values, navigator, performance, crypto]);
  return { globals, env: { ...process.env }, timers: [] };
}

// (what it can't undo doesn't matter here: that file failed)
await worker[SHARED]?.endFile?.().catch(() => {});
worker[SHARED] ??= firstFile();
const shared = worker[SHARED];

const { environment, testPath } = expect.getState();
if (environment !== "page" && environment !== "node")
  throw new Error("one page for all files of a worker: use `// @vitest-environment page`");
const require = createRequire(import.meta.url);

async function startFile() {
  const page =
    environment === "page"
      ? await builtinEnvironments["happy-dom"].setup(globalThis, {})
      : undefined;
  const { happyDOM } = globalThis as { happyDOM?: { close(): Promise<void> } };
  if (page) shared.dom ??= snapshot(Object.values(await import("happy-dom")));

  vi.resetModules();
  for (const file of Object.keys(require.cache)) if (REACT.test(file)) delete require.cache[file];
  // lucide-react stays (making its 1700 icons takes longer than all of React), with this React
  shared.react = Object.assign(shared.react ?? {}, require("react"));
  const loaded = require.cache[require.resolve("react")];
  if (loaded) loaded.exports = shared.react;

  const listeners = new Map(process.eventNames().map((e) => [e, process.rawListeners(e)]));

  // Node's navigator reports the host's locale. Match Playwright before i18n.ts reads it
  // at import time. Without navigator, i18n.ts already falls back to English.
  Object.defineProperties(navigator, {
    language: { value: "en-US", configurable: true },
    languages: { value: Object.freeze(["en-US"]), configurable: true },
  });
  return { page, happyDOM, listeners };
}

async function endFile(
  { page, happyDOM, listeners }: Awaited<ReturnType<typeof startFile>>,
  testsRan = false,
) {
  shared.endFile = undefined;
  vi.useRealTimers();
  // A test that timed out may still be loading the app: let it finish on its own page.
  // (Called from the next file's setup this would wait for that setup itself.)
  const imported =
    !testsRan ||
    (await Promise.race([
      vi.dynamicImportSettled().then(() => true),
      new Promise((done) => setTimeout(done, 20_000)),
    ]));
  shared.timers.splice(0).forEach(clearTimeout);
  // A promise may still set state later. React ignores that in an unmounted component, but first
  // reads the update's priority from `window.event`, unless one is set: 32, its default.
  const dom = require.cache[require.resolve("react-dom")]?.exports;
  if (dom) dom.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE.p = 32;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  // Vitest's own window.close() does nothing to a window that no other opened: happy-dom
  // keeps it with the whole app, 20 MB a file
  let unclosed: unknown;
  try {
    await happyDOM?.close();
    await page?.teardown(globalThis);
  } catch (error) {
    unclosed = error; // a test took the page apart: the globals below still go back
  }
  const stuck = [...restore(shared.globals), ...restore(shared.dom ?? new Map())];
  for (const event of process.eventNames())
    for (const listener of process.rawListeners(event))
      if (!listeners.get(event)?.includes(listener))
        process.removeListener(event, listener as () => void);
  for (const key of new Set([...Object.keys(shared.env), ...Object.keys(process.env)])) {
    const was = shared.env[key];
    if (key.startsWith("VITEST") || process.env[key] === was) continue;
    if (was === undefined) delete process.env[key];
    else process.env[key] = was;
  }
  // V8 is in no hurry with the garbage of a few files, and several workers add up
  if (process.memoryUsage().heapUsed > 250e6) {
    setFlagsFromString("--expose-gc"); // (from the start of the process it costs more)
    runInNewContext("gc")();
  }
  if (unclosed) throw unclosed;
  if (stuck.length) throw new Error(`can't undo for the next file: ${stuck.map(String)}`);
  if (!imported) throw new Error("an import never ended: the next file would share its modules");
}

// On a busy machine, compiling the app and its lazy views can take the first test's
// entire minute. Load them once per worker on a throwaway page. Only the compiled code
// should carry over: openApp needs fresh modules that read its URL and storage.
if (environment === "page" && testPath?.endsWith(".app.test.ts") && !shared.appCompiled) {
  const file = await startFile();
  try {
    const { fakeMapLibre } = await import("../src/test/fakeMap.ts");
    vi.doMock("maplibre-gl", () => fakeMapLibre);
    await Promise.all([import("../src/App.tsx"), import("../src/lib/shareTarget.ts")]);
    const { loadAllViews } = await import("../src/lib/lazy.ts");
    const { loadGl } = await import("../src/map/gl.ts");
    await Promise.all([loadAllViews(), loadGl()]);
  } finally {
    vi.doUnmock("maplibre-gl");
    await endFile(file);
  }
  shared.appCompiled = true;
}

const file = await startFile();
shared.endFile = (testsRan) => endFile(file, testsRan);
afterAll(() => shared.endFile?.(true), 60_000);

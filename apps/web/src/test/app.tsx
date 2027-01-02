import { setFlagsFromString } from "node:v8";
import * as testing from "@testing-library/react";
import { cleanup, configure, getConfig, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { StrictMode } from "react";
import { expect, onTestFinished, vi } from "vitest";
import { FakeMap, fakeMapLibre } from "./fakeMap.ts";

export { screen, waitFor, within } from "@testing-library/react";
export type { FakeFeature } from "./fakeMap.ts";

/**
 * The whole app in Vitest, in a light DOM (happy-dom) instead of a browser: for what the app
 * asks its services, what it makes of the answers and what it says. A test takes some 100 ms,
 * the same one in a browser 1.5–5 s of a CI runner. Real: every component, the state, the URL
 * and history, localStorage. Not real: the map (./fakeMap.ts), the services (`routes` below,
 * nothing goes to a network), and layout: CSS isn't loaded, every element is 300 × 40 px at
 * the top left, nothing covers anything. Whatever is about those belongs in e2e/ (docs/development.md#web-tests).
 *
 * A test file starts with `// @vitest-environment page` and is named `*.app.test.ts`.
 */

const { asyncWrapper } = getConfig();
/**
 * A slow machine must not fail a wait: every test waits for the thing itself. While writing
 * tests, `OWM_TEST_WAIT=1000` makes a wait for something that never comes fail sooner.
 */
configure({
  asyncWrapper: (wait) => asyncWrapper(() => untilOver(wait())),
  asyncUtilTimeout: Number(process.env.OWM_TEST_WAIT ?? 15_000),
  // the whole page as text would bury the message
  getElementError: (message) => new Error(message?.split("\n\nIgnored nodes:")[0] ?? ""),
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// V8's slowest and best compiler (Turbofan) costs more here than its code saves (8 % more
// instructions). Not for files that calculate for long (basemap.test.ts needs a third more
// without it): the flag is the whole process's, and these workers run only app tests.
setFlagsFromString("--no-turbofan");

/**
 * React's development build makes an Error for every element, for the stack in its warnings: a
 * fifth of an app test's instructions. It stops at 10,000 a second by itself, here at none. The
 * warnings still come, with the component's name.
 */
const internals = (React as unknown as Record<string, { recentlyCreatedOwnerStacks?: number }>)
  .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
if (internals?.recentlyCreatedOwnerStacks === undefined)
  throw new Error("React counts its owner stacks elsewhere now: look at jsxDEV in its source");
Object.defineProperty(internals, "recentlyCreatedOwnerStacks", {
  get: () => Number.POSITIVE_INFINITY,
  set() {},
  configurable: true,
});

/** This file's page. A test that timed out goes on, and must not do so on the next file's. */
const page = document;
function stillOpen() {
  if (document !== page) throw new Error("the tests of this page are over");
}

/**
 * Rejects when the test ends. One that timed out goes on: it must stop where it waits, before the
 * next test. An `act()` left hanging, or one that overlaps with the next test's, and React
 * renders nothing more in this file.
 */
let over: Promise<never> | undefined;
let stop = () => {};
const untilOver = <T,>(work: Promise<T>) => (over ? Promise.race([work, over]) : work);

/** React's, for the page of this test. */
export const act = ((callback: () => unknown) => {
  stillOpen();
  let waits = false;
  const scope = testing.act(() => {
    const done = callback();
    waits = done instanceof Promise;
    return waits ? untilOver(done as Promise<unknown>) : done;
  });
  if (waits) {
    const then = scope.then.bind(scope);
    // biome-ignore lint/suspicious/noThenProperty: it has one, this notes the call
    scope.then = (...args) => {
      notAwaited.delete(scope);
      return then(...args);
    };
    notAwaited.add(scope);
  }
  return scope;
}) as typeof testing.act;
/** React ends an `act()` only when somebody awaits it. */
const notAwaited = new Set<PromiseLike<unknown>>();

// The real ones: a spy that calls the method it finds may find itself, and never ends.
const { error } = console;
const { querySelector } = Element.prototype;
const { setImmediate } = globalThis; // (not a test's fake clock)
/** What was scheduled has run. */
const turn = () => new Promise((done) => setImmediate(done));

/** An answer to a request: a Response, or a value sent as JSON. */
type Answer = Response | object;
type Handler = Answer | ((request: Request, url: URL) => Answer | Promise<Answer>);
/**
 * Answers by path: exact (`/api/places/v1/fuel`) or everything below it (`/api/search/*`).
 * The first entry that fits wins, a test's own before the defaults.
 */
export type Routes = Record<string, Handler>;

/** Nothing found, no feeds: for the requests a test isn't about. */
const NOTHING: Routes = {
  "/api/search/*": { type: "FeatureCollection", features: [] },
  // a server with older tiles: the region the app was built with
  "/tiles/region.json": () => new Response(null, { status: 204 }),
  // Traffic is on by default: down, it would put its own notice with a "Try again" on the page,
  // 300 ms after the map, so before or after a test's click.
  "/api/traffic/v1/flow/shapes": { epoch: "", precision: 5, sources: [], features: [] },
  "/api/traffic/v1/flow/speeds": { epoch: "", speeds: [], measuredAt: {} },
  "/api/traffic/v1/events": { type: "FeatureCollection", features: [] },
};

export interface AppOptions {
  /** localStorage, without the `owm:` prefix: `{ language: "de" }`. */
  stored?: Record<string, unknown>;
  routes?: Routes;
  /** The phone's layout (what the app decides from the width, not CSS). */
  mobile?: boolean;
  /** Where the device is, a browser error, or `null` for no answer. Default: Berlin. */
  position?: [number, number] | "denied" | "unavailable" | "timeout" | null;
  /** Starts a clock at this time, which `tick()` moves: for delays and dates. */
  now?: number | string;
  /** The device's time zone ("Europe/Berlin"). Default: the machine's. */
  timeZone?: string;
  /** Opens the app again in the same test: with what it stored. */
  keepStorage?: boolean;
  /** sessionStorage of a tab that is reloaded. */
  tab?: Record<string, string>;
}

export type App = Awaited<ReturnType<typeof openApp>>;

let closeApp: (() => void) | undefined;

/** Ends what the test still does, and closes its app. */
async function endTest() {
  stop();
  await Promise.resolve(); // now they have all ended, and React wants the last one first
  const ignore = () => {};
  for (const scope of [...notAwaited].reverse()) scope.then(ignore, ignore);
  await turn();
  try {
    closeApp?.();
  } finally {
    // what React has scheduled still runs, and after a file's last test the window is gone
    await turn();
    over = undefined;
  }
}

/** Opens the app at a URL (`/?place=…#map=…`) as a fresh page. */
export async function openApp(url = "/", options: AppOptions = {}) {
  const { stored = {}, routes = {}, mobile = false, position = [13.405, 52.52] } = options;
  const { now, timeZone, keepStorage } = options;
  stillOpen();
  if (timeZone) {
    vi.stubEnv("TZ", timeZone);
    onTestFinished(() => void vi.unstubAllEnvs());
  }
  // a new page: modules read the URL and the storage once, when they load
  vi.resetModules();
  vi.doMock("maplibre-gl", () => fakeMapLibre);
  FakeMap.made = [];
  closeApp?.();
  if (!over) {
    over = new Promise((_, reject) => {
      stop = () => reject(new Error("the test is over"));
    });
    over.catch(() => {}); // most tests wait for nothing when they end
  }
  const logged: string[] = [];
  onTestFinished(() => expect(logged, "errors in the console").toEqual([]));
  // before anything is replaced or awaited: a test may end while its app still loads
  closeApp = () => {
    closeApp = undefined;
    try {
      cleanup();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  };
  onTestFinished(endTest);
  if (!keepStorage) {
    localStorage.clear();
    sessionStorage.clear();
  }
  for (const [key, value] of Object.entries(options.tab ?? {})) sessionStorage.setItem(key, value);
  for (const [key, value] of Object.entries(stored))
    localStorage.setItem(`owm:${key}`, JSON.stringify(value));
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void; setViewport(size: object): void };
  };
  happyDOM.setViewport(mobile ? { width: 412, height: 839 } : { width: 1280, height: 720 });
  happyDOM.setURL(new URL(url, "http://localhost:5173").href);
  history.replaceState(null, "", location.href);

  const requests: Request[] = [];
  const table = [...Object.entries(routes), ...Object.entries(NOTHING)];
  const { fetch: download } = globalThis;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    // the shared Rust code (engine-plugin.ts)
    if (String(input).startsWith("data:")) return download(input);
    const request = new Request(
      new URL(String(input instanceof Request ? input.url : input), location.href),
      init,
    );
    requests.push(request);
    const at = new URL(request.url);
    const [, handler] = table.find(([path]) => matches(path, at.pathname)) ?? [];
    // a request given up fails at once, whatever the service still does
    const { signal } = request;
    signal.throwIfAborted();
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
    aborted.catch(() => {}); // after the answer nobody waits for it
    const answer =
      typeof handler === "function" ? await Promise.race([handler(request, at), aborted]) : handler;
    // a service that is down: what every view must cope with
    if (!answer) return new Response("", { status: 503 });
    return answer instanceof Response ? answer.clone() : Response.json(answer);
  });
  // Errors that React or the app only log (a handler or a view that throws) fail the test at its
  // end. But an answer may arrive between two steps of a test, as in a browser: no news.
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (/not wrapped in act|act\(\.\.\.\)/.test(String(args[0]))) return;
    error(...args);
    logged.push(args.map(String).join(" "));
  });
  // the navigation tests run with the old rules and with the shared ones (ci.yml)
  const sharedRules = !!process.env.OWM_SHARED_RULES || stored.sharedNavigationRules === true;
  if (sharedRules) localStorage.setItem("owm:sharedNavigationRules", "true");
  const device = stubDevice(position);
  const speech = stubSpeech();
  if (now !== undefined) {
    // time still passes (so waits work); `tick` skips ahead
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(now) });
  }
  // no layout here: everything has a size, so the app doesn't take it for hidden
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 300, 40),
  );
  // … and nothing covers the map
  document.elementFromPoint = () => document.querySelector(".maplibregl-canvas");
  // the one selector of the app that happy-dom doesn't know
  vi.spyOn(Element.prototype, "querySelector").mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    if (!selector.endsWith(":placeholder-shown")) return querySelector.call(this, selector);
    const fields = this.querySelectorAll<HTMLInputElement>(selector.replace(/:[a-z-]+$/, ""));
    return [...fields].find((field) => !field.value && field.placeholder) ?? null;
  });

  const [
    { App },
    { AppStateProvider, reducer, restoredTrack },
    { DistanceSettings },
    { takeShare },
    { stateFromUrl },
    { languageReady },
    { loadAllViews },
    { loadGl },
    { withFollowed },
  ] = await untilOver(
    Promise.all([
      import("../App.tsx"),
      import("../state.tsx"),
      import("../lib/DistanceSettings.tsx"),
      import("../lib/shareTarget.ts"),
      import("../lib/url.ts"),
      import("../lib/i18n.ts"),
      import("../lib/lazy.ts"),
      import("../map/gl.ts"),
      import("../transit/followed.ts"),
    ]),
  );
  // Once per file it compiles the views: not in a test's waits.
  await untilOver(Promise.all([languageReady, loadAllViews(), loadGl()]));
  // (a drive that begins without them has the old ones)
  if (sharedRules) await untilOver((await import("../engine/core.ts")).loadNav().catch(() => {}));
  // as main.tsx: a share from another app becomes the address and the trip, and a followed GPX
  // track or trip outlives a reload (`keepStorage`)
  const share = takeShare();
  const track = restoredTrack();
  const state = withFollowed({ ...stateFromUrl(location.search), ...(track && { track }) });
  const initial = share?.navigation
    ? reducer(state, { type: "openNavigation", link: share.navigation })
    : share?.trip
      ? reducer(state, { type: "importDirections", trip: share.trip })
      : state;
  // Awaited: the map's style and the views arrive after the first render, and only `act` waits
  // until React has run their effects too (the map's listeners). On its own React puts those
  // off on a busy machine, and a test's first click on the map went nowhere.
  await act(async () =>
    render(
      <StrictMode>
        <AppStateProvider initial={initial}>
          <DistanceSettings>
            <App />
          </DistanceSettings>
        </AppStateProvider>
      </StrictMode>,
    ),
  );

  return {
    get map() {
      const map = FakeMap.made.findLast((m) => !m.removed);
      if (!map) throw new Error("no map");
      return map;
    },
    /** What the app asked for, by path (as in `routes`): the URLs, oldest first. */
    asked: (path: string) =>
      requests.map((r) => new URL(r.url)).filter((at) => matches(path, at.pathname)),
    requests,
    device,
    speech,
    $: <E extends HTMLElement = HTMLElement>(selector: string) =>
      document.querySelector<E>(selector),
    $$: (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)],
  };
}

const matches = (pattern: string, path: string) =>
  pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : path === pattern;

/** The device's position: `move` sends a new fix or error to all watches. */
function stubDevice(start: AppOptions["position"]) {
  let now = start;
  let accuracy: Partial<GeolocationCoordinates> | undefined;
  let ids = 0;
  let asks = 0;
  const watches = new Map<
    number,
    (at: AppOptions["position"], fixed?: GeolocationPosition) => void
  >();
  const listen = (success: PositionCallback, failure?: PositionErrorCallback | null) => {
    return (at: AppOptions["position"], fixed?: GeolocationPosition) => {
      if (typeof at === "string")
        failure?.({
          code: { denied: 1, unavailable: 2, timeout: 3 }[at],
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
          message: "",
        });
      else if (at) success(fixed ?? fix(at, accuracy));
    };
  };
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition: (...args: Parameters<Geolocation["getCurrentPosition"]>) => {
        asks++;
        setTimeout(() => listen(args[0], args[1])(now));
      },
      watchPosition: (...args: Parameters<Geolocation["watchPosition"]>) => {
        const id = ++ids;
        const tell = listen(args[0], args[1]);
        watches.set(id, tell);
        setTimeout(() => watches.has(id) && tell(now));
        return id;
      },
      clearWatch: (id: number) => watches.delete(id),
    } satisfies Partial<Geolocation>,
  });
  return {
    /** How often the app asked for the position once (not the watches). */
    asks: () => asks,
    watching: () => watches.size,
    move: (at: AppOptions["position"], coords?: Partial<GeolocationCoordinates>) =>
      act(async () => {
        now = at;
        accuracy = coords;
        const fixed = Array.isArray(at) ? fix(at, coords) : undefined;
        for (const tell of [...watches.values()]) tell(at, fixed);
      }),
  };
}

/** A voice of the browser; an online one sends what it says to its maker. */
export const voice = (name: string, lang: string, localService = true) => ({
  name,
  lang,
  voiceURI: name,
  localService,
  default: false,
});

/** What the app says aloud, and in which voice. The device has one offline voice, English. */
function stubSpeech() {
  const said: string[] = [];
  let voices = [voice("Chris", "en-US")];
  const calls = {
    said,
    voices: [] as (string | undefined)[],
    cancelled: 0,
    /** The browser's list changes, as when it loads late. */
    load: (list: typeof voices) =>
      act(async () => {
        voices = list;
        speechSynthesis.dispatchEvent(new Event("voiceschanged"));
      }),
  };
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class extends EventTarget {
      text: string;
      lang = "";
      voice: SpeechSynthesisVoice | null = null;
      constructor(text: string) {
        super();
        this.text = text;
      }
    },
  );
  vi.stubGlobal(
    "speechSynthesis",
    Object.assign(new EventTarget(), {
      getVoices: () => voices,
      speak: (utterance: SpeechSynthesisUtterance) => {
        said.push(utterance.text);
        calls.voices.push(utterance.voice?.name);
      },
      cancel: () => calls.cancelled++,
      speaking: false,
      pending: false,
    }),
  );
  return calls;
}

/** A GPS fix as the browser reports it. */
export function fix(at: [number, number], coords: Partial<GeolocationCoordinates> = {}) {
  return {
    timestamp: Date.now(),
    coords: { longitude: at[0], latitude: at[1], accuracy: 5, ...coords },
  } as GeolocationPosition;
}

/** A promise a test resolves itself: for an answer that comes late. */
export function later<T = Response | object>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve: (value: T) => act(async () => resolve(value)) };
}

/** Moves the clock on (`openApp(…, { now })`), running the timers on the way. */
export const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** Press, focus, release, click: what a mouse or a finger does to an element. */
export async function click(el: Element | null | undefined) {
  if (!el) throw new Error("nothing to click");
  if (el.closest("[inert], [hidden]")) throw new Error("not clickable: hidden or inert");
  await act(async () => {
    const init = { bubbles: true, cancelable: true, composed: true, button: 0, detail: 1 };
    el.dispatchEvent(new PointerEvent("pointerdown", init));
    if (el.dispatchEvent(new MouseEvent("mousedown", init))) {
      const target = el.closest<HTMLElement>(
        "button, a[href], input, select, textarea, [tabindex]",
      );
      if (target) target.focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    }
    el.dispatchEvent(new PointerEvent("pointerup", init));
    el.dispatchEvent(new MouseEvent("mouseup", init));
    (el as HTMLElement).click();
  });
}

/** Puts text into a field, as typing it at once (or pasting) does. */
export async function fill(el: Element, text: string) {
  const field = el as HTMLInputElement;
  await act(async () => {
    field.focus();
    // past React's own setter on the element, or it would see no change
    const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value") ?? {};
    set?.call(field, text);
    field.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** Chooses an option of a `<select>` by its text. */
export async function change(select: Element, label: string) {
  const field = select as HTMLSelectElement;
  const chosen = [...field.options].find((o) => o.text.trim() === label);
  if (!chosen) throw new Error(`no "${label}" in ${[...field.options].map((o) => o.text)}`);
  await act(async () => {
    field.value = chosen.value;
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** A key on the focused element (or on the one given). */
export async function press(key: string, el: Element = document.activeElement ?? document.body) {
  await act(async () => {
    const init = { key, bubbles: true, cancelable: true };
    const go = el.dispatchEvent(new KeyboardEvent("keydown", init));
    if (go && key === "Enter" && el.matches("button, a[href]")) (el as HTMLElement).click();
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  });
}

/** The page `goBack` left, and the entries made since: with one, there is nothing ahead. */
let ahead: { state: unknown; url: string; made: { mock: { calls: unknown[] } } } | undefined;

/** The browser's back button. */
export async function goBack() {
  const { state } = history;
  const url = location.href;
  await act(async () => {
    const popped = new Promise((done) => addEventListener("popstate", done, { once: true }));
    history.back();
    ahead = { state, url, made: vi.spyOn(history, "pushState").mockClear() };
    await popped;
  });
}

/** Its forward button, once after `goBack`: happy-dom forgets that page at a `replaceState`. */
export async function goForward() {
  if (!ahead || ahead.made.mock.calls.length) throw new Error("no page ahead");
  const { state, url } = ahead;
  ahead = undefined;
  await act(async () => {
    history.pushState(state, "", url);
    dispatchEvent(new PopStateEvent("popstate", { state }));
  });
}

/** Waits until an element has the focus. */
export const focused = (el: () => Element) =>
  waitFor(() => {
    if (document.activeElement !== el())
      throw new Error(
        `the focus is on ${(document.activeElement?.cloneNode() as Element)?.outerHTML}`,
      );
  });

export const button = (name: string | RegExp) => screen.getByRole("button", { name });
export const box = (name: string | RegExp) =>
  screen.getByRole<HTMLInputElement>("combobox", { name });
export const option = (name: string | RegExp) => screen.findByRole("option", { name });

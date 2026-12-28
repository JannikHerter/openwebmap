import { createHash } from "node:crypto";
import { Window } from "happy-dom";
import { webProgram } from "./bundle-web.ts";
import type { Scheduled } from "./kernel.ts";
import { SimProcess, type Surroundings } from "./process.ts";

export interface PhoneOptions {
  name: string;
  /** Where the site is: the gateway's name on the network. */
  origin: string;
  mobile?: boolean;
  language?: string;
  /** The time zone it is set to: the country's if nothing is said. */
  zone?: string;
  skew?: number;
  at?: [number, number];
}

interface Kept {
  until: number;
  etag: string | null;
  response: Response;
}

type Fix = {
  longitude: number;
  latitude: number;
  speed?: number;
  heading?: number;
  accuracy?: number;
};

/**
 * Somebody's browser with our web app: the real app (bundle-web.ts) in a page without layout and
 * drawing, whose time, network and GPS are the bottle's. Reloading makes a new page, what the
 * app stored and the browser's HTTP cache stay.
 */
export class Phone {
  process: SimProcess | undefined;
  window: Window | undefined;
  online = true;
  visible = true;
  /** Errors the app or React wrote to the console. */
  readonly complaints: string[] = [];
  readonly said: string[] = [];
  private readonly around: Surroundings;
  private readonly options: PhoneOptions;
  private readonly storage = new Map<string, string>();
  private readonly cache = new Map<string, Kept>();
  private readonly watches = new Map<number, (fix: Fix) => void>();
  private fix: Fix | undefined;
  private lastWatch = 0;

  constructor(around: Surroundings, options: PhoneOptions) {
    this.around = around;
    this.options = options;
    if (options.at) this.fix = { longitude: options.at[0], latitude: options.at[1] };
    for (const [key, value] of [["language", options.language ?? "en"]] as const)
      this.storage.set(`owm:${key}`, JSON.stringify(value));
  }

  /** Opens the app at a path (`/?dir=…`) as a fresh page. */
  async open(path = "/"): Promise<void> {
    this.close();
    const { mobile = true, origin } = this.options;
    const window = new Window({
      url: origin + path,
      width: mobile ? 412 : 1280,
      height: mobile ? 839 : 720,
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
        suppressCodeGenerationFromStringsWarning: true,
        disableCSSFileLoading: true,
        handleDisabledFileLoadingAsSuccess: true,
        disableErrorCapturing: true,
        errorCapture: "disabled" as never,
      },
    });
    this.window = window;
    for (const [key, value] of this.storage) window.localStorage.setItem(key, value);
    window.document.body.innerHTML = '<div id="root"></div>';
    const process = new SimProcess(this.around, {
      name: this.options.name,
      entry: "apps/web/src/main.tsx",
      zone: this.options.zone ?? "Europe/Berlin",
      ...(this.options.skew && { skew: this.options.skew }),
      page: {
        context: window as never,
        program: () => webProgram(this.around.patch),
        fill: (process, global) => this.fill(process, global),
      },
    });
    this.process = process;
    await process.start();
  }

  /** The tab is closed, or the browser is killed. */
  close(): void {
    const { process, window } = this;
    if (!process || !window) return;
    this.storage.clear();
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i) as string;
      this.storage.set(key, window.localStorage.getItem(key) as string);
    }
    process.kill();
    this.watches.clear();
    this.process = undefined;
    this.window = undefined;
  }

  get document() {
    if (!this.window) throw new Error(`${this.options.name} has no page open`);
    return this.window.document;
  }

  /** What somebody does: an event of this phone. */
  act(label: string, run: () => void): Promise<void> {
    if (!this.process) throw new Error(`${this.options.name} has no page open`);
    return this.around.kernel.happen(this.process, label, run);
  }

  /** A button, link or option by its name, as somebody would look for it. */
  find(
    name: string | RegExp,
    selector = "button, a[href], [role=option], [role=tab], [role=combobox]",
  ) {
    const fits = (text: string | null | undefined) =>
      !!text && (typeof name === "string" ? text.trim() === name : name.test(text));
    return [...this.document.querySelectorAll(selector)].find(
      (el) =>
        !el.closest("[inert], [hidden]") &&
        (fits(el.getAttribute("aria-label")) ||
          fits(el.textContent) ||
          fits(el.getAttribute("title"))),
    );
  }

  /** Taps something by its name. `false`: it isn't there. */
  async click(name: string | RegExp, selector?: string): Promise<boolean> {
    const el = this.find(name, selector) as unknown as HTMLElement | undefined;
    if (!el) return false;
    await this.act(`clicks ${name}`, () => {
      // what a finger sets off, as the app tests' click does (apps/web/src/test/app.tsx)
      const { PointerEvent, MouseEvent } = this.window as unknown as typeof globalThis;
      const init = { bubbles: true, cancelable: true, composed: true, button: 0, detail: 1 };
      el.dispatchEvent(new PointerEvent("pointerdown", init));
      if (el.dispatchEvent(new MouseEvent("mousedown", init)))
        el.closest<HTMLElement>("button, a[href], input, select, textarea, [tabindex]")?.focus();
      el.dispatchEvent(new PointerEvent("pointerup", init));
      el.dispatchEvent(new MouseEvent("mouseup", init));
      el.click();
    });
    return true;
  }

  /** The text on the page, as one line. */
  text(selector = "#root"): string {
    return [...this.document.querySelectorAll(selector)]
      .map((el) => el.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** Notes what somebody sees and heard: two runs that show different things aren't the same. */
  note(): void {
    if (!this.window) return;
    const { pathname, search } = this.window.location;
    const seen = createHash("sha256")
      .update(`${pathname}${search}\n${this.text()}\n${this.said.join("\n")}`)
      .digest("hex");
    this.around.kernel.note(`${this.options.name} sees ${seen.slice(0, 16)}`);
  }

  /** The stand-in of the map (FakeMap). */
  // biome-ignore lint/suspicious/noExplicitAny: the app tests' FakeMap, in the page's realm
  get map(): any {
    // biome-ignore lint/suspicious/noExplicitAny: as above
    const maps = (this.window as any)?.__maps as any[] | undefined;
    return maps?.findLast((map) => !map.removed);
  }

  /** A new position from the GPS. */
  move(fix: Fix): Promise<void> {
    this.fix = fix;
    return this.act("gps", () => {
      for (const tell of [...this.watches.values()]) tell(fix);
    });
  }

  connection(online: boolean): Promise<void> {
    this.online = online;
    const { window } = this;
    if (!window) return Promise.resolve();
    return this.act(online ? "online" : "offline", () =>
      window.dispatchEvent(new window.Event(online ? "online" : "offline")),
    );
  }

  /** The screen goes off or on. */
  show(visible: boolean): Promise<void> {
    this.visible = visible;
    return this.act(visible ? "visible" : "hidden", () =>
      this.document.dispatchEvent(new (this.window as Window).Event("visibilitychange")),
    );
  }

  private fill(process: SimProcess, global: Record<string, unknown>): void {
    const { kernel } = this.around;
    // biome-ignore lint/suspicious/noExplicitAny: the page's globals are replaced one by one
    const window = this.window as any;
    const define = (object: object, values: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(values))
        Object.defineProperty(object, name, { value, configurable: true, writable: true });
    };
    const getters = (object: object, values: Record<string, () => unknown>) => {
      for (const [name, get] of Object.entries(values))
        Object.defineProperty(object, name, { get, configurable: true });
    };
    const frames = new Map<number, Scheduled>();
    let lastFrame = 0;
    define(window, {
      setImmediate: undefined,
      clearImmediate: undefined,
      requestAnimationFrame: (run: (at: number) => void) => {
        const id = ++lastFrame;
        // the next multiple of a frame; a hidden page draws none, until it is shown
        const wait = () => {
          // counted, as adding up fractions may give the same time again
          let n = Math.floor(((kernel.now - process.startedAt) * 60) / 1000);
          const at = () => process.startedAt + (n * 1000) / 60;
          while (at() <= kernel.now) n++;
          frames.set(
            id,
            kernel.at(this.visible ? at() : kernel.now + 1000, process, "frame", () => {
              if (!this.visible) return wait();
              frames.delete(id);
              run(kernel.now - process.startedAt);
            }),
          );
        };
        wait();
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        const frame = frames.get(id);
        if (frame) frame.cancelled = true;
        frames.delete(id);
      },
      requestIdleCallback: (run: (deadline: object) => void) =>
        (global.setTimeout as (run: () => void, ms: number) => unknown)(
          () => run({ didTimeout: false, timeRemaining: () => 10 }),
          1,
        ),
      cancelIdleCallback: (id: unknown) => (global.clearTimeout as (id: unknown) => void)(id),
      MessageChannel: messageChannel(kernel, process),
      fetch: (input: RequestInfo | URL, init?: RequestInit) => this.fetch(process, input, init),
      speechSynthesis: Object.assign(new window.EventTarget(), {
        getVoices: () => [
          { name: "Chris", lang: "en-US", voiceURI: "Chris", localService: true, default: true },
        ],
        speak: (utterance: { text: string }) => this.said.push(utterance.text),
        cancel() {},
        speaking: false,
        pending: false,
      }),
      SpeechSynthesisUtterance: class extends window.EventTarget {
        text: string;
        constructor(text: string) {
          super();
          this.text = text;
        }
      },
      console: {
        log() {},
        info() {},
        debug() {},
        trace() {},
        warn: (...parts: unknown[]) => process.log(`warn ${words(parts)}`),
        error: (...parts: unknown[]) => {
          this.complaints.push(words(parts));
          process.log(`error ${words(parts)}`);
        },
      },
    });
    getters(window.navigator, {
      onLine: () => this.online,
      language: () => "en-US",
      languages: () => ["en-US"],
      hardwareConcurrency: () => 8,
      geolocation: () => geolocation,
    });
    getters(window.document, {
      hidden: () => !this.visible,
      visibilityState: () => (this.visible ? "visible" : "hidden"),
    });
    const position = (fix: Fix) => ({
      timestamp: process.now(),
      coords: {
        accuracy: 5,
        altitude: null,
        altitudeAccuracy: null,
        speed: null,
        heading: null,
        ...fix,
      },
    });
    const geolocation = {
      getCurrentPosition: (success: (position: object) => void, failure?: (e: object) => void) =>
        kernel.after(200, process, "position", () =>
          this.fix
            ? success(position(this.fix))
            : failure?.({ code: 2, PERMISSION_DENIED: 1, TIMEOUT: 3, message: "" }),
        ),
      watchPosition: (success: (position: object) => void) => {
        const id = ++this.lastWatch;
        this.watches.set(id, (fix) => success(position(fix)));
        kernel.after(200, process, "position", () => {
          if (this.fix) this.watches.get(id)?.(this.fix);
        });
        return id;
      },
      clearWatch: (id: number) => this.watches.delete(id),
    };
    // No layout, as in the app tests (apps/web/src/test/app.tsx): everything has a size and
    // nothing covers the map.
    window.Element.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 300, 40);
    window.document.elementFromPoint = () => window.document.querySelector(".maplibregl-canvas");
    const { querySelector } = window.Element.prototype;
    window.Element.prototype.querySelector = function (this: Element, selector: string) {
      if (!selector.endsWith(":placeholder-shown")) return querySelector.call(this, selector);
      const fields = this.querySelectorAll<HTMLInputElement>(selector.replace(/:[a-z-]+$/, ""));
      return [...fields].find((field) => !field.value && field.placeholder) ?? null;
    };
  }

  /** `fetch` of a browser: addresses of the page's site, no network when offline, and a cache. */
  private async fetch(process: SimProcess, input: RequestInfo | URL, init: RequestInit = {}) {
    const { origin } = this.options;
    const url = new URL(input instanceof Request ? input.url : String(input), `${origin}/`).href;
    const { cache = "default", ...rest } = init;
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    headers.set("accept-encoding", "gzip");
    const kept = method === "GET" ? this.cache.get(url) : undefined;
    init.signal?.throwIfAborted();
    if (kept && cache === "default" && process.now() < kept.until) return kept.response.clone();
    if (kept?.etag && cache !== "reload" && cache !== "no-store")
      headers.set("if-none-match", kept.etag);
    if (!this.online) throw new TypeError("Failed to fetch");
    const response = await process.fetch(url, { ...rest, headers });
    if (method !== "GET" || cache === "no-store") return response;
    const until = freshUntil(response.headers, process.now());
    if (response.status === 304 && kept) {
      kept.until = until;
      return kept.response.clone();
    }
    const etag = response.headers.get("etag");
    if (response.ok && (until > process.now() || etag)) {
      // read whole: an answer that breaks off isn't kept
      const body = await response.arrayBuffer();
      const whole = new Response(body, { status: response.status, headers: response.headers });
      this.cache.set(url, { until, etag, response: whole });
      return whole.clone();
    }
    return response;
  }
}

/** Until when a browser uses an answer without asking again. */
function freshUntil(headers: Headers, now: number): number {
  const control = headers.get("cache-control") ?? "";
  if (/no-store|no-cache/.test(control)) return 0;
  const age = /max-age=(\d+)/.exec(control)?.[1];
  return age ? now + (Number(age) - Number(headers.get("age") ?? 0)) * 1000 : 0;
}

const words = (parts: unknown[]) =>
  parts
    .map((part) =>
      part && typeof part === "object" && "stack" in part ? String(part.stack) : String(part),
    )
    .join(" ")
    .slice(0, 2000);

/** React's scheduler sends itself messages through one of these. */
function messageChannel(kernel: Surroundings["kernel"], process: SimProcess) {
  class Port {
    other: Port | undefined;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage(data: unknown) {
      kernel.after(0, process, "port", () => this.other?.onmessage?.({ data }));
    }
    start() {}
    close() {}
  }
  return class {
    port1 = new Port();
    port2 = new Port();
    constructor() {
      this.port1.other = this.port2;
      this.port2.other = this.port1;
    }
  };
}

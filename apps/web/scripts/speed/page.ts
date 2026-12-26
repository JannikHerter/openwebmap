/**
 * Runs in the page before the app (Playwright's addInitScript, so it must not use anything
 * outside of itself): a clock that only moves when simulate.ts moves it, and WebGL calls that
 * are counted instead of drawn.
 */
/** No timer is due. */
export const NEVER = 1e12;

/** The app's search box, or a trip's start and destination: the app has started. */
export const APP_SEARCH_BOX = '#root [role="combobox"]';
/**
 * Any search box that can be seen. The page itself brings one along (`#first` in index.html), hidden
 * unless the start map is shown. By class and not by a look at its style: that would make the
 * browser work out the styles in the middle of what is measured.
 */
export const SEARCH_BOX = `#first.on [role="combobox"], ${APP_SEARCH_BOX}`;

export interface PageClock {
  /**
   * Moves the clock and runs what is due: these messages of workers, timers in order, then a
   * frame if one is asked for.
   */
  step(now: number, messages?: number[]): Promise<void>;
  /**
   * When the next timer or frame is due, the page's own time, and whether the browser still has to
   * make the frame of the last step.
   */
  peek(): { next: number; now: number; framePending: boolean };
  /** Messages of workers since the last call: their id, and which worker it was (0: the first). */
  sent(): Array<[id: number, worker: number]>;
  map(): unknown;
  counts: { draws: number; vertices: number; uploadedKB: number };
}

export function installClock({ epoch, watch }: { epoch: number; watch: Record<string, string> }) {
  const FRAME = 1000 / 60;
  const NONE = 1e12; // NEVER
  /**
   * Tells the simulation what happens now. A synchronous request: the page stands still until the
   * instructions so far are read.
   */
  const tell = (what: string, about: string) => {
    const request = new XMLHttpRequest();
    request.open("GET", `/__speed/${what}?${encodeURIComponent(about)}`, false);
    request.send();
  };
  /** A look at the clock costs time, or a loop that waits for a time would never end. */
  const LOOK = 0.002;
  const realFrame = window.requestAnimationFrame.bind(window);
  let now = 0;
  const look = () => {
    now += LOOK;
    return now;
  };

  type Timer = { at: number; order: number; run: () => void; every?: number };
  const timers = new Map<number, Timer>();
  let frames = new Map<number, FrameRequestCallback>();
  let ids = 1;
  let lastFrame = -1;
  /** The screen's next turn after the last frame: every 1/60 s, whatever the page does. */
  const nextFrame = () => Math.max(Math.ceil(now / FRAME - 1e-6), lastFrame + 1);
  let framePending = false;
  const add = (run: () => void, ms: number, every?: number) => {
    const id = ids++;
    timers.set(id, { at: now + Math.max(ms, 0), order: id, run, ...(every ? { every } : {}) });
    return id;
  };
  const callback = (handler: unknown, args: unknown[]) => () => {
    if (typeof handler === "function") handler(...args);
  };
  const w = window as unknown as Record<string, unknown>;
  w.setTimeout = (handler: unknown, ms = 0, ...args: unknown[]) =>
    add(callback(handler, args), Number(ms) || 0);
  w.setInterval = (handler: unknown, ms = 0, ...args: unknown[]) => {
    const every = Math.max(Number(ms) || 0, 1);
    return add(callback(handler, args), every, every);
  };
  w.clearTimeout = w.clearInterval = (id: number) => void timers.delete(id);
  w.requestAnimationFrame = (run: FrameRequestCallback) => {
    const id = ids++;
    frames.set(id, run);
    return id;
  };
  w.cancelAnimationFrame = (id: number) => void frames.delete(id);
  w.requestIdleCallback = (run: IdleRequestCallback) =>
    add(() => {
      const end = now + 50;
      run({ didTimeout: false, timeRemaining: () => Math.max(0, end - look()) });
    }, 1);
  w.cancelIdleCallback = (id: number) => void timers.delete(id);
  AbortSignal.timeout = (ms) => {
    const controller = new AbortController();
    add(() => controller.abort(new DOMException("signal timed out", "TimeoutError")), ms);
    return controller.signal;
  };
  performance.now = look;
  const RealDate = Date;
  const start = epoch;
  window.Date = new Proxy(RealDate, {
    construct: (target, args) =>
      Reflect.construct(target, args.length ? args : [Math.floor(start + look())]),
    apply: () => new RealDate(Math.floor(start + look())).toString(),
    get: (target, key) =>
      key === "now" ? () => Math.floor(start + look()) : Reflect.get(target, key),
  });
  Object.defineProperty(RealDate.prototype, "constructor", { value: window.Date });
  Object.defineProperty(Event.prototype, "timeStamp", { get: () => now });

  // an animation would draw frames for as long as it runs, in real time
  const still = new CSSStyleSheet();
  still.replaceSync(
    "*, *::before, *::after, *::backdrop { animation: none !important; transition: none !important; }",
  );
  document.adoptedStyleSheets = [still];

  // the same device everywhere: how many workers MapLibre starts, and what lib/http.ts looks at
  Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => 8 });
  Object.defineProperty(Navigator.prototype, "connection", {
    get: () => Object.assign(new EventTarget(), { effectiveType: "4g", saveData: false }),
  });

  // when in a long task a request goes out
  const realFetch = window.fetch;
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
    if (url.origin === location.origin) tell("sent", url.pathname + url.search);
    return realFetch(input, init);
  };

  // The workers have their own clock: what they send waits until the simulation lets it in, and
  // what they get counts from when it was sent.
  const held = new Map<number, () => void>();
  let sent: Array<[number, number]> = [];
  let workers = 0;
  const letIn = new WeakSet<Event>();
  let posted = false;
  const post = () => {
    if (!posted) tell("posted", "");
    posted = true;
  };
  const RealWorker = window.Worker;
  window.Worker = class extends RealWorker {
    /**
     * The worker that loads the first tiles says every 500 ms that it is alive, and the page gives
     * it up after 3 s without (src/map/startup.ts). It says so in real time, in which a simulated
     * download takes a moment, so here the page's clock says it for the worker until it is done.
     */
    private pulse = 0;
    constructor(url: string | URL, options?: WorkerOptions) {
      post();
      super(url, options);
      const worker = workers++;
      this.addEventListener("message", (event) => {
        if (letIn.has(event)) return;
        event.stopImmediatePropagation();
        if (event.data === "alive") {
          const again = () => {
            const alive = new MessageEvent("message", { data: "alive" });
            letIn.add(alive);
            this.dispatchEvent(alive);
          };
          this.pulse ||= add(again, 500, 500);
          return;
        }
        if (event.data === "done") timers.delete(this.pulse);
        const id = ids++;
        sent.push([id, worker]);
        held.set(id, () => {
          const { data, ports } = event;
          const again = new MessageEvent("message", { data, ports: [...ports] });
          letIn.add(again);
          this.dispatchEvent(again);
        });
      });
    }
    override postMessage(...args: unknown[]) {
      post();
      super.postMessage(...(args as [unknown]));
    }
    override terminate() {
      timers.delete(this.pulse);
      super.terminate();
    }
  };

  // when the things to watch for are there for the first time
  const waiting = new Map(Object.entries(watch));
  const observer = new MutationObserver(() => {
    for (const [name, selector] of waiting) {
      if (!document.querySelector(selector)) continue;
      waiting.delete(name);
      tell("seen", name);
    }
    if (!waiting.size) observer.disconnect();
  });
  // `class`: the page's own search box is there from the start, and shown by one
  if (waiting.size)
    observer.observe(document, { subtree: true, childList: true, attributeFilter: ["class"] });

  // Math.random decides sampling and ids: the same in every run
  let seed = 1;
  Math.random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };

  const counts = { draws: 0, vertices: 0, uploadedKB: 0 };
  const gl = WebGL2RenderingContext.prototype;
  const answers: Record<string, (...args: never[]) => unknown> = {
    getProgramParameter: (_program: unknown, key: number) => (key === gl.LINK_STATUS ? true : 0),
    getAttribLocation: () => -1,
    getUniformLocation: () => null,
    getUniformBlockIndex: () => gl.INVALID_INDEX,
    drawElements: (_mode: number, count: number) => {
      counts.draws++;
      counts.vertices += count;
    },
    drawArrays: (_mode: number, _first: number, count: number) => {
      counts.draws++;
      counts.vertices += count;
    },
    bufferData: (_target: number, data: ArrayBufferView | number | null) => {
      if (data && typeof data === "object") counts.uploadedKB += data.byteLength / 1024;
    },
  };
  for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(gl))) {
    if (typeof value !== "function" || name === "constructor") continue;
    if (!(name in answers) && /^(get|is|create|delete)/.test(name)) continue;
    Object.defineProperty(gl, name, { value: answers[name] ?? (() => {}), writable: true });
  }

  const guarded = (run: () => void) => {
    try {
      run();
    } catch (e) {
      reportError(e);
    }
  };
  const clock: PageClock = {
    async step(to, messages = []) {
      now = Math.max(now, to);
      const frame = nextFrame();
      for (const id of messages) {
        guarded(held.get(id) ?? (() => {}));
        held.delete(id);
        await null;
      }
      for (;;) {
        let due: [number, Timer] | undefined;
        for (const entry of timers) {
          const t = entry[1];
          if (
            t.at <= to &&
            (!due || t.at < due[1].at || (t.at === due[1].at && t.order < due[1].order))
          )
            due = entry;
        }
        if (!due) break;
        const [id, timer] = due;
        if (timer.every) timer.at = Math.max(timer.at + timer.every, to);
        else timers.delete(id);
        if (timer.every && timer.at <= to) timer.at = to + timer.every;
        guarded(timer.run);
        await null;
      }
      if (frames.size && to >= frame * FRAME - 0.001) {
        lastFrame = frame;
        const batch = frames;
        frames = new Map();
        for (const run of batch.values()) {
          guarded(() => run(now));
          await null;
        }
      }
      // the browser's own part of a frame: style, layout, observers
      framePending = true;
      realFrame(() => {
        framePending = false;
      });
    },
    sent() {
      const since = sent;
      sent = [];
      posted = false;
      return since;
    },
    peek() {
      let next = frames.size ? nextFrame() * FRAME : NONE;
      for (const t of timers.values()) if (t.at < next) next = t.at;
      return { next, now, framePending };
    },
    map() {
      const el = document.querySelector(".map") as (Element & Record<string, unknown>) | null;
      const key = el && Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
      let fiber = key
        ? ((el as Record<string, unknown>)[key] as {
            return?: unknown;
            memoizedProps?: { value?: unknown };
          })
        : undefined;
      while (fiber) {
        const value = fiber.memoizedProps?.value as { getStyle?: unknown } | undefined;
        if (value && typeof value.getStyle === "function") return value;
        fiber = fiber.return as typeof fiber;
      }
      return undefined;
    },
    counts,
  };
  (window as unknown as { __clock: PageClock }).__clock = clock;
}

/**
 * Runs the app in a real Chromium, but in simulated time. Everything that happens is a list of
 * events: an answer arrives, a timer is due, a frame is drawn, a key is pressed. After each one
 * the simulation waits until the browser has nothing left to do, counts the instructions that
 * took, and moves the clock by as many ms as the simulated device needs for them. The page's main
 * thread and its workers each have their own clock: one can be busy while the other goes on. So a
 * busy machine makes a run take longer, but doesn't change its result.
 */
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  createSecureServer,
  type Http2SecureServer,
  type Http2ServerRequest,
  type Http2ServerResponse,
} from "node:http2";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  type Browser,
  type BrowserServer,
  type CDPSession,
  chromium,
  devices,
} from "@playwright/test";
import { type Answer, BACKEND, buildFile, localCertificate } from "../gateway.ts";
import { Link } from "./link.ts";
import { APP_SEARCH_BOX, installClock, NEVER, SEARCH_BOX } from "./page.ts";
import { commandLine, processTree, Threads } from "./quiet.ts";
import type { Recording } from "./recording.ts";
import { Schedule, type Waited } from "./schedule.ts";

/** The device and connection a run simulates. */
export interface Device {
  mobile: boolean;
  /** ms from a request to the first byte of its answer */
  rtt: number;
  /** bytes per second */
  bandwidth: number;
  /** instructions a thread runs in a ms */
  speed: number;
}
/** This desktop's main thread runs about 5 million a ms (4.4 GHz); a mid-range phone's a quarter. */
export const DEVICES: Record<"phone" | "desktop", Device> = {
  phone: { mobile: true, rtt: 150, bandwidth: 1_250_000, speed: 1_250_000 },
  desktop: { mobile: false, rtt: 30, bandwidth: 12_500_000, speed: 5_000_000 },
};

/** What a scenario took: ms until each thing its user waits for, and the work counted. */
export interface Sample {
  times: Record<string, number>;
  /** Counted over the whole scenario. Instructions in millions. */
  work: Record<string, number>;
  /** Where the simulated ms went: on the main thread, in workers, on the network, on timers. */
  spent: Record<"main" | Waited, number>;
  /** each request, with its size in bytes */
  requests: Array<[string, number]>;
}

/**
 * Chromium dropped the app's requests because the machine's network changed: a Docker container
 * started or stopped, and there is no network of our own here (scripts/dev/own-network.sh).
 */
export class NetworkChanged extends Error {}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** Lets Node take in what has arrived on its sockets. */
const intake = async () => {
  for (let i = 0; i < 2; i++) await new Promise<void>((done) => setImmediate(done));
};

/** Instructions so far: of the page's main thread, and of each worker by its thread id. */
interface Counts {
  main: number;
  workers: Record<string, number>;
}

/** count.py */
class Counter {
  private readonly process: ChildProcessByStdio<Writable, Readable, null>;
  private readonly lines: AsyncIterator<string>;
  constructor() {
    this.process = spawn("python3", [new URL("count.py", import.meta.url).pathname], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    this.lines = createInterface({ input: this.process.stdout })[Symbol.asyncIterator]();
  }
  async ask(command: string): Promise<string> {
    this.process.stdin.write(`${command}\n`);
    const { value } = await this.lines.next();
    if (typeof value !== "string" || value.startsWith("error"))
      throw new Error(`can't count instructions on this machine (${command}: ${value})`);
    return value;
  }
  async read() {
    return JSON.parse(await this.ask("read")) as Counts;
  }
  close() {
    this.process.kill();
  }
}

export class Simulator {
  /** the page's requests go here, whichever session is running */
  session: Session | undefined;
  dist = "";
  resolving = 0;
  arrived = 0;
  readonly recording: Recording;
  readonly counter = new Counter();
  readonly url: string;
  readonly browser: Browser;
  readonly root: number;
  private readonly server: Http2SecureServer;
  private readonly process: BrowserServer;

  private constructor(
    recording: Recording,
    server: Http2SecureServer,
    process: BrowserServer,
    browser: Browser,
  ) {
    this.recording = recording;
    this.server = server;
    this.process = process;
    this.browser = browser;
    this.root = process.process().pid as number;
    this.url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
    server.on("request", (req, res) => void this.handle(req, res));
    browser.on("disconnected", () => {
      if (this.session) this.session.failure ??= new Error("the browser is gone");
    });
  }

  static async start(recording: Recording): Promise<Simulator> {
    const { key, cert, spki } = localCertificate();
    const server = createSecureServer({ key, cert });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const launching = chromium.launchServer({
      args: [
        `--ignore-certificate-errors-spki-list=${spki}`,
        // a frame is made when the page needs one, not at the screen's next turn
        "--disable-gpu-vsync",
        "--disable-frame-rate-limit",
        // functions are optimized where they run and not next to them, where it would depend on
        // the machine's load from which call on the faster version is there
        "--js-flags=--no-concurrent-recompilation",
      ],
      // or Chromium moves itself out of the caller's cgroup, and nobody can count its CPU time
      env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: "disabled:" },
    });
    let simulator: Simulator;
    try {
      const chrome = await launching;
      const browser = await chromium.connect(chrome.wsEndpoint());
      simulator = new Simulator(recording, server, chrome, browser);
    } catch (e) {
      // it would keep the script running
      server.close();
      throw e;
    }
    try {
      await simulator.counter.ask("probe");
    } catch (e) {
      await simulator.close();
      throw e;
    }
    return simulator;
  }

  async close() {
    this.counter.close();
    await this.browser.close();
    await this.process.close();
    this.server.close();
  }

  private async handle(req: Http2ServerRequest, res: Http2ServerResponse) {
    this.arrived++;
    const session = this.session;
    const path = req.url.split("?")[0] ?? "/";
    const told = /^\/__speed\/(sent|seen|posted)\?(.*)/.exec(req.url);
    if (told && session) {
      await session.told(told[1] as string, decodeURIComponent(told[2] as string));
      res.writeHead(204);
      res.end();
      return;
    }
    if (path === "/__speed/blank" || !session) {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end("<!doctype html><title>blank</title>");
      return;
    }
    let answer: Answer;
    this.resolving++;
    try {
      answer = BACKEND.test(path)
        ? await this.recording.answer(req)
        : buildFile(
            this.dist,
            path,
            /\bbr\b/.test(String(req.headers["accept-encoding"] ?? "")),
            req.headers["if-none-match"],
          );
    } catch (e) {
      session.failure ??= e as Error;
      answer = { status: 502, headers: {}, body: Buffer.alloc(0) };
    } finally {
      this.resolving--;
    }
    if (res.destroyed) return;
    const { status, headers, body } = answer;
    session.request(req, body.length, res, () => {
      if (res.destroyed) return;
      res.writeHead(status, headers);
      res.end(req.method === "HEAD" ? "" : body);
    });
  }
}

/**
 * How long every thread has to sleep before the browser counts as done, in real ms. Longer when
 * it still owes a frame: Chromium waits up to 16.7 ms for the next one, asleep.
 */
const CALM_MS = 6;
const CALM_WITH_FRAME_MS = 25;

/** Timed to the instruction, also in the middle of a long task: name → CSS selector. */
export const WATCHED = { "search box": SEARCH_BOX, "app started": APP_SEARCH_BOX };

const NEW_PAGE = { layouts: 0, styles: 0, draws: 0, vertices: 0, uploadedKB: 0 };

interface PageState {
  next: number;
  now: number;
  sent: Array<[id: number, worker: number]>;
  reached: boolean;
}

/** A request that a worker made: it names the worker's script as where it comes from. */
const ofWorker = ({ headers }: Http2ServerRequest) =>
  headers["sec-fetch-dest"] === "worker" ||
  (headers["sec-fetch-dest"] === "empty" &&
    /^https:\/\/[^/]+\/assets\//.test(headers.referer ?? ""));

/** One visitor: a fresh browser profile that walks through the scenarios. */
export class Session {
  failure: Error | undefined;
  readonly samples: Record<string, Sample> = {};
  readonly viewport: { width: number; height: number };
  private readonly sim: Simulator;
  private readonly device: Device;
  private readonly cdp: CDPSession;
  private readonly threads: Threads;
  private readonly schedule: Schedule;
  private counted: Counts = { main: 0, workers: {} };
  /** requests that a long task sends: after how many of its ms */
  private readonly sentAfter = new Map<string, number>();
  /** while a new page is on its way, the old one doesn't answer */
  private navigating = false;
  private current:
    | {
        sample: Sample;
        from: number;
        waited: Record<Waited, number>;
        before: Record<string, number>;
      }
    | undefined;

  private constructor(
    sim: Simulator,
    device: Device,
    cdp: CDPSession,
    threads: Threads,
    viewport: { width: number; height: number },
  ) {
    this.sim = sim;
    this.device = device;
    this.cdp = cdp;
    this.threads = threads;
    this.viewport = viewport;
    this.schedule = new Schedule(new Link(device.rtt, device.bandwidth));
  }

  /** Runs `visit` in a fresh profile against the build in `dist`. */
  static async run(
    sim: Simulator,
    dist: string,
    device: Device,
    visit: (s: Session) => Promise<void>,
  ): Promise<Session> {
    const context = await sim.browser.newContext({
      ...(device.mobile ? devices["Pixel 7"] : { viewport: { width: 1600, height: 1000 } }),
      locale: "en-US",
      timezoneId: "Europe/Berlin",
      serviceWorkers: "block",
      storageState: {
        cookies: [],
        origins: [
          // the full map, where the app would pick the lite one without a GPU (full-map.ts)
          { origin: sim.url, localStorage: [{ name: "owm:map-detail", value: '"full"' }] },
        ],
      },
    });
    let threads: Threads | undefined;
    try {
      sim.dist = dist;
      sim.session = undefined;
      const page = await context.newPage();
      // starts the renderer process, so that the app's first instruction is counted
      await page.goto(`${sim.url}/__speed/blank`);
      const tree = processTree(sim.root);
      const renderer = await busiest(
        tree.filter((pid) => commandLine(pid).includes("--type=renderer")),
        () => page.evaluate("for (const end = Date.now() + 20; Date.now() < end; );"),
      );
      await page.addInitScript(installClock, { epoch: sim.recording.epoch, watch: WATCHED });
      threads = new Threads(
        tree.filter((pid) => !/--type=(gpu-process|zygote)/.test(commandLine(pid))),
      );
      const cdp = await context.newCDPSession(page);
      await cdp.send("Page.enable");
      await cdp.send("Performance.enable");
      const session = new Session(
        sim,
        device,
        cdp,
        threads,
        page.viewportSize() as { width: number; height: number },
      );
      sim.session = session;
      page.on("requestfailed", (request) => {
        if (request.failure()?.errorText.includes("ERR_NETWORK_CHANGED"))
          session.failure = new NetworkChanged("the machine's network changed during the run");
      });
      page.on("crash", () => {
        session.failure ??= new Error("the page crashed");
      });
      await session.quiet();
      await sim.counter.ask(`open ${renderer}`);
      await visit(session);
      if (session.failure) throw session.failure;
      sim.recording.check();
      return session;
    } finally {
      sim.session = undefined;
      threads?.close();
      await context.close();
    }
  }

  // --- what a scenario does ------------------------------------------------------------------

  /** Everything until the next call belongs to this scenario. */
  async scenario(name: string, run: () => Promise<void>) {
    await this.settled();
    // begins at the same point between two frames, and after what the app does a moment later
    if (this.now) await this.waitUntil(Math.ceil(this.now / 1000 + 1) * 1000);
    const sample: Sample = {
      times: {},
      work: { longest: 0 },
      spent: { main: 0, workers: 0, network: 0, timers: 0 },
      requests: [],
    };
    this.samples[name] = sample;
    this.current = {
      sample,
      from: this.now,
      waited: { ...this.schedule.waited },
      before: await this.totals(),
    };
    await run();
    // what the app does once the user has what they waited for is work too
    await this.settled();
    const after = await this.totals();
    for (const [key, value] of Object.entries(after))
      sample.work[key] = value - (this.current.before[key] ?? 0);
    for (const reason of ["workers", "network", "timers"] as const)
      sample.spent[reason] = this.schedule.waited[reason] - this.current.waited[reason];
    this.current = undefined;
  }

  /** A new page. With a # and otherwise the open one's address, a step in that, as in any browser. */
  async open(path: string) {
    const [page, hash] = path.split("#");
    if (
      hash !== undefined &&
      page === (await this.evaluate("location.pathname + location.search"))
    ) {
      await this.evaluate(`void (location.hash = ${JSON.stringify(hash)})`);
      return;
    }
    await this.navigate(() => this.send("Page.navigate", { url: `${this.sim.url}${path}` }));
  }
  async reload() {
    await this.navigate(() => this.send("Page.reload"));
  }

  /** Waits until this is true in the page (`map` is the map), and notes when that was. */
  async until(name: string, condition: string, timeout = 60_000): Promise<void> {
    const limit = this.now + timeout;
    let idle = 0;
    for (;;) {
      const state = await this.look(condition);
      if (state?.reached) {
        if (this.current) this.current.sample.times[name] = this.now - this.current.from;
        return;
      }
      const moved = this.now < limit && (await this.advance(state, limit));
      // nothing to wait for: give a browser timer that isn't the page's the time to run
      if (!moved && (this.now >= limit || ++idle > 40))
        throw new Error(`"${name}" never came (${Math.round(this.now)} ms): ${condition}`);
      if (!moved) await pause(25);
    }
  }

  /** The page has stopped in the middle of a task to tell something (`tell` in page.ts). */
  async told(what: string, about: string) {
    this.sim.resolving++;
    const main = Number(await this.sim.counter.ask("main"));
    this.sim.resolving--;
    const soFar = (main - this.counted.main) / this.device.speed;
    if (what === "sent") this.sentAfter.set(about, soFar);
    else if (what === "posted") this.schedule.posted(soFar);
    else if (this.current) this.current.sample.times[about] = this.now - this.current.from + soFar;
  }

  async wait(ms: number) {
    await this.waitUntil(this.now + ms);
  }
  private async waitUntil(limit: number) {
    for (;;) {
      const state = await this.look();
      if (this.now >= limit) return;
      if (!(await this.advance(state, limit))) {
        this.schedule.wait(limit, "timers");
        await this.evaluate(`__clock.step(${limit})`);
      }
    }
  }

  /** Until no answer is under way and no timer is due soon. */
  async settled() {
    if (!this.now) return;
    const limit = this.now + 10_000;
    for (;;) {
      const state = await this.look();
      if (!this.schedule.busy && (state?.next ?? NEVER) > this.now + 500) return;
      if (this.now >= limit || !(await this.advance(state, limit))) return;
    }
  }

  /** A browser that has stopped answering (a full disk, a crash) ends the run. */
  private send: CDPSession["send"] = async (method, params) => {
    let timer: NodeJS.Timeout | undefined;
    const silence = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`the browser didn't answer ${method}`)), 120_000);
    });
    try {
      return await Promise.race([this.cdp.send(method, params), silence]);
    } finally {
      clearTimeout(timer);
    }
  };

  /** Runs in the page: `map` is the map. */
  async evaluate<T>(expression: string): Promise<T | undefined> {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression: `(() => { const map = globalThis.__clock?.map(); return (${expression}); })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails)
      throw new Error(`${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value as T | undefined;
  }

  async click(target: string | { x: number; y: number }) {
    const at =
      typeof target === "string"
        ? await this.evaluate<{ x: number; y: number }>(
            `(() => { const el = document.querySelector(${JSON.stringify(target)}); el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
          )
        : target;
    if (!at) throw new Error(`nothing to click: ${target}`);
    const mouse = { ...at, button: "left", clickCount: 1 } as const;
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...mouse });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...mouse });
  }

  /** Something the user does n times at their own pace, however long the page takes for it. */
  private async paced(times: number, ms: number, act: (i: number) => Promise<unknown>) {
    const from = this.now;
    for (let i = 0; i < times; i++) {
      await act(i);
      await this.waitUntil(from + (i + 1) * ms);
    }
  }

  /** 110 ms a key, as `bench` types. */
  async type(text: string) {
    await this.paced(text.length, 110, async (i) => {
      const key = text[i] as string;
      await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, text: key });
      await this.send("Input.dispatchKeyEvent", { type: "keyUp", key });
    });
  }
  async press(key: string) {
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key });
  }

  async wheel(notches: number, at = this.middle()) {
    await this.paced(Math.abs(notches), 40, () =>
      this.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...at,
        deltaX: 0,
        deltaY: notches > 0 ? -120 : 120,
      }),
    );
  }

  /**
   * Drags the map by this many pixels in 20 moves, and holds still before letting go: the map
   * would glide on otherwise, how far depends on a single frame.
   */
  async drag(dx: number, dy: number, at = this.middle()) {
    const send = (type: "mouseMoved" | "mousePressed" | "mouseReleased", part: number) =>
      this.send("Input.dispatchMouseEvent", {
        type,
        x: at.x + dx * part,
        y: at.y + dy * part,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: type === "mouseMoved" ? 0 : 1,
      });
    await send("mousePressed", 0);
    await this.paced(20, 16, (i) => send("mouseMoved", (i + 1) / 20));
    await this.wait(200);
    await send("mouseReleased", 1);
  }

  /** the page's time */
  private get now() {
    return this.schedule.now;
  }

  get mobile() {
    return this.device.mobile;
  }

  /** A point of the map that no panel covers, on a desktop and on a phone. */
  private middle() {
    const { width, height } = this.viewport;
    return this.device.mobile
      ? { x: width / 2, y: height * 0.35 }
      : { x: width * 0.6, y: height / 2 };
  }

  // --- how the time moves --------------------------------------------------------------------

  request(req: Http2ServerRequest, bytes: number, res: Http2ServerResponse, send: () => void) {
    const { url } = req;
    const forWorker = ofWorker(req);
    this.current?.sample.requests.push([url, bytes]);
    const deliver = () => {
      send();
      this.navigating = false;
    };
    // a request of the parser or an import counts from the start of the step
    const after = this.sentAfter.get(url) ?? 0;
    if (!forWorker) this.sentAfter.delete(url);
    const transfer = this.schedule.send(bytes, forWorker ? "worker" : { after }, deliver);
    res.on("close", () => this.schedule.cancel(transfer));
  }

  private async navigate(go: () => Promise<unknown>) {
    this.navigating = true;
    // a new page counts from 0
    if (this.current) Object.assign(this.current.before, NEW_PAGE);
    this.schedule.newPage();
    const before = this.sim.arrived;
    // answers when the page is there, which takes some steps
    go().catch((e) => {
      this.failure ??= e;
    });
    while (this.sim.arrived === before) {
      if (this.failure) throw this.failure;
      await pause(1);
    }
  }

  /** Waits until the browser has done everything it can do without a new event. */
  private async quiet(calmMs = CALM_WITH_FRAME_MS) {
    let arrived = -1;
    for (let still = 0; still < 2; ) {
      await intake();
      const calm = this.threads.still() && !this.sim.resolving && arrived === this.sim.arrived;
      still = calm ? still + 1 : 0;
      arrived = this.sim.arrived;
      if (this.failure) throw this.failure;
      if (still < 2) await pause(calmMs / 2);
    }
  }

  /** Lets the browser finish, adds up what that cost, and asks the page how it stands. */
  private async look(condition = "false"): Promise<PageState | undefined> {
    if (!this.navigating) {
      await this.quiet(CALM_MS);
      const owed = await this.evaluate<boolean>("globalThis.__clock?.peek().framePending ?? true");
      if (owed) await this.quiet();
    } else await this.quiet();
    const counts = await this.sim.counter.read();
    const ms = (now: number, before = 0) => (now - before) / this.device.speed;
    const ran = ms(counts.main, this.counted.main);
    this.schedule.ran(
      ran,
      Object.fromEntries(
        Object.entries(counts.workers).map(([tid, n]) => [tid, ms(n, this.counted.workers[tid])]),
      ),
    );
    if (this.current) {
      const { sample } = this.current;
      sample.spent.main += ran;
      sample.work.longest = Math.max(sample.work.longest as number, ran);
    }
    this.counted = counts;
    if (this.navigating) return;
    const state = await this.evaluate<PageState>(
      `globalThis.__clock && { ...__clock.peek(), sent: __clock.sent(), reached: Boolean(${condition}) }`,
    );
    // a loop that looks at the clock until it is late enough
    if (state) this.schedule.wait(state.now, "timers");
    for (const [id, worker] of state?.sent ?? []) this.schedule.message(id, worker);
    return state;
  }

  /** Moves the clock to the next event and lets it happen. False when there is none. */
  private async advance(state: PageState | undefined, limit: number): Promise<boolean> {
    const step = this.schedule.next(state?.next ?? NEVER, limit);
    if (!step) return false;
    if (step.page && state) await this.evaluate(`__clock.step(${this.now}, [${step.messages}])`);
    return true;
  }

  private async totals(): Promise<Record<string, number>> {
    const { metrics } = await this.send("Performance.getMetrics");
    const metric = (name: string) => metrics.find((m) => m.name === name)?.value ?? 0;
    return {
      main: this.counted.main / 1e6,
      workers: Object.values(this.counted.workers).reduce((sum, n) => sum + n, 0) / 1e6,
      layouts: metric("LayoutCount"),
      styles: metric("RecalcStyleCount"),
      ...(await this.evaluate<Record<string, number>>("globalThis.__clock?.counts")),
    };
  }
}

/** Which of these processes' main thread works during `work`. */
async function busiest(pids: number[], work: () => Promise<unknown>): Promise<number> {
  const time = (pid: number) =>
    Number(readFileSync(`/proc/${pid}/schedstat`, "utf8").split(" ")[0]);
  const before = pids.map(time);
  await work();
  const used = pids.map((pid, i) => time(pid) - (before[i] as number));
  return pids[used.indexOf(Math.max(...used))] as number;
}

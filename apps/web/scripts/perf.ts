/**
 * Map panning benchmark in a real Firefox-engine browser, over WebDriver BiDi (Playwright's
 * patched Firefox wouldn't show what an installed browser with its own graphics setup does).
 * Needs the dev server, because it drives `window.__owmMap`.
 *
 *   pnpm --filter @openwebmap/web perf                 Firefox from PATH
 *   pnpm --filter @openwebmap/web perf zen             Zen (Flatpak)
 *   pnpm --filter @openwebmap/web perf firefox <url>
 *   SIZE=2560x1440 pnpm --filter @openwebmap/web perf zen
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { assertOwnDevServer, devUrl } from "../dev-server.ts";

interface Scenario {
  name: string;
  view: { center: [number, number]; zoom: number; pitch: number; bearing: number };
  /** The camera moves in a circle of this radius. */
  radiusDeg: number;
  ms: number;
}

interface PerfMap {
  loaded(): boolean;
  once(event: "idle", listener: () => void): void;
  jumpTo(options: object): void;
}

const SCENARIOS: Scenario[] = [
  {
    name: "city z14",
    view: { center: [6.9583, 50.9413], zoom: 14, pitch: 0, bearing: 0 },
    radiusDeg: 0.025,
    ms: 6000,
  },
  {
    name: "street z16",
    view: { center: [4.8925, 52.3728], zoom: 16, pitch: 0, bearing: 0 },
    radiusDeg: 0.006,
    ms: 6000,
  },
  {
    name: "region z9",
    view: { center: [6.8, 51.3], zoom: 9, pitch: 0, bearing: 0 },
    radiusDeg: 0.35,
    ms: 6000,
  },
  {
    name: "3D z16",
    view: { center: [6.9583, 50.9413], zoom: 16, pitch: 61, bearing: 20 },
    radiusDeg: 0.004,
    ms: 6000,
  },
];

/** Runs in the page: pans the map on every animation frame and reports frame times. */
async function panAndMeasure(scenario: Scenario): Promise<string> {
  const map = (window as unknown as { __owmMap: PerfMap }).__owmMap;
  map.jumpTo(scenario.view);
  await new Promise<void>((resolve) => {
    if (map.loaded()) return resolve();
    const timeout = setTimeout(resolve, 12_000);
    map.once("idle", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
  const [lon, lat] = scenario.view.center;
  const frames: number[] = [];
  const start = performance.now();
  let last = start;
  await new Promise<void>((resolve) => {
    const tick = (now: number) => {
      frames.push(now - last);
      last = now;
      const progress = (now - start) / scenario.ms;
      if (progress >= 1) return resolve();
      const angle = progress * Math.PI * 4;
      map.jumpTo({
        center: [
          lon + Math.sin(angle) * scenario.radiusDeg,
          lat + (Math.cos(angle) - 1) * scenario.radiusDeg * 0.6,
        ],
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const sorted = frames.slice(2).sort((a, b) => a - b);
  const quantile = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  const total = sorted.reduce((sum, v) => sum + v, 0);
  return JSON.stringify({
    fps: (sorted.length / (total / 1000)).toFixed(1),
    p50: quantile(0.5).toFixed(1),
    p95: quantile(0.95).toFixed(1),
    p99: quantile(0.99).toFixed(1),
    over50ms: sorted.filter((v) => v > 50).length,
    frames: sorted.length,
  });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class Bidi {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: never) => void; reject: (error: Error) => void }
  >();
  private readonly socket: WebSocket;

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        type?: string;
        error?: string;
        message?: string;
        result?: never;
      };
      const call = message.id === undefined ? undefined : this.pending.get(message.id);
      if (!call || message.id === undefined) return;
      this.pending.delete(message.id);
      if (message.type === "error") call.reject(new Error(`${message.error}: ${message.message}`));
      else call.resolve(message.result as never);
    };
  }

  send<T>(method: string, params: object = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve: resolve as (value: never) => void, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(context: string, expression: string): Promise<unknown> {
    const reply = await this.send<{ type: string; result?: { value?: unknown } }>(
      "script.evaluate",
      { expression, target: { context }, awaitPromise: true, resultOwnership: "none" },
    );
    if (reply.type === "exception") throw new Error(`page error in: ${expression.slice(0, 60)}`);
    return reply.result?.value;
  }

  close() {
    this.socket.close();
  }
}

async function connect(port: number): Promise<Bidi> {
  for (let attempt = 0; attempt < 120; attempt++) {
    await wait(250);
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
      });
      return new Bidi(socket);
    } catch {
      // not listening yet
    }
  }
  throw new Error("the browser did not open its WebDriver BiDi port");
}

/** A port nothing listens on now, for the browser's BiDi server: runs in other worktrees
 * don't share one. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function launch(browser: string, profile: string, port: number): ChildProcess {
  const args = ["--headless", "--no-remote", "--profile", profile];
  args.push(`--remote-debugging-port=${port}`);
  return browser === "zen"
    ? spawn("flatpak", ["run", "--command=/app/zen/zen", "app.zen_browser.zen", ...args], {
        stdio: "ignore",
      })
    : spawn("firefox", args, { stdio: "ignore" });
}

const browser = process.argv[2] ?? "firefox";
const url = process.argv[3] ?? `${devUrl}#map=14/50.9413/6.9583`;
if (!process.argv[3]) await assertOwnDevServer(url);
const port = await freePort();
const [width = 1920, height = 1080] = (process.env.SIZE ?? "1920x1080").split("x").map(Number);
// a Flatpak browser can only see its own data directory
const parent = browser === "zen" ? join(homedir(), ".var/app/app.zen_browser.zen/cache") : tmpdir();
mkdirSync(parent, { recursive: true });
const profile = mkdtempSync(join(parent, "owm-perf-"));
writeFileSync(join(profile, "user.js"), 'user_pref("webgl.sanitize-unmasked-renderer", false);\n');
const child = launch(browser, profile, port);
// a browser that dies mid-run must not leave this script waiting forever
const browserExited = new Promise<never>((_, reject) => {
  child.once("exit", (code) => reject(new Error(`the browser exited early (code ${code})`)));
});
browserExited.catch(() => {});

let bidi: Bidi | undefined;
try {
  bidi = await Promise.race([connect(port), browserExited]);
  await bidi.send("session.new", { capabilities: { alwaysMatch: {} } });
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", {
    type: "tab",
  });
  await bidi.send("browsingContext.setViewport", {
    context,
    viewport: { width, height },
  });
  await bidi.send("browsingContext.navigate", { context, url, wait: "complete" });
  for (let attempt = 0; attempt < 160; attempt++) {
    if (await bidi.evaluate(context, "Boolean(window.__owmMap?.getStyle?.())")) break;
    await wait(250);
  }
  await wait(1500);
  const renderer = await bidi.evaluate(
    context,
    `(() => {
      const gl = window.__owmMap.getCanvas().getContext("webgl2");
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    })()`,
  );
  console.log(`${browser}: ${renderer}, ${width}x${height}`);
  console.log("scenario        fps    p50    p95    p99  >50ms  frames");
  for (const scenario of SCENARIOS) {
    const raw = await Promise.race([
      bidi.evaluate(context, `(${panAndMeasure})(${JSON.stringify(scenario)})`),
      browserExited,
    ]);
    const r = JSON.parse(String(raw)) as Record<string, string | number>;
    const cells = [r.fps, r.p50, r.p95, r.p99, r.over50ms, r.frames];
    console.log(scenario.name.padEnd(12), cells.map((cell) => String(cell).padStart(6)).join(" "));
  }
} finally {
  await bidi?.send("session.end").catch(() => {});
  bidi?.close();
  child.kill("SIGTERM");
  await wait(1000);
  // `flatpak run` doesn't pass the signal on to the sandboxed browser
  if (browser === "zen") spawn("pkill", ["-f", "--", `--profile ${profile}`], { stdio: "ignore" });
  await wait(800);
  rmSync(profile, { recursive: true, force: true });
}
process.exit(0);

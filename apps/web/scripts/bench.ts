/**
 * How fast the app feels: page load, panning, wheel or pinch zoom, a jump to an unseen area, search as
 * you type, and a click on a place, timed in a real Chromium on the GPU. Works against any
 * build of the app, the production site included (it finds the map instance through React,
 * so it needs no `window.__owmMap`), and prints medians of several runs.
 *
 *   pnpm --filter @openwebmap/web bench <url> [<url> …] [options]
 *     several URLs: compared, taking turns run by run (each run in the same place for all),
 *     so a machine busy with other work slows all of them alike
 *     --runs=3            repetitions per scenario (each in a place not seen before)
 *     --only=load,search  some scenarios: load, pan, zoom, jump, search, click
 *     --default           load the home page without a #map link in every round
 *     --bps=1250000       download bytes per second (here 10 Mbps), with --rtt
 *     --only=button       one tap on Zoom in, from zoom 13 to 14
 *     --only=route        opt in to a long drive with live traffic, Hamburg → Munich
 *     --rtt=40            adds this many ms to every request (CDP network emulation), for a
 *                         local server that answers in no time; off for a real site. Blocks
 *                         the service worker: its requests would escape the emulation
 *     --cpu=4             slows the CPU down this many times (a mid-range phone ≈ 4)
 *     --mobile            a phone's screen and touch (Pixel 7)
 *     --full-map          the full map where the app would pick the lite one (no GPU: CI),
 *                         as the e2e tests do (full-map.ts)
 *     --out=file.json     also writes the raw numbers, the n-th sample of each URL from
 *                         the same round (bench-compare.ts pairs them)
 *
 * Examples: `bench https://openwebmap.org`, `bench https://localhost:16xxx --rtt=40`
 * (scripts/dev/bench-gateway.sh serves this checkout's build like production: HTTP/2, TLS,
 * Brotli). The dev server's build is not representative: React's development mode and
 * hundreds of single modules.
 *
 * Times are taken in the page (performance.now()), from the input event to what the user
 * sees: suggestions in the list, the place card, the map fully drawn ("idle": every tile
 * of the view loaded and rendered). Frame times are measured while the camera moves.
 */
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { connect } from "node:tls";
import {
  type Browser,
  type BrowserContext,
  chromium,
  devices,
  type Page,
  type Request,
} from "@playwright/test";
import { fullMapStorage } from "./full-map.ts";
import { SEARCH_BOX } from "./speed/page.ts";

const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.slice(2).split("=");
      return [k as string, v ?? "1"];
    }),
);
const targets = process.argv
  .slice(2)
  .filter((a) => !a.startsWith("--"))
  .map((url) => url.replace(/\/$/, ""));
if (!targets.length) {
  console.error(
    "usage: bench <url> [<url> …] [--runs=3] [--only=…] [--rtt=ms] [--cpu=x] [--mobile]",
  );
  process.exit(2);
}
/** A, B, C …: how the output names the URLs. */
const label = (target: string) => String.fromCharCode(65 + targets.indexOf(target));
const runs = Number(args.get("runs") ?? 3);
const only = args.get("only")?.split(",");
const rtt = Number(args.get("rtt") ?? 0);
const bps = Number(args.get("bps") ?? -1);
const home = args.has("default");
const cpu = Number(args.get("cpu") ?? 1);
const mobile = args.has("mobile");
const fullMap = args.has("full-map");
/** Settings → map detail → full on every URL's origin (full-map.ts). */
const fullMapState = {
  cookies: [],
  origins: targets.flatMap((t) => {
    const state = fullMapStorage(t);
    return typeof state === "object" ? state.origins : [];
  }),
};
const want = (name: string) => !only || only.includes(name);

/** Unseen places for each run (a run in a place the tile cache has would measure nothing). */
const CITIES: Array<{ name: string; lon: number; lat: number }> = [
  { name: "Köln", lon: 6.9583, lat: 50.9413 },
  { name: "Amsterdam", lon: 4.8925, lat: 52.3728 },
  { name: "München", lon: 11.5755, lat: 48.1374 },
  { name: "Brussel", lon: 4.3525, lat: 50.8467 },
  { name: "Hamburg", lon: 9.9937, lat: 53.5511 },
  { name: "Leipzig", lon: 12.3747, lat: 51.3397 },
  { name: "Utrecht", lon: 5.1214, lat: 52.0907 },
  { name: "Freiburg", lon: 7.8494, lat: 47.9959 },
  { name: "Gent", lon: 3.7174, lat: 51.0543 },
  { name: "Dresden", lon: 13.7373, lat: 51.0504 },
  { name: "Luxembourg", lon: 6.1296, lat: 49.6116 },
  { name: "Bremen", lon: 8.8017, lat: 53.0793 },
];
const QUERIES: Array<{ text: string; expect: RegExp }> = [
  { text: "Kölner Dom", expect: /Dom/ },
  { text: "Rijksmuseum", expect: /Rijksmuseum/ },
  { text: "Brandenburger Tor", expect: /Brandenburger Tor/ },
  { text: "Atomium", expect: /Atomium/ },
  { text: "Marienplatz München", expect: /Marienplatz/ },
  { text: "Zwinger Dresden", expect: /Zwinger/ },
];
let cityIndex = 0;
const nextCity = () => {
  const city = CITIES[cityIndex++ % CITIES.length];
  if (!city) throw new Error("no city");
  return city;
};

/**
 * Runs in the page before the app: records long tasks, input events (Event Timing, as INP
 * measures them) and frames, and finds the map instance.
 */
function instrument({ searchBox }: { searchBox: string }) {
  type W = typeof window & {
    __bench: {
      longTasks: Array<{ start: number; duration: number }>;
      events: Array<{ name: string; start: number; duration: number; delay: number }>;
      frames: number[] | null;
      firstCombobox?: number;
      firstIdle?: number;
      keys: number[];
      map(): unknown;
    };
  };
  const w = window as W;
  const bench: W["__bench"] = {
    longTasks: [],
    events: [],
    frames: null,
    keys: [],
    map() {
      const own = (window as unknown as { __owmMap?: unknown }).__owmMap;
      if (own) return own;
      // the MapContext.Provider above the map's container holds the instance as its value
      const el = document.querySelector(".map") as (Element & Record<string, unknown>) | null;
      if (!el) return undefined;
      const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
      let fiber = key
        ? (el[key] as { return?: unknown; memoizedProps?: { value?: unknown } })
        : undefined;
      while (fiber) {
        const value = fiber.memoizedProps?.value as { getStyle?: unknown } | undefined;
        if (value && typeof value.getStyle === "function") return value;
        fiber = fiber.return as typeof fiber;
      }
      return undefined;
    },
  };
  w.__bench = bench;
  performance.setResourceTimingBufferSize(100_000);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        bench.longTasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceEventTiming[])
        bench.events.push({
          name: e.name,
          start: e.startTime,
          duration: e.duration,
          delay: e.processingStart - e.startTime,
        });
    }).observe({ type: "event", durationThreshold: 16, buffered: true } as PerformanceObserverInit);
  } catch {
    // an engine without these entry types
  }
  document.addEventListener("keydown", () => bench.keys.push(performance.now()), true);
  const tick = (now: number) => {
    if (bench.frames) bench.frames.push(now);
    // The animation timestamp can predate the work that put the input on screen by
    // a whole long task. Time readiness when we observe it, frame gaps on the timeline.
    if (bench.firstCombobox === undefined && document.querySelector(searchBox))
      bench.firstCombobox = performance.now();
    if (bench.firstIdle === undefined) {
      const map = bench.map() as { loaded(): boolean; areTilesLoaded(): boolean } | undefined;
      if (map?.loaded() && map.areTilesLoaded()) bench.firstIdle = performance.now();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

interface Sample {
  [metric: string]: number;
}
/** Per URL, per scenario. */
const results = new Map<string, Map<string, Sample[]>>();
const record = (target: string, scenario: string, sample: Sample) => {
  const byScenario = results.get(target) ?? new Map<string, Sample[]>();
  results.set(target, byScenario);
  const list = byScenario.get(scenario) ?? [];
  list.push(sample);
  byScenario.set(scenario, list);
  const cells = Object.entries(sample).map(([k, v]) => `${k}=${Math.round(v)}`);
  console.log(`  ${label(target)} ${scenario.padEnd(9)} ${cells.join("  ")}`);
};

const gpu = existsSync("/dev/dri/renderD128");

/**
 * The local server's certificate (Caddy's `tls internal`), trusted by its key: Chrome caches
 * nothing and runs no service worker from a site whose certificate it doesn't trust, so
 * ignoring certificate errors would measure every load as a first one.
 */
async function localCertificate(url: URL): Promise<string | undefined> {
  if (url.protocol !== "https:" || !/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return;
  return new Promise((resolve) => {
    const socket = connect(
      {
        host: url.hostname,
        port: Number(url.port || 443),
        // no name for an address (bench-server.ts): TLS has none for it
        ...(url.hostname === "localhost" ? { servername: url.hostname } : {}),
        rejectUnauthorized: false,
      },
      () => {
        const cert = new X509Certificate(socket.getPeerCertificate().raw);
        const spki = cert.publicKey.export({ type: "spki", format: "der" });
        socket.end();
        resolve(createHash("sha256").update(spki).digest("base64"));
      },
    );
    socket.on("error", () => resolve(undefined));
  });
}
const spkis = (await Promise.all(targets.map((t) => localCertificate(new URL(t))))).filter(Boolean);
const browser: Browser = await chromium.launch({
  args: [
    ...(gpu ? ["--use-angle=gl-egl", "--ignore-gpu-blocklist"] : []),
    ...(spkis.length ? [`--ignore-certificate-errors-spki-list=${spkis.join(",")}`] : []),
  ],
});

async function newPage(): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    ...(mobile ? devices["Pixel 7"] : { viewport: { width: 1600, height: 1000 } }),
    ...(fullMap ? { storageState: fullMapState } : {}),
    locale: "en-US",
    // the service worker's own requests don't get the emulated latency (see --rtt)
    serviceWorkers: rtt || bps > 0 ? "block" : "allow",
  });
  await context.addInitScript(instrument, { searchBox: SEARCH_BOX });
  const page = await context.newPage();
  if (rtt || bps > 0 || cpu > 1) {
    const cdp = await context.newCDPSession(page);
    if (rtt || bps > 0)
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: rtt,
        downloadThroughput: bps,
        uploadThroughput: -1,
      });
    if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  }
  return { context, page };
}

/** Waits in the page until the map has drawn every tile of the view: ms since `since`, -1 if it
 * didn't within `timeout`. */
async function untilIdle(page: Page, since: number, timeout = 30_000): Promise<number> {
  return page.evaluate(
    ({ since, timeout }) =>
      new Promise<number>((resolve) => {
        const bench = (window as unknown as { __bench: { map(): unknown } }).__bench;
        const map = bench.map() as {
          loaded(): boolean;
          areTilesLoaded(): boolean;
          isMoving(): boolean;
        };
        const stop = performance.now() + timeout;
        // a frame in which nothing moves and nothing is missing (MapLibre's "idle" fires
        // only once per change and may have fired before this was called)
        const check = () => {
          const now = performance.now();
          if (!map.isMoving() && map.loaded() && map.areTilesLoaded()) return resolve(now - since);
          // never settled: no time (the medians leave it out)
          if (now > stop) return resolve(-1);
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
    { since, timeout },
  );
}

const now = (page: Page) => page.evaluate(() => performance.now());

type ClickTimer = { __benchClick: number; __benchVisible: Promise<number> };

/** Start watching at the click itself. Its first frame can precede Playwright returning. */
async function afterClick(
  page: Page,
  selector = 'article, [role="article"]',
): Promise<() => Promise<number>> {
  await page.evaluate((selector) => {
    const w = window as unknown as ClickTimer;
    w.__benchVisible = new Promise((resolve) => {
      let frame = 0;
      const timer = setTimeout(() => {
        cancelAnimationFrame(frame);
        resolve(-1);
      }, 15_000);
      const check = () => {
        if (document.querySelector(selector)) {
          clearTimeout(timer);
          resolve(performance.now() - w.__benchClick);
        } else frame = requestAnimationFrame(check);
      };
      document.addEventListener(
        "click",
        (e) => {
          w.__benchClick = e.timeStamp;
          frame = requestAnimationFrame(check);
        },
        { capture: true, once: true },
      );
    });
  }, selector);
  return () => page.evaluate(() => (window as unknown as ClickTimer).__benchVisible);
}

async function mapReady(page: Page) {
  await page.waitForFunction(
    () => {
      const map = (window as unknown as { __bench: { map(): unknown } }).__bench.map() as
        | { loaded(): boolean }
        | undefined;
      return map?.loaded();
    },
    undefined,
    { timeout: 60_000 },
  );
}

async function jumpTo(page: Page, view: object) {
  await page.evaluate((view) => {
    const map = (window as unknown as { __bench: { map(): unknown } }).__bench.map() as {
      jumpTo(v: object): void;
    };
    map.jumpTo(view);
  }, view);
}

/** Starts recording frames and clears the event lists. */
async function startFrames(page: Page) {
  await page.evaluate(() => {
    const b = (
      window as unknown as {
        __bench: { frames: number[] | null; longTasks: unknown[]; events: unknown[] };
      }
    ).__bench;
    b.frames = [];
    b.longTasks.length = 0;
    b.events.length = 0;
  });
}

/** Frame stats since startFrames (up to `until`, a performance.now() time), and long tasks. */
async function stopFrames(page: Page, until?: number) {
  return page.evaluate((until) => {
    const b = (
      window as unknown as {
        __bench: {
          frames: number[] | null;
          longTasks: Array<{ start: number; duration: number }>;
          events: Array<{ name: string; duration: number }>;
        };
      }
    ).__bench;
    const stamps = (b.frames ?? []).filter((t) => until === undefined || t <= until);
    b.frames = null;
    const gaps = stamps
      .slice(1)
      .map((t, i) => t - (stamps[i] as number))
      .sort((x, y) => x - y);
    const q = (p: number) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] ?? 0;
    return {
      frameP50: q(0.5),
      frameP95: q(0.95),
      frameMax: gaps[gaps.length - 1] ?? 0,
      longTaskMs: b.longTasks.reduce((s, t) => s + t.duration, 0),
      inputMax: Math.max(0, ...b.events.map((e) => e.duration)),
    };
  }, until);
}

/** Resource timing of tile requests made after `since`. */
async function tileRequests(page: Page, since: number) {
  return page.evaluate((since) => {
    const tiles = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter(
      (e) => e.startTime >= since && /\/tiles\//.test(e.name),
    );
    const durations = tiles.map((e) => e.duration).sort((a, b) => a - b);
    return {
      tiles: tiles.length,
      tileMs: durations[Math.floor(durations.length / 2)] ?? 0,
      tileKB: tiles.reduce((s, e) => s + e.transferSize, 0) / 1024,
    };
  }, since);
}

// ---------------------------------------------------------------------------------------------

// The page's resource timing buffer omits requests in dedicated workers.
// Keep the map URLs in --out so an A/B can check the same ranges, glyphs and sprite.
const mapRequests: Record<string, string[][]> = {};

async function benchLoad() {
  console.log("load: a fresh browser (cold), then a reload (warm cache, service worker)");
  for (let i = 0; i < runs; i++) {
    const city = nextCity();
    for (const target of i % 2 ? targets.toReversed() : targets) {
      const { context, page } = await newPage();
      const map: Request[] = [];
      page.on("request", (request) => {
        if (/\/(tiles|map-assets|map-sprites)\//.test(request.url())) map.push(request);
      });
      for (const kind of ["cold", "warm"] as const) {
        map.length = 0;
        const url = home ? `${target}/` : `${target}/#map=15/${city.lat}/${city.lon}`;
        if (kind === "cold") await page.goto(url, { waitUntil: "commit" });
        else await page.reload({ waitUntil: "commit" });
        await mapReady(page);
        await untilIdle(page, 0, 30_000);
        const { origin, ...m } = await page.evaluate(() => {
          const b = (
            window as unknown as {
              __bench: {
                firstCombobox?: number;
                firstIdle?: number;
                longTasks: Array<{ duration: number; start: number }>;
              };
            }
          ).__bench;
          const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0;
          const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
          const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
          const js = resources.filter((r) => /\.m?js(\?|$)/.test(r.name));
          // a map that never drew: no times (the medians leave out -1)
          const idle = b.firstIdle ?? Number.POSITIVE_INFINITY;
          const drawn = (value: number) => (b.firstIdle === undefined ? -1 : value);
          return {
            origin: performance.timeOrigin,
            fcp,
            searchBox: b.firstCombobox ?? -1,
            mapDrawn: drawn(idle),
            jsKB:
              (js.reduce((s, r) => s + r.transferSize, 0) + 0) / 1024 +
              (nav?.transferSize ?? 0) / 1024,
            requests: drawn(resources.filter((r) => r.startTime <= idle).length),
            tilesBeforeDrawn: drawn(
              resources.filter((r) => r.startTime <= idle && /\/tiles\//.test(r.name)).length,
            ),
            longTaskMs: drawn(
              b.longTasks.filter((t) => t.start <= idle).reduce((s, t) => s + t.duration, 0),
            ),
          };
        });
        const urls = map.map((r) => r.url().slice(target.length)).sort();
        const key = `${target} ${kind}`;
        mapRequests[key] ??= [];
        mapRequests[key].push(urls);
        if (m.mapDrawn >= 0) {
          const tiles = map.filter(
            (r) => r.url().includes("/tiles/") && r.timing().startTime <= origin + m.mapDrawn,
          );
          m.requests += tiles.length - m.tilesBeforeDrawn;
          m.tilesBeforeDrawn = tiles.length;
        }
        record(target, `load-${kind}`, m);
      }
      await context.close();
    }
  }
}

/**
 * A page with the map for each URL; `run` is called `runs` times for each, taking turns, with
 * the same place (a city not seen before) for all URLs in a round.
 */
async function eachRun(
  run: (page: Page, target: string, city: (typeof CITIES)[number], i: number) => Promise<void>,
) {
  const pages: Array<{ target: string; context: BrowserContext; page: Page }> = [];
  const start = CITIES[CITIES.length - 1] as (typeof CITIES)[number];
  for (const target of targets) {
    const { context, page } = await newPage();
    await page.goto(`${target}/#map=12/${start.lat}/${start.lon}`);
    await mapReady(page);
    await untilIdle(page, 0);
    pages.push({ target, context, page });
  }
  for (let i = 0; i < runs; i++) {
    const city = nextCity();
    for (const { target, page } of i % 2 ? pages.toReversed() : pages)
      await run(page, target, city, i);
  }
  for (const { context } of pages) await context.close();
}

async function benchPan() {
  // Keep the entire gesture on screen. Dragging 700 px off a phone's edge can leave
  // MapLibre waiting for the release, making every subsequent view time out.
  const distance = mobile ? 200 : 700;
  console.log(`pan: drag the map ${distance} px at zoom 15 in a city not seen before`);
  await eachRun(async (page, target, city) => {
    const vp = page.viewportSize() ?? { width: 1600, height: 1000 };
    {
      await jumpTo(page, { center: [city.lon, city.lat], zoom: 15, pitch: 0, bearing: 0 });
      await untilIdle(page, 0);
      const cx = vp.width * 0.6;
      const cy = vp.height / 2;
      const touch = mobile ? await page.context().newCDPSession(page) : undefined;
      await startFrames(page);
      const t0 = await now(page);
      if (touch) {
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: cx, y: cy }],
        });
      } else {
        await page.mouse.move(cx, cy);
        await page.mouse.down();
      }
      for (let s = 1; s <= 20; s++) {
        const x = cx - (s * distance) / 20;
        const y = cy - (s * distance) / 70;
        if (touch)
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x, y }],
          });
        else await page.mouse.move(x, y);
        await page.waitForTimeout(16);
      }
      if (touch)
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      else await page.mouse.up();
      const released = await now(page);
      const settle = await untilIdle(page, released);
      const frames = await stopFrames(page);
      record(target, "pan", { ...frames, settleMs: settle, ...(await tileRequests(page, t0)) });
      await touch?.detach();
    }
  });
}

async function benchZoom(kind: "zoom" | "button") {
  console.log(
    kind === "button"
      ? "button: Zoom in once from zoom 13"
      : mobile
        ? "zoom: spread two fingers at the centre, from zoom 13"
        : "zoom: ten wheel notches in at the middle, from zoom 13",
  );
  await eachRun(async (page, target, city) => {
    const vp = page.viewportSize() ?? { width: 1600, height: 1000 };
    {
      await jumpTo(page, { center: [city.lon, city.lat], zoom: 13, pitch: 0, bearing: 0 });
      await untilIdle(page, 0);
      const button = page.getByRole("button", { name: "Zoom in", exact: true });
      const pinch =
        kind === "zoom" && mobile ? await page.context().newCDPSession(page) : undefined;
      if (kind === "button") await button.waitFor();
      else if (!pinch) await page.mouse.move(vp.width * 0.6, vp.height / 2);
      await startFrames(page);
      let t0: number;
      if (kind === "button") {
        // Count from activation, excluding Playwright's own wait for a stable button.
        t0 = await button.evaluate((el: HTMLElement) => {
          const start = performance.now();
          el.click();
          return start;
        });
      } else if (pinch) {
        // A wheel in phone emulation moves less than one level, so no new tiles arrive.
        const fingers = (span: number) => [
          { id: 1, x: vp.width / 2 - span, y: vp.height / 2 },
          { id: 2, x: vp.width / 2 + span, y: vp.height / 2 },
        ];
        t0 = await now(page);
        await pinch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: fingers(30),
        });
        for (let i = 1; i <= 20; i++) {
          await pinch.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: fingers(30 + 6 * i),
          });
          await page.waitForTimeout(16);
        }
        // Hold the final distance past MapLibre's 160 ms inertia window so every run
        // ends at the same zoom, independent of the frame rate.
        await page.waitForTimeout(175);
        await pinch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await pinch.detach();
      } else {
        t0 = await now(page);
        for (let n = 0; n < 10; n++) {
          await page.mouse.wheel(0, -120);
          await page.waitForTimeout(40);
        }
      }
      const settle = await untilIdle(page, t0);
      const zoom = await page.evaluate(() =>
        (
          (window as unknown as { __bench: { map(): unknown } }).__bench.map() as {
            getZoom(): number;
          }
        ).getZoom(),
      );
      const frames = await stopFrames(page);
      record(target, kind, {
        ...frames,
        toSharpMs: settle,
        zoomTo: zoom * 100,
        ...(await tileRequests(page, t0)),
      });
    }
  });
}

async function benchJump() {
  console.log("jump: the camera jumps to a city not seen before (zoom 16): time to a full map");
  await eachRun(async (page, target, city) => {
    {
      const t0 = await now(page);
      await jumpTo(page, { center: [city.lon, city.lat], zoom: 16, pitch: 0, bearing: 0 });
      const ms = await untilIdle(page, t0);
      record(target, "jump", { toSharpMs: ms, ...(await tileRequests(page, t0)) });
    }
  });
}

/** A fresh trip in each run, so a preceding result can't supply the summary or the road line. */
async function benchRoute() {
  console.log("route: Your location (Hamburg) → Munich, driving");
  for (let i = 0; i < runs; i++) {
    for (const target of i % 2 ? targets.toReversed() : targets) {
      const { context, page } = await newPage();
      await context.grantPermissions(["geolocation"]);
      await context.setGeolocation({ longitude: 9.9937, latitude: 53.5511 });
      await page.goto(`${target}/?dir=;11.5755,48.1374&names=|Munich&mode=auto`);
      await mapReady(page);
      await untilIdle(page, 0);
      await page.getByRole("combobox", { name: "Start", exact: true }).click();
      const here = page.getByRole("option", { name: "Your location" });
      await here.waitFor();
      // Resource Timing can omit requests cancelled by a rerender. Count them when sent.
      let routeCalls = 0;
      const pending = new Set<Request>();
      let drained: (() => void) | undefined;
      let httpErrors = 0;
      const isRoute = (url: string) => {
        const path = new URL(url).pathname;
        return path.startsWith("/api/route/") || path === "/api/traffic/v1/events/along";
      };
      page.on("request", (req) => {
        if (!isRoute(req.url())) return;
        routeCalls++;
        pending.add(req);
      });
      // A cancellation after headers can leave Playwright's response.finished() pending.
      const finish = (req: Request) => {
        if (pending.delete(req) && !pending.size) drained?.();
      };
      page.on("requestfinished", finish);
      page.on("requestfailed", finish);
      page.on("response", (res) => {
        if (isRoute(res.url()) && res.status() >= 400) {
          httpErrors++;
          console.warn(
            `  ${label(target)} HTTP ${res.status()} for ${new URL(res.url()).pathname}`,
          );
        }
      });
      const summary = await afterClick(page, ".route-summary");
      await startFrames(page);
      await here.click();
      const summaryMs = await summary();
      if (summaryMs < 0) throw new Error(`No driving route at ${target}`);
      const clicked = await page.evaluate(() => (window as unknown as ClickTimer).__benchClick);
      const toSharpMs = await untilIdle(page, clicked);
      // A late comparison can start another report lookup after the map is sharp.
      // Let the page apply each batch of responses before counting the final calls.
      do {
        if (pending.size)
          await new Promise<void>((done) => {
            drained = done;
          });
        await page.evaluate(
          () =>
            new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            ),
        );
      } while (pending.size);
      const frames = await stopFrames(page);
      record(target, "route", { summaryMs, toSharpMs, routeCalls, httpErrors, ...frames });
      await context.close();
    }
  }
}

async function benchSearch() {
  console.log("search: type a name (110 ms a key), then pick the first suggestion");
  await eachRun(async (page, target, _city, i) => {
    const box = page.getByRole("combobox").first();
    {
      const query = QUERIES[i % QUERIES.length] as (typeof QUERIES)[number];
      await box.click();
      await box.fill("");
      // what an empty box lists (recent and saved places) isn't a suggestion for the query
      const before = await page.getByRole("option").allTextContents();
      await page.evaluate(() => {
        (window as unknown as { __bench: { keys: number[] } }).__bench.keys.length = 0;
      });
      await startFrames(page);
      // records when the first suggestion and the expected one appear
      const watcher = page.evaluate(
        ({ pattern, before }) =>
          new Promise<{ first: number; match: number }>((resolve) => {
            const re = new RegExp(pattern);
            const listed = new Set(before);
            let first = 0;
            let done = false;
            const check = () => {
              if (done) return;
              const options = [...document.querySelectorAll('[role="option"]')].filter(
                (o) => !listed.has(o.textContent ?? ""),
              );
              if (options.length && !first) first = performance.now();
              if (options.some((o) => re.test(o.textContent ?? "")))
                return resolve({ first, match: performance.now() });
              requestAnimationFrame(check);
            };
            requestAnimationFrame(check);
            setTimeout(() => {
              // no polling on this page for the rounds after
              done = true;
              resolve({ first, match: 0 });
            }, 15_000);
          }),
        { pattern: query.expect.source, before },
      );
      // Playwright puts its delay before a non-US character and after an ASCII key.
      // Keep the same cadence either side of the ö in Kölner Dom.
      for (const char of query.text) {
        await page.keyboard.type(char);
        await page.waitForTimeout(110);
      }
      const seen = await watcher;
      const keys = await page.evaluate(
        () => (window as unknown as { __bench: { keys: number[] } }).__bench.keys,
      );
      const firstKey = keys[0] ?? 0;
      const lastKey = keys[keys.length - 1] ?? 0;
      const typing = await stopFrames(page);
      const typed = {
        firstSuggestMs: seen.first ? seen.first - firstKey : -1,
        keyInputMax: typing.inputMax,
      };
      if (!seen.match) {
        console.log(`  ${label(target)} search    no suggestion matched ${query.expect}`);
        record(target, "search", { ...typed, afterLastKeyMs: -1, cardMs: -1, mapThereMs: -1 });
        await page.keyboard.press("Escape");
        return;
      }
      // pick it: the place card, then the camera's flight and the map drawn there
      const option = page.getByRole("option").filter({ hasText: query.expect }).first();
      const clicked = await now(page);
      const cardShown = await afterClick(page);
      await option.click();
      const card = await cardShown();
      const flown = await untilIdle(page, clicked);
      record(target, "search", {
        ...typed,
        afterLastKeyMs: Math.max(0, seen.match - lastKey),
        cardMs: card,
        mapThereMs: flown,
      });
      await page.keyboard.press("Escape");
    }
  });
}

async function benchClick() {
  console.log("click: a named place on the map (zoom 17.5): its card, and its photo if it has one");
  await eachRun(async (page, target, city) => {
    {
      await jumpTo(page, { center: [city.lon, city.lat], zoom: 17.5, pitch: 0, bearing: 0 });
      // All tiles can be loaded a few frames before any labels have been placed.
      // Wait for MapLibre's idle event before looking for a place to click.
      const spot = await page.evaluate(async () => {
        const map = (window as unknown as { __bench: { map(): unknown } }).__bench.map() as {
          getLayer(id: string): unknown;
          queryRenderedFeatures(o: object): Array<{
            geometry: { type: string; coordinates: [number, number] };
            properties: Record<string, unknown>;
          }>;
          project(c: [number, number]): { x: number; y: number };
          getCanvas(): HTMLCanvasElement;
          once(type: "idle", listener: () => void): void;
          triggerRepaint(): void;
        };
        if (!map.getLayer("pois")) return undefined;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("map never became idle")), 30_000);
          map.once("idle", () => {
            clearTimeout(timer);
            resolve();
          });
          map.triggerRepaint();
        });
        const rect = map.getCanvas().getBoundingClientRect();
        const pois = map
          .queryRenderedFeatures({ layers: ["pois"] })
          .filter((f) => f.geometry.type === "Point" && f.properties.name)
          .map((f) => ({ name: String(f.properties.name), p: map.project(f.geometry.coordinates) }))
          // away from the panels on the left and the controls at the edges
          .filter(
            ({ p }) =>
              p.x > rect.width * 0.4 &&
              p.x < rect.width * 0.85 &&
              p.y > 150 &&
              p.y < rect.height - 150,
          );
        const poi = pois[0];
        return poi ? { name: poi.name, x: rect.left + poi.p.x, y: rect.top + poi.p.y } : undefined;
      });
      if (!spot) {
        console.log(`  ${label(target)} click     no named place in view at ${city.name}`);
        // no times, but a sample: the n-th sample of every URL stays the same round
        record(target, "click", { placeCardMs: -1, photoMs: -1, clickInputMs: -1 });
        return;
      }
      await startFrames(page);
      const clicked = await now(page);
      const cardShown = await afterClick(page);
      await page.mouse.click(spot.x, spot.y);
      const card = await cardShown();
      // the card's photo, when the place has one
      const photo = await page
        .evaluate(
          (since) =>
            new Promise<number>((resolve) => {
              const stop = setTimeout(() => resolve(-1), 6000);
              const check = () => {
                const img = document.querySelector("article img") as HTMLImageElement | null;
                if (img?.complete && img.naturalWidth > 0) {
                  clearTimeout(stop);
                  return resolve(performance.now() - since);
                }
                requestAnimationFrame(check);
              };
              check();
            }),
          clicked,
        )
        .catch(() => -1);
      const input = await stopFrames(page);
      record(target, "click", { placeCardMs: card, photoMs: photo, clickInputMs: input.inputMax });
      await page.keyboard.press("Escape");
    }
  });
}

/** The browser's protocol and renderer, for --out. */
let setup = "";
try {
  const { page, context } = await newPage();
  await page.goto(`${targets[0]}/#map=12/50.94/6.95`);
  await mapReady(page);
  const renderer = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    return gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : "-";
  });
  const protocol = await page.evaluate(
    () =>
      (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming)
        ?.nextHopProtocol,
  );
  await context.close();
  for (const target of targets) console.log(`${label(target)}: ${target}`);
  setup = `${protocol}, ${renderer}${fullMap ? ", full map" : ""}`;
  console.log(
    `${protocol}, ${renderer}${rtt ? `, +${rtt} ms per request` : ""}${cpu > 1 ? `, CPU ÷${cpu}` : ""}${mobile ? ", Pixel 7" : ""}, ${runs} runs`,
  );
  if (want("load")) await benchLoad();
  if (want("pan")) await benchPan();
  if (want("zoom")) await benchZoom("zoom");
  if (only?.includes("button")) await benchZoom("button");
  if (want("jump")) await benchJump();
  if (want("search")) await benchSearch();
  if (want("click")) await benchClick();
  if (only?.includes("route")) await benchRoute();
} finally {
  await browser.close();
}

console.log("\nmedians");
const summary: Record<string, Record<string, Record<string, number>>> = {};
const scenarios = [...new Set([...results.values()].flatMap((m) => [...m.keys()]))];
for (const scenario of scenarios) {
  for (const target of targets) {
    const samples = results.get(target)?.get(scenario) ?? [];
    const metrics = Object.keys(samples[0] ?? {});
    const medians: Record<string, number> = {};
    for (const metric of metrics) {
      const values = samples
        .map((s) => s[metric] as number)
        .filter((v) => v >= 0)
        .sort((a, b) => a - b);
      medians[metric] = values[Math.floor((values.length - 1) / 2)] ?? -1;
    }
    summary[target] = { ...summary[target], [scenario]: medians };
    const cells = Object.entries(medians).map(([k, v]) => `${k}=${Math.round(v)}`);
    console.log(`  ${label(target)} ${scenario.padEnd(9)} ${cells.join("  ")}`);
  }
}
const out = args.get("out");
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  const raw = Object.fromEntries(
    [...results].map(([target, m]) => [target, Object.fromEntries(m)]),
  );
  writeFileSync(
    out,
    JSON.stringify(
      { targets, setup, rtt, bps, home, cpu, mobile, runs, summary, results: raw, mapRequests },
      null,
      2,
    ),
  );
}

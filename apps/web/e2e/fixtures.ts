import { existsSync } from "node:fs";
import {
  type APIResponse,
  type BrowserContext,
  test as base,
  type Page,
  type Route,
} from "@playwright/test";

export { expect, type Locator, type Page, type Request, type Route } from "@playwright/test";

/**
 * The test runner the e2e suites use: Playwright's, with eight additions.
 *
 * 1. Every `page.goto()` and `page.reload()` returns only once the app's lazily loaded code is
 *    in (dev build; in the test bundle all views only for a process's first page, `codeLoaded`
 *    below). The dev build serves the app as hundreds of single modules; the views
 *    most visits never open (directions, place card, panels …) and MapLibre load after the
 *    page's `load` event. On a fresh page the first view took 3–5 s to appear on an idle
 *    machine and several times that under load: more than an assertion's 5 s, so whether a
 *    test passed depended on the machine. Now that wait is on the code itself (bounded only by
 *    the test's timeout), and the assertions only wait for the app. The production build has
 *    no `__owmLoadAll`: no wait.
 * 2. `page.route` handlers still forwarding a request when the test ends are dropped instead of
 *    failing the test ("route.fetch: Test ended").
 * 3. The Transit tab's time, asked for on every directions view (a "quick" plan of one
 *    itinerary), is answered here with "no connection". The transit service allows a client
 *    30 plans, then one every 2 s, and all tests are one client: the car and bike tests used
 *    that up, and a public transport test got a 429 depending on what ran before it. Now only
 *    the tests about public transport use it. Real plans wait out the daily timetable swap
 *    and any rate limits hit when two suites run together.
 * 4. The places service's lookups and the traffic service's requests that their rate limits
 *    refused are asked again until they are answered (`withoutRateLimit`): the tests about the
 *    places service's live feeds (car parks, weather, charging stops) got a 429 depending on
 *    how many place cards had been opened before them, and the traffic tests (flow lines, the
 *    sources panel) one after a full run in the machine's other e2e slot had used up the
 *    traffic service's limit: mostly on phones, whose tests run after the desktop ones.
 * 5. A failed test says when the environment had a hand in it: Chrome aborted requests with
 *    ERR_NETWORK_CHANGED (it drops the requests waiting for a connection when an interface of
 *    the machine gains or loses an address, as a Docker container's does when it starts or
 *    stops: only where `test:e2e` couldn't run in a network of its own, own-network.sh), or
 *    one of our services refused a request with 429 (its per-client rate limit: all tests are
 *    one client).
 * 6. The map isn't drawn, except in a test tagged `@draws`: `undrawn` below.
 * 7. The map has one worker, except in a test tagged `@draws` or `@workers`: `oneMapWorker` below.
 * 8. The server's region (`/tiles/region.json`) is always the one the app is built with. Between a
 *    new country's code and its data they differ, and then the app updates the map's style some
 *    time after the first map: in the middle of a test that compared two pictures of a layer.
 *    What the app does with another region is tested in src/lib/servedRegion.app.test.ts.
 *
 * And the `devBuild` fixture: whether the server under test serves the dev build (which has
 * `window.__owmMap` and `__owmLoadAll`), asked from the server, not from OWM_BASE_URL. That
 * variable only says that a server runs already: `test:e2e:prod` points it at the production
 * build, a worktree often at its own Vite dev server.
 */
export const test = base.extend<{ settled: undefined }, { devBuild: boolean }>({
  devBuild: [
    async ({ playwright }, use, workerInfo) => {
      const { baseURL } = workerInfo.project.use;
      const request = await playwright.request.newContext({ baseURL });
      // Vite's dev server adds its client to the page; the production build has no such script
      const response = await request.get("/", { timeout: 10_000 });
      // an error page must not pass for the production build (the dev-only tests would skip)
      if (!response.ok()) throw new Error(`devBuild: ${baseURL} answered ${response.status()}`);
      const html = await response.text();
      await request.dispose();
      await use(html.includes("/@vite/client") || html.includes('name="owm-e2e"'));
    },
    { scope: "worker" },
  ],
  settled: [
    async ({ page }, use, testInfo) => {
      drawn =
        testInfo.tags.includes("@draws") ||
        process.env.OWM_E2E_DRAW === "1" ||
        Boolean(process.env.OWM_SHOTS); // some tests save pictures there
      allWorkers = testInfo.tags.includes("@draws") || testInfo.tags.includes("@workers");
      // on the prototype: also the pages a test opens itself (browser.newPage(), a context)
      const proto = Object.getPrototypeOf(page) as Page & { [PATCHED]?: true };
      if (!proto[PATCHED]) {
        proto[PATCHED] = true;
        const { goto, reload } = proto;
        proto.goto = async function (this: Page, ...args: Parameters<Page["goto"]>) {
          if (!drawn) await undrawn(this.context());
          if (!allWorkers) await oneMapWorker(this.context());
          const response = await goto.apply(this, args);
          await codeLoaded(this);
          return response;
        };
        proto.reload = async function (this: Page, ...args: Parameters<Page["reload"]>) {
          const response = await reload.apply(this, args);
          await codeLoaded(this);
          return response;
        };
      }
      // Expressions, not functions: with a function Playwright hands every request of the page
      // to this process first, each script and map tile
      await page.route(TRANSIT_PLAN, transitPlan);
      await page.route(PLACES_LIMITED, (route) => withoutRateLimit(route));
      await page.route(TRAFFIC_API, (route) => withoutRateLimit(route));
      await page.route(REGION, (route) => route.fulfill({ status: 204 }));
      const networkChanged: string[] = [];
      const limited: string[] = [];
      const at = () => new Date().toISOString();
      page.context().on("requestfailed", (request) => {
        if (request.failure()?.errorText === "net::ERR_NETWORK_CHANGED")
          networkChanged.push(`${at()} ${request.url()}`);
      });
      page.context().on("response", (response) => {
        if (response.status() === 429 && response.url().includes("/api/"))
          limited.push(`${at()} ${response.url()}`);
      });

      await use(undefined);

      await page.unrouteAll({ behavior: "ignoreErrors" });
      if (testInfo.status === testInfo.expectedStatus) return;
      const notes = [
        networkChanged.length &&
          `Chrome aborted ${networkChanged.length} requests with ERR_NETWORK_CHANGED (the ` +
            `machine's network changed), first ${networkChanged[0]}`,
        limited.length &&
          `our service's rate limit refused ${limited.length} requests (429), first ${limited[0]}`,
      ].filter((note): note is string => Boolean(note));
      for (const description of notes) {
        testInfo.annotations.push({ type: "environment", description });
        console.warn(`${testInfo.title}: ${description}: not necessarily the test's fault`);
      }
    },
    { auto: true },
  ],
});

const PATCHED = Symbol("owm:settles-navigations");

/** Whether the running test draws the map (a worker runs one test at a time). */
let drawn = false;
const UNDRAWN = new WeakSet<BrowserContext>();

/**
 * Lets MapLibre do all its work except the drawing: its WebGL calls do nothing. Without a GPU,
 * as on CI, Chrome draws on the CPU, and that took over half of the suite's time, for pictures
 * no test there looked at (docs/development.md#the-map-in-the-e2e-tests). MapLibre never reads
 * anything back from WebGL: what `queryRenderedFeatures`, `project`, events, tiles and `idle` say
 * is the same. The canvas stays empty, in screenshots and traces too: a test that looks at it
 * (a screenshot, `toDataURL`) needs `@draws`. OWM_E2E_DRAW=1 draws in every test.
 *
 * Only WebGL 2, which MapLibre uses. The 360° street photos (WebGL 1) are always drawn: they
 * are cheap, and fall back to a flat picture when their shaders don't compile.
 */
async function undrawn(context: BrowserContext): Promise<void> {
  if (UNDRAWN.has(context)) return;
  UNDRAWN.add(context);
  await context.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    // what MapLibre asks about its shaders (src/webgl/program.ts): fine, and without inputs
    const answers: Record<string, (program: unknown, key: number) => unknown> = {
      getProgramParameter: (_, key) => (key === gl.LINK_STATUS ? true : 0),
      getAttribLocation: () => -1,
      getUniformLocation: () => null,
      getUniformBlockIndex: () => gl.INVALID_INDEX,
    };
    for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(gl))) {
      if (typeof value !== "function" || name === "constructor") continue;
      // still real: its limits, its renderer's name, whether it is lost, its objects' handles
      if (!(name in answers) && /^(get|is|create|delete)/.test(name)) continue;
      Object.defineProperty(gl, name, { value: answers[name] ?? (() => {}), writable: true });
    }
  });
}

/** Whether the running test's map has as many workers as the app gives it on this machine. */
let allWorkers = false;
const ONE_WORKER = new WeakSet<BrowserContext>();

/**
 * The page sees a machine with two cores, where the app lays out the map's tiles in one worker
 * (mapWorkerCount in src/map/gl.ts) instead of up to four. All tiles are the same, but each
 * worker compiles MapLibre and the style anew: a fifth of a test's CPU work
 * (docs/development.md#the-map-in-the-e2e-tests). `@workers` keeps the machine's number, for a
 * test on what is spread over the workers.
 */
async function oneMapWorker(context: BrowserContext): Promise<void> {
  if (ONE_WORKER.has(context)) return;
  ONE_WORKER.add(context);
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => 2 });
  });
}

/** 204: the server has no such file, the app keeps the region it was built with. */
const REGION = /^https?:\/\/[^/]+\/tiles\/region\.json$/;

const TRANSIT_PLAN = /^https?:\/\/[^/]+\/api\/transit\/v6\/plan(\?|$)/;

/**
 * swap-staged.sh marks the swap before restarting MOTIS and transit. A plan already in
 * flight can get a 500 when transit loses MOTIS, or a 502 while transit itself is down.
 * Retry those errors only during a swap. A 429 can happen any time both e2e slots share
 * the quota. It refills by one plan every 2 s. Stay within the app's 15 s deadline.
 */
async function transitPlan(route: Route): Promise<void> {
  const request = route.request();
  if (request.method() !== "GET") return route.fallback();
  if (new URL(request.url()).searchParams.get("numItineraries") === "1")
    return route.fulfill({ json: { itineraries: [], direct: [] } });

  const deadline = Date.now() + 12_000;
  let response = await route.fetch();
  while (
    Date.now() < deadline &&
    (response.status() === 429 ||
      ((response.status() === 500 || response.status() === 502) &&
        existsSync(new URL("../../../data/transit/live.swapping", import.meta.url))))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    // Save the quota for the replacement if the app cancelled this plan.
    if (request.failure()) return route.abort("aborted");
    response = await route.fetch();
  }
  return route.fulfill({ response });
}

/**
 * The places service's lookups that count against a client's `lookups` and `charging` limits
 * (apps/places/src/server.ts: 60, then one a second). Not its tiles (`/v1/street/tiles/*`), which
 * have a limit of their own.
 */
const PLACES_LIMITED =
  /^https?:\/\/[^/]+\/api\/places\/v1\/(media|reviews(\/summary)?|street(\/viewpoints|\/(?!tiles\/)[^/?]+\/[^/?]+)?|parking|forecast|charging\/along)(\?|$)/;

/**
 * The traffic service: every request counts against a client's limit (apps/traffic/src/server.ts:
 * 180, then three a second; the sources list 60, then one a second).
 */
const TRAFFIC_API = /^https?:\/\/[^/]+\/api\/traffic\/v1\//;

/**
 * A request the places or traffic service refused for the client's rate limit is asked again
 * until it is answered (the limits give one or more a second), within the app's own deadline
 * for the request (REQUEST_TIMEOUT_MS, 15 s). All tests are one client to them, both e2e slots
 * of the machine too: a full run used up `lookups` with place cards, and the car parks, weather
 * forecast and charging stops tests, which use the live feeds, got a 429 and nothing to show;
 * a full run in the other slot used up the traffic service's limit, and the flow lines and the
 * sources panel stayed empty ("Live traffic can't be loaded right now"). Now that costs them
 * time, not the answer. Writes (`POST /v1/reviews`) go through untouched.
 */
async function withoutRateLimit(route: Route): Promise<void> {
  if (route.request().method() !== "GET") return route.fallback();
  const response = await retryRateLimit(() => route.fetch(), 12_000);
  return route.fulfill({ response });
}

/**
 * Asked every 250 ms: a refused request costs the service nothing (the limiter only counts
 * the ones it lets through), and whoever asks first after the bucket has refilled gets the
 * answer. Asked once a second, a test lost that race again and again to a run in the other
 * slot that asked as often, and the sources panel's still had no answer after 12 s.
 * A test waiting out a service restart can also retry a 502, once a second.
 */
export async function retryRateLimit(
  get: () => Promise<APIResponse>,
  timeoutMs: number,
  { retryBadGateway = false } = {},
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const response = await get();
    const restarting = retryBadGateway && response.status() === 502;
    if ((!restarting && response.status() !== 429) || Date.now() > deadline) return response;
    await new Promise((resolve) => setTimeout(resolve, restarting ? 1000 : 250));
  }
}

/** Whether a page of this worker process has loaded every view of the test bundle. */
let viewsLoaded = false;

/**
 * Waits until the dev build has loaded all of its lazily loaded code (src/main.tsx). In the test
 * bundle, where a view is a file or two, only MapLibre: a view loads when the test opens it, as
 * it does for users. Only the first page of a worker process loads them all, so that a view that
 * can't be loaded still fails every run, also one that no test here opens. The app may
 * load the page again as it starts (a share of one of its own links, src/lib/shareTarget.ts):
 * then the wait goes on in the new page. A page that has the app's entry but no `__owmLoadAll`
 * fails here instead of on the boot screen: src/main.tsx didn't run. The embed and the
 * production build have neither: nothing to wait for.
 *
 * Nothing here loads the page again for a module request the network dropped: `test:e2e` runs
 * in a network of its own (scripts/dev/own-network.sh), where Docker containers starting and
 * stopping on the machine don't make Chrome drop requests.
 */
async function codeLoaded(page: Page): Promise<void> {
  const views = !viewsLoaded;
  for (let attempt = 1; ; attempt++) {
    try {
      const { entryRan, bundled } = await page.evaluate(async (first) => {
        const bundled = Boolean(document.querySelector('meta[name="owm-e2e"]'));
        // The static homepage test deliberately disables JavaScript.
        if (matchMedia("(scripting: none)").matches) return { entryRan: true, bundled: false };
        // The start file imports the entry (startApp in first-plugin.ts): the page's load event
        // doesn't wait for that. The same module here, so it still runs once.
        const entry = document.querySelector<HTMLLinkElement>(
          'link[rel="modulepreload"][href^="/assets/main-"]',
        );
        if (bundled && entry) await import(entry.href);
        const app = window as unknown as { __owmLoadAll?: (views: boolean) => Promise<unknown> };
        if (app.__owmLoadAll) {
          await app.__owmLoadAll(first || !bundled);
          return { entryRan: true, bundled };
        }
        // A dev server that saw a file change since it started names it "/src/main.tsx?t=<time>".
        const devServer = document.querySelector('script[type="module"][src^="/src/main.tsx"]');
        return { entryRan: !devServer && !bundled, bundled: false };
      }, views);
      if (!entryRan)
        throw new Error(
          "src/main.tsx did not run: a module it imports failed to load, or it threw",
        );
      if (bundled) viewsLoaded = true;
      return;
    } catch (err) {
      const reloaded =
        err instanceof Error && err.message.includes("Execution context was destroyed");
      if (attempt === 3 || !reloaded) throw err;
      await page.waitForLoadState();
    }
  }
}

// MapLibre returns the map from jumpTo. Keep it in the browser: serializing it for
// Playwright can stall the very requests that a move is meant to trigger.
export function jumpTo(page: Page, options: import("maplibre-gl").JumpToOptions): Promise<void> {
  return page.evaluate((camera) => {
    (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap.jumpTo(camera);
  }, options);
}

/**
 * Waits until the dev build's map has nothing left to do: style and tiles loaded, labels
 * placed, no camera movement, no fading (MapLibre's `idle`, after a repaint so that a map
 * that is idle already says so too). Then what `queryRenderedFeatures`, `querySourceFeatures`
 * and `project` say holds until the next change, instead of depending on how far the map got
 * by some time.
 */
export async function mapIdle(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((window as unknown as { __owmMap?: unknown }).__owmMap));
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
        map.once("idle", () => resolve());
        map.triggerRepaint();
      }),
  );
}

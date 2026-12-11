import { test as base, type Page } from "@playwright/test";

export { expect, type Locator, type Page, type Request, type Route } from "@playwright/test";

/**
 * The test runner the e2e suites use: Playwright's, with four additions.
 *
 * 1. Every `page.goto()` and `page.reload()` returns only once the app's lazily loaded code is
 *    in (dev build). The dev build serves the app as hundreds of single modules; the views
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
 *    the tests about public transport use it.
 * 4. A failed test says when the environment had a hand in it: Chrome aborted requests with
 *    ERR_NETWORK_CHANGED (it drops every open connection when it sees the machine's network
 *    change; seen in bursts while other worktrees ran Docker containers), or one of our
 *    services refused a request with 429 (its per-client rate limit: all tests are one client).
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
      await use(html.includes("/@vite/client"));
    },
    { scope: "worker" },
  ],
  settled: [
    async ({ page }, use, testInfo) => {
      // on the prototype: also the pages a test opens itself (browser.newPage(), a context)
      const proto = Object.getPrototypeOf(page) as Page & { [PATCHED]?: true };
      if (!proto[PATCHED]) {
        proto[PATCHED] = true;
        const { goto, reload } = proto;
        proto.goto = async function (this: Page, ...args: Parameters<Page["goto"]>) {
          const response = await goto.apply(this, args);
          await codeLoaded(this, () => reload.call(this));
          return response;
        };
        proto.reload = async function (this: Page, ...args: Parameters<Page["reload"]>) {
          const response = await reload.apply(this, args);
          await codeLoaded(this, () => reload.call(this));
          return response;
        };
      }
      await page.route(
        (url) =>
          url.pathname === "/api/transit/v6/plan" && url.searchParams.get("numItineraries") === "1",
        (route) => route.fulfill({ json: { itineraries: [], direct: [] } }),
      );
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

/**
 * Waits until the dev build has loaded all of its lazily loaded code (src/main.tsx). When the
 * network drops a module request (ERR_NETWORK_CHANGED), the page is loaded again, as the app
 * does itself for its users (src/lib/lazy.ts; that reload ends this page too). The same when
 * a module the entry imports statically was dropped: then src/main.tsx never ran, the page
 * keeps its boot screen for good and has no `__owmLoadAll` to wait for (a test failed on the
 * boot screen that way). The test has done nothing on the page yet.
 *
 * The app may be loading the page again at the same moment (a dropped view it renders), and
 * then one page load cancels the other: Chrome aborts the older one (ERR_ABORTED), and
 * Playwright's reload fails for either, its own or the app's. The newer one still loads.
 */
async function codeLoaded(page: Page, reload: () => Promise<unknown>): Promise<void> {
  const reloadPage = async () => {
    // armed first: the page load that replaces a cancelled one may be quick
    const loaded = page.waitForEvent("load");
    loaded.catch(() => {}); // (unused when the reload fails otherwise: the page closes)
    try {
      await reload();
    } catch (err) {
      if (!(err instanceof Error && err.message.includes("net::ERR_ABORTED"))) throw err;
      await loaded;
    }
  };
  let again: (() => Promise<unknown>) | undefined;
  for (let attempt = 1; ; attempt++) {
    try {
      await again?.();
      const entryRan = await page.evaluate(async () => {
        const app = window as unknown as { __owmLoadAll?: () => Promise<unknown> };
        if (app.__owmLoadAll) {
          await app.__owmLoadAll();
          return true;
        }
        // not the app's page (the embed, the production build) or the entry did not run. A dev
        // server that saw a file change since it started names it "/src/main.tsx?t=<time>".
        return !document.querySelector('script[type="module"][src^="/src/main.tsx"]');
      });
      if (entryRan) return;
      if (attempt === 3)
        throw new Error(
          "src/main.tsx did not run in 3 page loads: a module it imports failed to load, or it threw",
        );
      again = reloadPage;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const dropped = /Failed to fetch dynamically imported module|ERR_NETWORK_CHANGED/.test(
        message,
      );
      const reloaded = message.includes("Execution context was destroyed");
      if (attempt === 3 || !(dropped || reloaded)) throw err;
      again = dropped ? reloadPage : () => page.waitForLoadState();
    }
  }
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

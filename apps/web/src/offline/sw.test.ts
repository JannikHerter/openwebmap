import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SavingSource } from "./ranges.ts";

/**
 * The service worker (public/sw.js) run against an in-memory Cache API and network: its
 * install step must not replace a complete cached release with one whose files didn't all
 * download (a saved offline area would lose them).
 */
const SOURCE = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
/** This worker's app cache. */
const SHELL = SOURCE.match(/const SHELL_CACHE = "([^"]+)"/)?.[1] as string;
const ORIGIN = "https://owm.test";
const path = (request: RequestInfo | URL) =>
  new URL(request instanceof Request ? request.url : String(request), ORIGIN).pathname;

/** What a real cache finds an entry by: a saved range is in the query. */
const key = (request: RequestInfo) => {
  const url = new URL(request instanceof Request ? request.url : request, ORIGIN);
  return url.pathname + url.search;
};

class MemoryCache {
  entries = new Map<string, Response>();
  /** Called after each put, to act as something else changing the cache meanwhile. */
  afterPut?: (path: string) => void;
  async match(request: RequestInfo) {
    return this.entries.get(key(request))?.clone();
  }
  async put(request: RequestInfo, response: Response) {
    this.entries.set(key(request), response);
    this.afterPut?.(path(request));
  }
  async add(request: RequestInfo) {
    const response = await network(request);
    if (!response.ok) throw new TypeError(`${path(request)}: ${response.status}`);
    await this.put(request, response);
  }
  async addAll(requests: RequestInfo[]) {
    for (const request of requests) await this.add(request);
  }
  async keys() {
    return [...this.entries.keys()].map((p) => new Request(ORIGIN + p));
  }
  async delete(request: RequestInfo) {
    return this.entries.delete(key(request));
  }
}

let files: Record<string, string> = {};
async function network(request: RequestInfo | URL): Promise<Response> {
  const body = files[path(request)];
  if (body === undefined) return new Response("not found", { status: 404 });
  // the app's page, and pages like /impressum
  const type = /^\/[\w-]*$/.test(path(request)) ? "text/html" : "application/octet-stream";
  return new Response(body, { headers: { "content-type": type } });
}

/** A fresh service worker with these caches: its install step, and a fetch of `url`. */
function worker(
  caches: Map<string, MemoryCache>,
  onRequest?: (request: RequestInfo | URL) => void,
  serve: (request: RequestInfo | URL) => Promise<Response> = network,
  postMessage: (message: unknown) => void = () => {},
) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const self = {
    location: { origin: ORIGIN },
    navigator: { onLine: true },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      handlers[type] = handler;
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [{ postMessage }] },
  };
  const cacheStorage = {
    open: async (name: string) => {
      if (!caches.has(name)) caches.set(name, new MemoryCache());
      return caches.get(name) as MemoryCache;
    },
    keys: async () => [...caches.keys()],
    delete: async (name: string) => caches.delete(name),
    match: async (request: RequestInfo, options?: { cacheName: string }) => {
      if (options) return caches.get(options.cacheName)?.match(request);
      for (const cache of caches.values()) {
        const hit = await cache.match(request);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const fetch = (request: RequestInfo | URL) => {
    onRequest?.(request);
    return serve(request);
  };
  new Function("self", "caches", "fetch", SOURCE)(self, cacheStorage, fetch);
  const install = async () => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.install?.({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  install.activate = async () => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.activate?.({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  /** Fetches `url` through the worker; what it keeps running afterwards goes into `waits`. */
  install.fetch = async (
    url: string,
    waits: Promise<unknown>[] = [],
    navigate = false,
    range?: string,
    signal?: AbortSignal,
  ) => {
    let response: Promise<Response> | undefined;
    const request = new Request(ORIGIN + url, {
      ...(range ? { headers: { range } } : {}),
      ...(signal ? { signal } : {}),
    });
    // (a Request can't be made with mode "navigate" outside a browser)
    if (navigate) Object.defineProperty(request, "mode", { value: "navigate" });
    handlers.fetch?.({
      request,
      respondWith: (p: Promise<Response>) => (response = p),
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    return response;
  };
  return install;
}

const page = (release: string) =>
  `<script src="/assets/index-${release}.js"></script>` +
  `<script type="application/json" id="owm-app-files">["/assets/view-${release}.js",` +
  `"/map-sprites/${release}/dark@2x.png"]</script>`;

describe("languages that aren't in the list of app files", () => {
  const release = (name: string) =>
    page(name) +
    `<script type="application/json" id="owm-language-files">` +
    `{"es":"/assets/es-${name}.js","pl":"/assets/pl-${name}.js"}</script>`;
  const release2 = {
    "/": release("new"),
    "/manifest.webmanifest": "",
    "/icon.svg": "",
    "/icon-192.png": "",
    "/assets/index-new.js": "",
    "/assets/view-new.js": "",
    "/map-sprites/new/dark@2x.png": "",
    "/assets/es-new.js": "",
    "/assets/pl-new.js": "",
  };

  const update = async (used: string[], area = true) => {
    const shell = new MemoryCache();
    shell.entries.set("/", new Response(release("old")));
    for (const file of used) shell.entries.set(file, new Response(""));
    const caches = new Map([[SHELL, shell]]);
    if (area) caches.set("owm-area-1", new MemoryCache());
    files = release2;
    await worker(caches)();
    expect(await (await shell.match("/"))?.text()).toBe(release("new"));
    return [...shell.entries.keys()].filter((file) => /\/(es|pl)-new/.test(file));
  };

  it("a new release brings only the language this device uses", async () => {
    expect(await update(["/assets/pl-old.js"])).toEqual(["/assets/pl-new.js"]);
    expect(await update([])).toEqual([]);
  });

  it("and none without a saved area", async () => {
    expect(await update(["/assets/pl-old.js"], false)).toEqual([]);
  });
});

describe("the service worker's install", () => {
  const complete = {
    "/manifest.webmanifest": "",
    "/icon.svg": "",
    "/icon-192.png": "",
    "/": page("new"),
    "/assets/index-new.js": "",
    "/assets/view-new.js": "",
    "/map-sprites/new/dark@2x.png": "",
  };

  /** Caches holding release "old" in full, and a saved offline area. */
  function installed() {
    const shell = new MemoryCache();
    for (const [p, body] of Object.entries({
      "/": page("old"),
      "/assets/index-old.js": "",
      "/assets/view-old.js": "",
      "/map-sprites/old/dark@2x.png": "",
    }))
      shell.entries.set(p, new Response(body));
    return new Map([
      [SHELL, shell],
      ["owm-area-1", new MemoryCache()],
    ]);
  }
  const shared = { "/manifest.webmanifest": "", "/icon.svg": "", "/icon-192.png": "" };
  const cachedPage = async (caches: Map<string, MemoryCache>) =>
    (await caches.get(SHELL)?.match("/"))?.text();

  it("keeps the cached release when a file of the new one doesn't download", async () => {
    const caches = installed();
    files = { ...shared, "/": page("new"), "/assets/index-new.js": "", "/assets/view-new.js": "" };
    await worker(caches)();
    expect(await cachedPage(caches)).toBe(page("old"));
  });

  it("keeps it too when a cleanup removes a new file before the page is cached", async () => {
    const caches = installed();
    const shell = caches.get(SHELL) as MemoryCache;
    // another worker version trimming the cache by the old page, while this one downloads
    shell.afterPut = (p) => {
      if (p === "/map-sprites/new/dark@2x.png") shell.entries.delete("/assets/index-new.js");
    };
    files = complete;
    await worker(caches)();
    expect(await cachedPage(caches)).toBe(page("old"));
  });

  it("a cleanup that read the old page doesn't remove the new page's files", async () => {
    const caches = installed();
    const shell = caches.get(SHELL) as MemoryCache;
    // the new release's files cached before (the oldest entries), the cache over its limit
    const early = Object.keys(complete).filter((p) => p.includes("new") && p !== "/");
    shell.entries = new Map([
      ...early.map((p): [string, Response] => [p, new Response("")]),
      ...shell.entries,
    ]);
    for (let i = 0; i < 150; i++) shell.entries.set(`/assets/other-${i}.js`, new Response(""));
    // the cleanup pauses right after reading the page; the install gets as far as it can
    let resume = () => {};
    const paused = new Promise<void>((r) => {
      resume = r;
    });
    let cleanupRead = () => {};
    const read = new Promise<void>((r) => {
      cleanupRead = r;
    });
    let installChecked = () => {};
    const checked = new Promise<void>((r) => {
      installChecked = r;
    });
    let reads = 0;
    const match = shell.match.bind(shell);
    shell.match = async (request: RequestInfo) => {
      const hit = await match(request);
      if (path(request) === "/" && reads++ === 0) {
        cleanupRead();
        await paused;
      }
      // the install's last download check, before its final step waits in the queue
      if (path(request) === "/map-sprites/new/dark@2x.png") installChecked();
      return hit;
    };
    files = { ...complete, "/assets/fetched.js": "" };
    const sw = worker(caches);
    const waits: Promise<unknown>[] = [];
    const cleanup = sw.fetch("/assets/fetched.js", waits); // cached, then the cache trimmed
    await read;
    const install = sw();
    await checked;
    await new Promise((r) => setTimeout(r, 0));
    resume();
    await Promise.all([cleanup, install, ...waits]);
    // the cleanup's waitUntil comes after its response (not in the copy above): wait for it too
    await Promise.all(waits);
    expect(await cachedPage(caches)).toBe(page("new"));
    for (const p of early) expect(shell.entries.has(p), p).toBe(true);
  });

  it("fails a first install that couldn't download the page's files (tried again later)", async () => {
    const caches = new Map<string, MemoryCache>();
    // without a saved area only the files the page loads at start are needed: one is missing
    files = Object.fromEntries(
      Object.entries(complete).filter(([p]) => p !== "/assets/index-new.js"),
    );
    await expect(worker(caches)()).rejects.toThrow();
  });

  it("caches the new release once all its files are there", async () => {
    const caches = installed();
    files = complete;
    await worker(caches)();
    expect(await cachedPage(caches)).toBe(page("new"));
    expect(await caches.get(SHELL)?.match("/map-sprites/new/dark@2x.png")).toBeDefined();
  });

  it("upgrading from the worker before the sprite: only a complete release takes over", async () => {
    // the v1 worker cached the new page in its own cache, without the sprite it didn't know
    const v1 = new MemoryCache();
    for (const p of ["/", "/assets/index-new.js", "/assets/view-new.js"])
      v1.entries.set(p, new Response(p === "/" ? page("new") : ""));
    const caches = new Map([
      ["owm-shell-v1", v1],
      ["owm-area-1", new MemoryCache()],
    ]);
    // the sprite fails: the install fails, and the v1 worker keeps serving
    files = Object.fromEntries(
      Object.entries(complete).filter(([p]) => p !== "/map-sprites/new/dark@2x.png"),
    );
    await expect(worker(caches)()).rejects.toThrow();
    // later it works: the new release complete in this worker's cache, the old one gone
    files = complete;
    const sw = worker(caches);
    await sw();
    await sw.activate();
    expect(await cachedPage(caches)).toBe(page("new"));
    expect(await caches.get(SHELL)?.match("/map-sprites/new/dark@2x.png")).toBeDefined();
    expect([...caches.keys()]).toEqual(["owm-area-1", SHELL]);
  });

  it("caches a newer app page opened in a tab, but not the imprint or privacy page", async () => {
    const caches = installed();
    files = { ...complete, "/impressum": "<h1>Impressum</h1>" };
    const sw = worker(caches);
    const waits: Promise<unknown>[] = [];
    const legal = await sw.fetch("/impressum", waits, true);
    expect(await legal?.text()).toBe("<h1>Impressum</h1>");
    await Promise.all(waits);
    expect(await cachedPage(caches)).toBe(page("old"));
    await sw.fetch("/", waits, true);
    await Promise.all(waits);
    expect(await cachedPage(caches)).toBe(page("new"));
  });

  it.each(["/assets/later.js", "/map-assets/font/0-255.pbf", "/map-sprites/new/light.png"])(
    "serves %s while writing its offline copy",
    async (url) => {
      files = { [url]: "downloaded" };
      const caches = installed();
      const shell = caches.get(SHELL) as MemoryCache;
      const put = shell.put.bind(shell);
      const order: string[] = [];
      // All other cache and network operations here settle in microtasks.
      shell.put = async (request, response) => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        order.push("write");
        await put(request, response);
      };
      const waits: Promise<unknown>[] = [];
      const response = await worker(caches).fetch(url, waits);
      order.push("response");
      expect(await response?.text()).toBe("downloaded");
      await Promise.all(waits);
      expect(order).toEqual(["response", "write"]);
      expect(await (await shell.match(url))?.text()).toBe("downloaded");
    },
  );

  it("a full cache doesn't take an online view or its labels down with it", async () => {
    const caches = installed();
    const shell = caches.get(SHELL) as MemoryCache;
    shell.put = async () => {
      throw new Error("quota exceeded");
    };
    const sw = worker(caches);
    for (const url of ["/assets/later.js", "/map-assets/font/0-255.pbf"]) {
      files = { [url]: "online" };
      const waits: Promise<unknown>[] = [];
      expect(await (await sw.fetch(url, waits))?.text()).toBe("online");
      await Promise.all(waits);
      expect(await shell.match(url)).toBeUndefined();
    }
  });

  it("keeps the previous release's files for tabs still running it", async () => {
    const v1 = new MemoryCache();
    for (const p of ["/", "/assets/index-old.js", "/assets/settings-old.js"])
      v1.entries.set(p, new Response(p === "/" ? page("old") : "old"));
    // a file both releases have: the new release's copy stays
    v1.entries.set("/assets/index-new.js", new Response("old"));
    const caches = new Map([["owm-shell-v1", v1]]);
    files = complete; // the server has only the new release
    const sw = worker(caches);
    await sw();
    await sw.activate();
    // an old tab opens a view it hasn't loaded yet
    const response = await sw.fetch("/assets/settings-old.js");
    expect(response?.status).toBe(200);
    expect(await response?.text()).toBe("old");
    expect(caches.has("owm-shell-v1")).toBe(false);
    expect(await caches.get(SHELL)?.match("/")).toBeDefined();
    expect(await (await caches.get(SHELL)?.match("/assets/index-new.js"))?.text()).toBe("");
  });
});

describe("the service worker's share target", () => {
  it("moves a share into the fragment without a request: its text may hold a private key", async () => {
    files = { "/": page("new") };
    const requested: string[] = [];
    const caches = new Map<string, MemoryCache>();
    const sw = worker(caches, (request) => requested.push(String(request)));
    const text = encodeURIComponent("https://owm.test/?live=abc#k=secret");
    const response = await sw.fetch(`/?share_title=&share_text=${text}&share_url=`, [], true);
    expect(response?.status).toBe(303);
    expect(response?.headers.get("location")).toBe(
      `${ORIGIN}/#share_title=&share_text=${text}&share_url=`,
    );
    expect(requested).toEqual([]);
    // the app's own links are fetched as before
    await sw.fetch("/?place=6.9,50.9", [], true);
    expect(requested).toHaveLength(1);
  });
});

describe("the service worker on a connection that is up but stuck", () => {
  const HEADER = "bytes=0-16383";
  const TILE = "bytes=20000-20099";
  const TILES = "/tiles/basemap.pmtiles";
  let caches: Map<string, MemoryCache>;
  /** Requests the server got but hasn't answered yet, by path or range. */
  let held: Map<string, (response: Response) => void>;
  let messages: unknown[];
  let serve: (request: RequestInfo | URL) => Promise<Response>;
  let sw: ReturnType<typeof worker>;
  let waits: Promise<unknown>[];

  beforeEach(() => {
    vi.useFakeTimers();
    const shell = new MemoryCache();
    shell.entries.set("/", new Response(page("old")));
    const area = new MemoryCache();
    for (const range of [HEADER, TILE])
      area.entries.set(
        `${TILES}?owm-range=${encodeURIComponent(range)}`,
        new Response(`saved ${range}`, { headers: { etag: '"a"' } }),
      );
    caches = new Map([
      [SHELL, shell],
      ["owm-area-1", area],
    ]);
    files = { "/assets/index-new.js": "", "/assets/view-new.js": "" };
    files["/map-sprites/new/dark@2x.png"] = "";
    held = new Map();
    messages = [];
    waits = [];
    serve = (request) => {
      const range = request instanceof Request ? request.headers.get("range") : null;
      if (!range && path(request) in files) return network(request);
      return new Promise((resolve, reject) => {
        held.set(range ?? path(request), resolve);
        if (request instanceof Request)
          request.signal.addEventListener("abort", () => reject(request.signal.reason));
      });
    };
    sw = start();
  });
  /** A worker with no memory of the last one: browsers stop it when nothing happens. */
  const start = () =>
    worker(
      caches,
      undefined,
      (request) => serve(request),
      (message) => messages.push(message),
    );
  afterEach(() => {
    vi.useRealTimers();
  });

  const open = (url: string) => sw.fetch(url, waits, true);
  const read = (range: string, url = `${TILES}?r=${range}`) => sw.fetch(url, waits, false, range);
  const answer = (key: string, body: string, headers: Record<string, string>) =>
    held.get(key)?.(new Response(body, { headers }));
  const settled = async (response: Promise<unknown>) => {
    let done = false;
    void response.then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    return done;
  };

  it("opens the saved app and map after one wait, and takes the late release for next time", async () => {
    const opening = open("/?place=6.9,50.9");
    await vi.advanceTimersByTimeAsync(999);
    expect(await settled(opening)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await (await opening)?.text()).toBe(page("old"));
    // the page is still stuck: no second wait for the map, and none for its tiles
    const header = read(HEADER);
    await vi.advanceTimersByTimeAsync(0);
    expect(await (await header)?.text()).toBe(`saved ${HEADER}`);
    expect(await (await read(TILE))?.text()).toBe(`saved ${TILE}`);
    // the same as a slice (map/pmtiles.ts), which has its range only in the URL
    const slice = sw.fetch(`${TILES}?s=${TILE.replace("bytes=", "")}&b=a`, waits);
    expect(await (await slice)?.text()).toBe(`saved ${TILE}`);
    expect([...held.keys()]).toEqual(["/", HEADER]);
    expect(messages).toEqual([{ archive: ORIGIN + TILES, saved: '"a"' }]);

    answer("/", page("new"), { "content-type": "text/html" });
    answer(HEADER, "live", { etag: '"b"' });
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(waits);
    expect(await (await caches.get(SHELL)?.match("/"))?.text()).toBe(page("new"));
    // the server is back: the page looks which version it has
    expect(messages.slice(1)).toEqual([{ archive: ORIGIN + TILES }]);
    // and the next request gets its full second again
    const next = read(HEADER);
    await vi.advanceTimersByTimeAsync(999);
    expect(await settled(next)).toBe(false);
  });

  it.each([
    ["the app without a saved area", () => caches.delete("owm-area-1"), "/", undefined],
    ["the privacy page", () => {}, "/datenschutz", undefined],
    ["a map without a saved area", () => caches.delete("owm-area-1"), `${TILES}?r=`, HEADER],
    ["a page that knows of a newer map", () => {}, `${TILES}?v=1&r=0-16383`, HEADER],
    ["a new download of the area", () => {}, TILES, HEADER],
    ["a range no area has", () => {}, `${TILES}?r=`, "bytes=5-6"],
  ])("keeps waiting for %s", async (_, prepare, url, range) => {
    prepare();
    const response = range ? read(range, url) : open(url);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await settled(response)).toBe(false);
    answer(range ?? url, "live", {});
    expect(await (await response)?.text()).toBe("live");
  });

  /** An automatic update (updates.ts) of the area, downloaded but not published yet. */
  const downloadUpdate = () => {
    const update = new MemoryCache();
    for (const range of [HEADER, TILE])
      update.entries.set(
        `${TILES}?owm-range=${encodeURIComponent(range)}`,
        new Response(`updated ${range}`, { headers: { etag: '"b"' } }),
      );
    // first, so that a lookup without a check would find it
    caches = new Map([["owm-area-update-1", update], ...caches]);
    sw = start();
    return {
      complete: () => update.entries.set("/__owm/complete", new Response("1")),
      publish: () => caches.delete("owm-area-1"),
    };
  };
  const stuckHeader = async () => {
    const header = read(HEADER);
    await vi.advanceTimersByTimeAsync(1000);
    return (await header)?.text();
  };

  it("never reads an update that isn't complete, stuck or not", async () => {
    const update = downloadUpdate();
    expect(await stuckHeader()).toBe(`saved ${HEADER}`);
    expect(await (await read(TILE))?.text()).toBe(`saved ${TILE}`);

    // the server has the update's version: the bytes would be right, but it may yet be deleted
    const live = read(HEADER, `${TILES}?v=1&r=0-16383`);
    answer(HEADER, "live", { etag: '"b"' });
    await live;
    const tile = read(TILE);
    expect(await settled(tile)).toBe(false);
    answer(TILE, "live", { etag: '"b"' });
    expect(await (await tile)?.text()).toBe("live");

    update.complete();
    const complete = read(HEADER, `${TILES}?v=1&r=0-16383`);
    answer(HEADER, "live", { etag: '"b"' });
    await complete;
    expect(await (await read(TILE))?.text()).toBe(`updated ${TILE}`);
  });

  it("waits for the server when an incomplete update is all there is", async () => {
    downloadUpdate().publish();
    const header = read(HEADER);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await settled(header)).toBe(false);
  });

  it("opens the updated area after the one on screen was replaced", async () => {
    const update = downloadUpdate();
    await stuckHeader();
    update.complete();
    // both there: the page keeps the version it reads, and another one gets the same
    expect(await (await read(TILE))?.text()).toBe(`saved ${TILE}`);
    expect(await stuckHeader()).toBe(`saved ${HEADER}`);
    update.publish();
    // never bytes of the other version in their place, stuck or cut off
    const tile = read(TILE);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await settled(tile)).toBe(false);
    const stuck = serve;
    serve = async () => {
      throw new TypeError("no route");
    };
    await expect(read(TILE)).rejects.toThrow("no route");
    serve = stuck;
    // opened again, still without a connection
    expect(await stuckHeader()).toBe(`updated ${HEADER}`);
    expect(await (await read(TILE))?.text()).toBe(`updated ${TILE}`);
    expect(messages.at(-1)).toEqual({ archive: ORIGIN + TILES, saved: '"b"' });
  });

  it("doesn't bring back the cache of an area that is deleted during a look-up", async () => {
    const area = caches.get("owm-area-1") as MemoryCache;
    const other = new MemoryCache();
    other.match = async () => {
      caches.delete("owm-area-1");
      return undefined;
    };
    caches = new Map([
      ["owm-area-update-0", other], // asked whether it is complete, before the ranges
      ["owm-area-1", area],
    ]);
    sw = start();
    void read(HEADER);
    await vi.advanceTimersByTimeAsync(1000);
    expect([...caches.keys()]).not.toContain("owm-area-1");
  });

  it("opens the updated area when the browser still has the old version's header", async () => {
    downloadUpdate().complete();
    caches.delete("owm-area-1");
    // the page fails at once, the header comes from the browser's cache
    serve = async (request) => {
      if (request instanceof Request && request.headers.get("range") === HEADER)
        return new Response("cached by the browser", { headers: { etag: '"a"' } });
      throw new TypeError("no route");
    };
    expect(await (await open("/"))?.text()).toBe(page("old"));
    expect(await (await read(HEADER))?.text()).toBe(`updated ${HEADER}`);
    expect(await (await read(TILE))?.text()).toBe(`updated ${TILE}`);
  });

  it("forgets the open version, also for a later worker, after a header with a weak ETag", async () => {
    await stuckHeader();
    const live = read(HEADER, `${TILES}?v=1&r=0-16383`);
    answer(HEADER, "live", { etag: 'W/"b"' });
    await live;
    await vi.advanceTimersByTimeAsync(0);
    sw = start();
    const tile = read(TILE);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await settled(tile)).toBe(false);
  });

  it("finds an area saved after the map was opened, once the page reads the header again", async () => {
    const area = caches.get("owm-area-1") as MemoryCache;
    caches.delete("owm-area-1");
    const header = async () => {
      const live = read(HEADER, `${TILES}?v=1&r=0-16383`);
      answer(HEADER, "live", { etag: '"a"' });
      await live;
    };
    await header();
    caches.set("owm-area-1", area);
    await header(); // savedMap.ts does when the list of areas changes
    expect(await (await read(TILE))?.text()).toBe(`saved ${TILE}`);
  });

  it("gives a download nothing from the old area, stuck or cut off", async () => {
    await stuckHeader(); // the worker knows that the connection is stuck
    vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
      sw.fetch(
        url,
        waits,
        false,
        new Headers(init.headers).get("range") ?? "",
        init.signal ?? undefined,
      ),
    );
    try {
      const update = new MemoryCache();
      const source = () =>
        new SavingSource(TILES, update as unknown as Cache, new AbortController().signal, '"b"');
      const stuck = source().getBytes(0, 16384);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await settled(stuck)).toBe(false);
      const headers = { etag: '"b"', "content-range": "bytes 0-16383/99999" };
      held.get(HEADER)?.(new Response(new Uint8Array(16384), { status: 206, headers }));
      expect((await stuck).etag).toBe('"b"');
      expect(update.entries.size).toBe(1);

      // nor does an interrupted save without a connection: it would take the old area for the
      // server's map, and throw away what it has
      serve = async () => {
        throw new TypeError("no route");
      };
      const resumed = new SavingSource(
        TILES,
        update as unknown as Cache,
        new AbortController().signal,
        undefined,
        true,
      );
      await expect(resumed.getBytes(0, 16384)).rejects.toThrow("no route");
      expect(update.entries.size).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("prefers the saved map to a newer header in the browser's cache once the server is stuck", async () => {
    const opening = open("/");
    await vi.advanceTimersByTimeAsync(1000);
    await opening;
    const server = serve;
    serve = async (request) =>
      request instanceof Request && request.headers.get("range") === HEADER
        ? new Response("cached by the browser", { headers: { etag: '"b"' } })
        : server(request);
    expect(await (await read(HEADER))?.text()).toBe(`saved ${HEADER}`);
    // and a worker that starts in between still knows which version is open
    await vi.advanceTimersByTimeAsync(0);
    sw = start();
    expect(await (await read(TILE))?.text()).toBe(`saved ${TILE}`);
  });

  it("doesn't take a request the page cancelled for a lost connection", async () => {
    const controller = new AbortController();
    const header = sw.fetch(`${TILES}?r=`, waits, false, HEADER, controller.signal);
    const rejected = expect(header).rejects.toThrow("aborted");
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await rejected;
    expect(messages).toEqual([]);
  });

  it.each([
    ['"a"', "the version that was saved", `saved ${TILE}`],
    ['"b"', "a newer version", "live"],
    ['W/"a"', "a weak ETag", "live"],
  ])(
    "a server that answers with %s, %s: only equal bytes come from the area",
    async (etag, _, body) => {
      const header = read(HEADER);
      await vi.advanceTimersByTimeAsync(900);
      answer(HEADER, "live", { etag });
      expect(await (await header)?.text()).toBe("live");
      const tile = read(TILE);
      await vi.advanceTimersByTimeAsync(0);
      answer(TILE, "live", { etag });
      expect(await (await tile)?.text()).toBe(body);
      expect(held.has(TILE)).toBe(body === "live");
      expect(messages).toEqual([]);
    },
  );
});

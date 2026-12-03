import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The service worker (public/sw.js) run against an in-memory Cache API and network: its
 * install step must not replace a complete cached release with one whose files didn't all
 * download (a saved offline area would lose them).
 */
const SOURCE = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://owm.test";
const path = (request: RequestInfo | URL) =>
  new URL(request instanceof Request ? request.url : String(request), ORIGIN).pathname;

class MemoryCache {
  entries = new Map<string, Response>();
  /** Called after each put, to act as something else changing the cache meanwhile. */
  afterPut?: (path: string) => void;
  async match(request: RequestInfo) {
    return this.entries.get(path(request))?.clone();
  }
  async put(request: RequestInfo, response: Response) {
    this.entries.set(path(request), response);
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
    return this.entries.delete(path(request));
  }
}

let files: Record<string, string> = {};
async function network(request: RequestInfo | URL): Promise<Response> {
  const body = files[path(request)];
  if (body === undefined) return new Response("not found", { status: 404 });
  const type = path(request) === "/" ? "text/html" : "application/octet-stream";
  return new Response(body, { headers: { "content-type": type } });
}

/** A fresh service worker with these caches: its install step, and a fetch of `url`. */
function worker(caches: Map<string, MemoryCache>) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      handlers[type] = handler;
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const cacheStorage = {
    open: async (name: string) => {
      if (!caches.has(name)) caches.set(name, new MemoryCache());
      return caches.get(name) as MemoryCache;
    },
    keys: async () => [...caches.keys()],
    match: async (request: RequestInfo) => {
      for (const cache of caches.values()) {
        const hit = await cache.match(request);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  new Function("self", "caches", "fetch", SOURCE)(self, cacheStorage, network);
  const install = async () => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.install?.({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  install.fetch = async (url: string) => {
    let response: Promise<Response> | undefined;
    handlers.fetch?.({
      request: new Request(ORIGIN + url),
      respondWith: (p: Promise<Response>) => (response = p),
      waitUntil: () => {},
    });
    return response;
  };
  return install;
}

const page = (release: string) =>
  `<script src="/assets/index-${release}.js"></script>` +
  `<script type="application/json" id="owm-app-files">["/assets/view-${release}.js",` +
  `"/map-sprites/${release}/dark@2x.png"]</script>`;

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
      ["owm-shell-v1", shell],
      ["owm-area-1", new MemoryCache()],
    ]);
  }
  const shared = { "/manifest.webmanifest": "", "/icon.svg": "", "/icon-192.png": "" };
  const cachedPage = async (caches: Map<string, MemoryCache>) =>
    (await caches.get("owm-shell-v1")?.match("/"))?.text();

  it("keeps the cached release when a file of the new one doesn't download", async () => {
    const caches = installed();
    files = { ...shared, "/": page("new"), "/assets/index-new.js": "", "/assets/view-new.js": "" };
    await worker(caches)();
    expect(await cachedPage(caches)).toBe(page("old"));
  });

  it("keeps it too when a cleanup removes a new file before the page is cached", async () => {
    const caches = installed();
    const shell = caches.get("owm-shell-v1") as MemoryCache;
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
    const shell = caches.get("owm-shell-v1") as MemoryCache;
    // the new release's files cached before (the oldest entries), the cache over its limit
    const early = Object.keys(complete).filter((p) => p.includes("new") && p !== "/");
    shell.entries = new Map([
      ...early.map((p): [string, Response] => [p, new Response("")]),
      ...shell.entries,
    ]);
    for (let i = 0; i < 150; i++) shell.entries.set(`/assets/other-${i}.js`, new Response(""));
    // the cleanup pauses right after reading the page
    let resume = () => {};
    const paused = new Promise<void>((r) => {
      resume = r;
    });
    let reads = 0;
    const match = shell.match.bind(shell);
    shell.match = async (request: RequestInfo) => {
      const hit = await match(request);
      if (path(request) === "/" && reads++ === 0) await paused;
      return hit;
    };
    files = { ...complete, "/assets/fetched.js": "" };
    const sw = worker(caches);
    const cleanup = sw.fetch("/assets/fetched.js"); // cached, then the cache trimmed
    await new Promise((r) => setTimeout(r, 10));
    const install = sw();
    await new Promise((r) => setTimeout(r, 10));
    resume();
    await Promise.all([cleanup, install]);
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
    expect(await caches.get("owm-shell-v1")?.match("/map-sprites/new/dark@2x.png")).toBeDefined();
  });
});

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
  async match(request: RequestInfo) {
    return this.entries.get(path(request))?.clone();
  }
  async put(request: RequestInfo, response: Response) {
    this.entries.set(path(request), response);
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

/** A fresh service worker with these caches; returns its install step. */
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
  return async () => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.install?.({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
}

const page = (release: string) =>
  `<script src="/assets/index-${release}.js"></script>` +
  `<script type="application/json" id="owm-app-files">["/assets/view-${release}.js",` +
  `"/map-sprites/${release}/dark@2x.png"]</script>`;

describe("the service worker's install", () => {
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

  it("caches the new release once all its files are there", async () => {
    const caches = installed();
    files = {
      ...shared,
      "/": page("new"),
      "/assets/index-new.js": "",
      "/assets/view-new.js": "",
      "/map-sprites/new/dark@2x.png": "",
    };
    await worker(caches)();
    expect(await cachedPage(caches)).toBe(page("new"));
    expect(await caches.get("owm-shell-v1")?.match("/map-sprites/new/dark@2x.png")).toBeDefined();
  });
});

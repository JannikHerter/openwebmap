/*
 * Service worker: keeps the app and the areas saved for offline use available.
 * Live data (search, routing, traffic, photos) is never cached here.
 *
 * Saved map tiles live in one Cache per area ("owm-area-<id>", written by src/offline/). The
 * basemap is a PMTiles archive read with HTTP range requests, and the Cache API can't store
 * 206 responses, so each range is stored as a 200 under a URL containing the range.
 */
/**
 * v2: the release that brought the map sprite (/map-sprites/). The v1 worker doesn't know those
 * files and may cache such a page without them, so this one fills a cache that worker can't
 * touch: until the new release is complete there, install fails and the old one keeps serving.
 */
const SHELL_CACHE = "owm-shell-v2";
const SHELL = ["/", "/manifest.webmanifest", "/icon.svg", "/icon-192.png"];
const MAX_SHELL_ENTRIES = 150;
/** How long the server may take before a saved copy opens instead (a phone can say it is online
 * for minutes without anything getting through). Well above a slow phone's first connection. */
const STALL_MS = 1000;
/**
 * The app's files with content-addressed names, which never change: the bundle (/assets/) and
 * the map style's sprite (/map-sprites/<version>/).
 */
const APP_FILE = /\/(?:assets|map-sprites\/\w+)\/[\w.@-]+/g;

/**
 * Files of the releases being promoted, with how many promotions need each: `trim` mustn't
 * remove them before their page is cached.
 */
const incoming = new Map();

/**
 * Runs `step` after the steps queued before it. A cleanup (`trim`) and the caching of a new
 * page mustn't interleave: a cleanup that read the old page would remove the new one's files.
 */
let queue = Promise.resolve();
function serially(step) {
  const run = queue.then(step);
  queue = run.catch(() => {});
  return run;
}

const rangeKey = (url, range) => `${url}?owm-range=${encodeURIComponent(range)}`;

/** The files of the languages that aren't in the page's list of app files, by language. */
const LANGUAGE_FILES = /<script type="application\/json" id="owm-language-files">([^<]*)<\/script>/;

function languageFiles(html) {
  const list = LANGUAGE_FILES.exec(html)?.[1];
  return list ? Object.entries(JSON.parse(list)) : [];
}

/** Of those, the ones this device uses: it has loaded that language in the cached release. */
async function usedLanguageFiles(html) {
  const page = await caches.match("/", { cacheName: SHELL_CACHE });
  const files = new Map(languageFiles(html));
  const used = [];
  for (const [lang, file] of page ? languageFiles(await page.text()) : [])
    if (files.has(lang) && (await caches.match(file))) used.push(files.get(lang));
  return used;
}

/**
 * The bundle files a page needs. With an area saved for offline use, all of them (the build
 * lists every file, views loaded on first use included); otherwise only what the page loads at
 * start: a first visit shouldn't download every view (the rest is cached when opened).
 */
async function assetsOf(release) {
  const html = release.replace(LANGUAGE_FILES, "");
  const all = [...new Set(html.match(APP_FILE) ?? [])];
  const offline = (await caches.keys()).some((name) => name.startsWith("owm-area-"));
  if (offline) return [...all, ...(await usedLanguageFiles(release))];
  const page = html.replace(
    /<script type="application\/json" id="owm-app-files">[^<]*<\/script>/,
    "",
  );
  return [...new Set(page.match(APP_FILE) ?? [])];
}

/**
 * The page and the bundle files it references (on a first visit they load before we run). The
 * page goes through `promotePage`: a release whose files didn't all download doesn't replace
 * the cached one, which an offline map may need.
 */
async function cacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  await cache.addAll(SHELL.filter((url) => url !== "/"));
  const page = await fetch("/");
  if (!page.ok) throw new Error(`the page: ${page.status}`);
  await promotePage(page);
  // a first install without a complete release fails, and the browser tries again later
  if (!(await cache.match("/"))) throw new Error("the page's files didn't download");
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheShell().then(() => self.skipWaiting()));
});

/**
 * Moves the bundle and sprite files of an older app cache into this one, then deletes it: a
 * tab still running the previous release may yet load one of its lazy views, which the server
 * no longer has. `trim` lets them go later, oldest first.
 */
async function adoptOldCaches() {
  const cache = await caches.open(SHELL_CACHE);
  for (const name of await caches.keys()) {
    if (!name.startsWith("owm-shell-") || name === SHELL_CACHE) continue;
    const old = await caches.open(name);
    for (const request of await old.keys()) {
      const { pathname } = new URL(request.url);
      if (!/^\/(assets|map-sprites)\//.test(pathname) || (await cache.match(request))) continue;
      const response = await old.match(request);
      if (response) await cache.put(request, response);
    }
    await caches.delete(name);
  }
  await trim(cache);
}

self.addEventListener("activate", (event) => {
  event.waitUntil(adoptOldCaches().then(() => self.clients.claim()));
});

/**
 * Keeps the app cache from growing with every release (hashed file names). Oldest first, but
 * never the page or the bundle it references: without those the app can't start offline.
 */
function trim(cache) {
  return serially(async () => {
    const keys = await cache.keys();
    const extra = keys.length - MAX_SHELL_ENTRIES;
    if (extra <= 0) return;
    const page = await cache.match("/");
    const html = page ? await page.text() : "";
    const keep = new Set([...SHELL, ...(html.match(APP_FILE) ?? []), ...incoming.keys()]);
    const removable = keys.filter((k) => !keep.has(new URL(k.url).pathname));
    await Promise.all(removable.slice(0, Math.max(0, extra)).map((k) => cache.delete(k)));
  });
}

/**
 * A new release's page replaces the cached one only once every bundle file it names is
 * cached too (the build lists all of them, views loaded on first use included): until then
 * the previous release, complete, stays the offline app.
 */
async function promotePage(response) {
  const cache = await caches.open(SHELL_CACHE);
  const html = await response.clone().text();
  const assets = await assetsOf(html);
  for (const url of assets) incoming.set(url, (incoming.get(url) ?? 0) + 1);
  try {
    for (const url of assets) {
      if (await cache.match(url)) continue;
      const asset = await fetch(url);
      const type = asset.headers.get("content-type") ?? "";
      if (!asset.ok || type.startsWith("text/html")) return; // incomplete: keep the old release
      await cache.put(url, asset);
    }
    // still all there (another version of this worker may have trimmed the cache meanwhile),
    // checked and cached with no cleanup of this one in between
    const complete = await serially(async () => {
      for (const url of assets) if (!(await cache.match(url))) return false;
      await cache.put("/", response);
      return true;
    });
    if (!complete) return;
  } finally {
    for (const url of assets) {
      const left = (incoming.get(url) ?? 1) - 1;
      if (left > 0) incoming.set(url, left);
      else incoming.delete(url);
    }
  }
  await trim(cache);
}

/**
 * The caches of the saved areas, without a download that isn't complete yet (offline.ts). Read them
 * with `cacheName`: `caches.open` would bring back one that an update has just replaced.
 */
async function savedAreas() {
  const names = (await caches.keys()).filter((n) => n.startsWith("owm-area-"));
  const complete = await Promise.all(
    names.map(
      (cacheName) =>
        !cacheName.startsWith("owm-area-update-") || caches.match("/__owm/complete", { cacheName }),
    ),
  );
  return names.filter((_, i) => complete[i]);
}

/** The page and the map's headers follow each other: once one is stuck, the next don't wait. */
const STUCK_MS = 10_000;
let stuckUntil = 0;

/**
 * The server's answer, or the saved one if that takes too long. The request itself goes on: a
 * late answer can still be news (a new release, a new map).
 */
async function unlessStuck(event, network, saved) {
  event.waitUntil(network.catch(() => {}));
  // (stuck: not even a race, the browser's own cache may answer with a version nobody saved)
  if (Date.now() >= stuckUntil) {
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, STALL_MS);
    });
    const response = await Promise.race([network, late]).finally(() => clearTimeout(timer));
    if (response) return response;
  }
  stuckUntil = Date.now() + STUCK_MS;
  return (await saved().catch(() => undefined)) ?? network;
}

async function networkFirstPage(event) {
  const { request } = event;
  // only the app's page is the app: not a JSON or GeoJSON file opened in a tab, nor the
  // imprint or privacy page (offline, those would open instead of the map)
  const app = new URL(request.url).pathname === "/";
  const network = fetch(request).then((response) => {
    if (app) stuckUntil = 0; // never from the browser's cache: the server is back
    const html = (response.headers.get("content-type") ?? "").startsWith("text/html");
    if (response.ok && html && app) event.waitUntil(promotePage(response.clone()).catch(() => {}));
    return response;
  });
  try {
    if (!app) return await network;
    // without a saved area there is no map to open, and only part of the app is cached
    return await unlessStuck(event, network, async () =>
      (await savedAreas()).length > 0 ? (await caches.open(SHELL_CACHE)).match("/") : undefined,
    );
  } catch {
    // no server for the map either: the browser may still have a header whose area an update
    // has replaced since
    if (app && !request.signal.aborted) stuckUntil = Date.now() + STUCK_MS;
    const cache = await caches.open(SHELL_CACHE);
    return (await cache.match("/")) ?? Response.error();
  }
}

/**
 * Save a copy in the background. A slow write or a full disk shouldn't hold up drawing
 * a label or opening a panel. Only promotePage needs the whole release on disk first.
 */
async function saveAsset(request, copy) {
  try {
    const cache = await caches.open(SHELL_CACHE);
    await cache.put(request, copy);
    await trim(cache);
  } catch {
    // Best effort. The next request can try again.
  }
}

/** Map fonts have unversioned names. Serve the cached copy and refresh it for next time. */
async function staleWhileRevalidate(event) {
  const { request } = event;
  const hit = await caches.match(request);
  const refresh = fetch(request).catch(() => undefined);
  // Register the clone before handing the response body to the page.
  event.waitUntil(
    refresh.then((response) => (response?.ok ? saveAsset(request, response.clone()) : undefined)),
  );
  if (hit) return hit;
  return (await refresh) ?? Response.error();
}

async function cacheFirst(event) {
  const { request } = event;
  const hit = await caches.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  // a missing bundle file answered with the page must not be kept as that file
  const html = (response.headers.get("content-type") ?? "").startsWith("text/html");
  if (response.ok && !html) event.waitUntil(saveAsset(request, response.clone()));
  return response;
}

/**
 * Areas saved at different times can hold different versions of the archive (it is rebuilt
 * monthly). Byte ranges of two versions don't fit together, so offline reads stick to one:
 * the version of the first range served (the header), per archive, until we're online again.
 * Kept in a cache, not in memory: browsers stop an idle service worker, and the page still
 * holds the header of the version it started with.
 */
const STATE_CACHE = "owm-sw-state";
const pinKey = (archive) => `/__owm/pin?archive=${encodeURIComponent(archive)}`;

async function pinnedVersion(archive) {
  const hit = await (await caches.open(STATE_CACHE)).match(pinKey(archive));
  return hit ? hit.text() : undefined;
}

/** Archives known to have no pin: online tile reads then skip the cache work. */
const unpinned = new Set();

async function pinVersion(archive, version) {
  unpinned.delete(archive);
  await (await caches.open(STATE_CACHE)).put(pinKey(archive), new Response(version));
}

/** Tells the open pages (src/offline/savedMap.ts) that they get a saved version of an archive, or,
 * without `saved`, that the server may be back. */
function tellPages(archive, saved) {
  void self.clients.matchAll().then((pages) => {
    for (const page of pages) page.postMessage({ archive, saved });
  });
}

async function unpinVersion(archive) {
  if (unpinned.has(archive)) return;
  unpinned.add(archive);
  const state = await caches.open(STATE_CACHE);
  if (await state.delete(pinKey(archive))) tellPages(archive);
}

/** The first range of an archive a page reads: it decides on the version. */
const HEADER = "bytes=0-16383";

/**
 * The areas that hold the version of an archive whose header a page read last. Their ranges are
 * the same bytes as the server's, so they need no request at all.
 */
const sameVersion = new Map();
/** That version, for a worker that was stopped meanwhile. */
const openKey = (archive) => `/__owm/open?archive=${encodeURIComponent(archive)}`;

function openVersion(archive, version) {
  const areas = (async () => {
    const names = await savedAreas();
    if (names.length === 0) return [];
    const state = await caches.open(STATE_CACHE);
    // a weak or missing ETag says nothing about the bytes
    if (!version?.startsWith('"')) {
      await state.delete(openKey(archive));
      return [];
    }
    void state.put(openKey(archive), new Response(version)).catch(() => {});
    const headers = await Promise.all(
      names.map((cacheName) => caches.match(rangeKey(archive, HEADER), { cacheName })),
    );
    return names.filter((_, i) => headers[i]?.headers.get("etag") === version);
  })().catch(() => []);
  sameVersion.set(archive, areas);
  return areas;
}

async function sameRange(archive, range) {
  let areas = sameVersion.get(archive);
  if (!areas) {
    const version = await caches.match(openKey(archive), { cacheName: STATE_CACHE });
    areas = openVersion(archive, await version?.text());
  }
  const key = rangeKey(archive, range);
  const hits = await Promise.all(
    (await areas).map((cacheName) => caches.match(key, { cacheName })),
  );
  const hit = hits.find(Boolean);
  return hit && partial(hit);
}

const partial = (hit) =>
  new Response(hit.body, { status: 206, statusText: "Partial Content", headers: hit.headers });

async function savedRange(request, range) {
  const url = new URL(request.url);
  const archive = url.origin + url.pathname;
  const key = rangeKey(archive, range);
  const names = await savedAreas();
  const hits = await Promise.all(names.map((cacheName) => caches.match(key, { cacheName })));
  const versionOf = (hit) => hit.headers.get("etag") ?? "";
  const pinned = await pinnedVersion(archive);
  const saved = hits.filter(Boolean);
  let hit = saved.find((candidate) => versionOf(candidate) === pinned);
  // Every area has the header: if none has the pinned version's, that one was replaced or deleted
  if (!hit && (pinned === undefined || range === HEADER)) {
    hit = saved[0];
    if (hit) await pinVersion(archive, versionOf(hit));
  }
  if (!hit) return undefined;
  if (range === HEADER) tellPages(archive, versionOf(hit));
  return partial(hit);
}

/**
 * Online the archive may have been updated: its header comes from the server, a saved one is the
 * fallback. The ranges that follow come from an area saved from that same version, if any.
 */
async function tileRange(event, range) {
  const { request } = event;
  const { origin, pathname, searchParams } = new URL(request.url);
  const archive = origin + pathname;
  // not the map (`r` or `s`, src/map/pmtiles.ts) but a download, or the look whether the server is
  // back. A download asks the server by the header whether what it has is still the same map.
  if (!searchParams.has("r") && !searchParams.has("s"))
    return range === HEADER ? fetch(request) : liveRange(request, range, archive);
  if (range !== HEADER) {
    const same = await sameRange(archive, range);
    if (same) return same;
    return liveRange(request, range, archive);
  }
  const network = liveRange(request, range, archive);
  // a page that has seen a newer version wants no older one (savedMap.ts, map/pmtiles.ts)
  const newer = searchParams.has("v") || request.headers.has("x-owm-newer");
  const header = await (newer
    ? network
    : unlessStuck(event, network, () => savedRange(request, range)));
  openVersion(archive, header.headers.get("etag"));
  return header;
}

async function liveRange(request, range, archive) {
  if (self.navigator.onLine === false) {
    const saved = await savedRange(request, range);
    if (saved) return saved;
  }
  try {
    const response = await fetch(request);
    // online again: the next offline session may pick another saved version
    await unpinVersion(archive);
    return response;
  } catch (error) {
    // cancelled (a page that was left), not failed
    if (request.signal.aborted) throw error;
    const saved = await savedRange(request, range);
    if (saved) return saved;
    throw error;
  }
}

/**
 * What another app shares with the installed app (the manifest's share target) opens as
 * `/?share_text=…`, and a shared private link's fragment (a live location's key, ADR 0009; saved
 * places to import) is then in that query. It never goes to the network: answered with a
 * redirect that moves the query into the fragment, which no request carries (src/lib/incoming.ts
 * reads it from there).
 */
const SHARE = /[?&]share_(?:title|text|url)=/;

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && url.pathname === "/" && SHARE.test(url.search)) {
    event.respondWith(Response.redirect(`${self.location.origin}/#${url.search.slice(1)}`, 303));
  } else if (
    request.mode === "navigate" &&
    !/^\/(api|tiles|assets|map-assets|map-sprites)\//.test(url.pathname) &&
    // the map other websites embed: never the app's page in its place, not even offline
    !/^\/embed(\.html)?$/.test(url.pathname)
  ) {
    event.respondWith(networkFirstPage(event));
  } else if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/map-sprites/")) {
    event.respondWith(cacheFirst(event));
  } else if (url.pathname.startsWith("/map-assets/")) {
    event.respondWith(staleWhileRevalidate(event));
  } else if (url.pathname.endsWith(".pmtiles")) {
    // a slice (sliceUrl in src/map/pmtiles.ts) names its range in the URL
    const slice = url.searchParams.get("s");
    const range = request.headers.get("range") ?? (slice && `bytes=${slice}`);
    if (range) event.respondWith(tileRange(event, range));
  }
});

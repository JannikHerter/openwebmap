import { afterEach, expect, it, vi } from "vitest";
import { writeStored } from "../lib/storage.ts";
import { cancelDownload, currentDownload, subscribeDownload, wifiOnlyKey } from "./downloads.ts";
import { areasKey, type Bbox, readAreas, unfinishedKey } from "./offline.ts";
import { discardUnfinished, goOn, startDownload, watchUnfinished } from "./unfinished.ts";

const bbox: Bbox = [6.9, 50.9, 7, 51];
const plan = { minZoom: 0, maxZoom: 0, tiles: 1 };

/** A PMTiles v3 archive with one uncompressed tile at byte 132. */
function archive() {
  const bytes = new Uint8Array(133);
  bytes.set(new TextEncoder().encode("PMTiles\x03"));
  bytes[8] = 127;
  bytes[16] = 5;
  bytes[56] = 132;
  bytes[64] = 1;
  bytes.set([1, 1, 1], 97);
  bytes.set([1, 0, 1, 1, 1], 127);
  return bytes;
}

/** A device and a server. The place's name is asked for, and comes with `answer`. */
function setup() {
  const storage = new Map([[`owm:${wifiOnlyKey}`, "false"]]);
  const stored = new Map<string, Map<string, Response>>();
  const reads: string[] = [];
  const server = { etag: '"old"', tile: () => {} };
  const connection = Object.assign(new EventTarget(), { type: "wifi" });
  const page = Object.assign(new EventTarget(), { location: { origin: "https://map.test" } });
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { getElementById: () => null }));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  // like the browser's: whoever asks first has it, the others wait
  const held = new Map<string, Promise<unknown>>();
  const request = async (
    name: string,
    { signal, ifAvailable }: LockOptions,
    work: (lock: object | null) => Promise<unknown>,
  ) => {
    const before = held.get(name);
    if (before && ifAvailable) return work(null);
    const run = (before ?? Promise.resolve()).then(() => {
      signal?.throwIfAborted();
      return work({});
    });
    const settled = run
      .catch(() => {})
      .then(() => {
        if (held.get(name) === settled) held.delete(name);
      });
    held.set(name, settled);
    return run;
  };
  vi.stubGlobal("navigator", { language: "en", onLine: true, connection, locks: { request } });
  const urlOf = (key: string | Request) => (typeof key === "string" ? key : key.url);
  vi.stubGlobal("caches", {
    open: async (name: string) => {
      const cache = stored.get(name) ?? new Map<string, Response>();
      stored.set(name, cache);
      return {
        add: async () => {},
        put: async (key: string, value: Response) => void cache.set(key, value),
        match: async (key: string) => cache.get(key)?.clone(),
        keys: async () => [...cache.keys()].map((key) => ({ url: `https://map.test${key}` })),
        delete: async (key: Request) => cache.delete(urlOf(key).slice("https://map.test".length)),
      };
    },
    keys: async () => [...stored.keys()],
    delete: async (name: string) => stored.delete(name),
  });
  // may come before the question
  let answer!: (name?: string) => void;
  const named = new Promise<string | undefined>((resolve) => {
    answer = resolve;
  });
  let lookup: AbortSignal | null | undefined;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("/api/search/reverse")) {
      lookup = init.signal;
      return new Promise((resolve, reject) => {
        void named.then((name) => {
          const place = { geometry: { coordinates: [7, 51] }, properties: { name, osm_id: 1 } };
          resolve(Response.json({ features: name ? [place] : [] }));
        });
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    }
    const range = new Headers(init.headers).get("range") ?? "";
    reads.push(`${url} ${range}`);
    const tile = range === "bytes=132-132";
    if (tile) server.tile();
    return new Response(archive().slice(tile ? 132 : 0), {
      status: 206,
      headers: { etag: server.etag, "content-range": `bytes ${tile ? 132 : 0}-132/133` },
    });
  });
  return {
    reads,
    server,
    connection,
    page,
    answer,
    lookup: () => lookup,
    names: () => [...stored.keys()],
    cache: () => [...stored.values()][0],
    unfinished: () => JSON.parse(storage.get(`owm:${unfinishedKey}`) ?? "null"),
  };
}

const until = (reached: () => boolean) =>
  new Promise<void>((resolve) => {
    if (reached()) return resolve();
    const unsubscribe = subscribeDownload(() => {
      if (!reached()) return;
      unsubscribe();
      resolve();
    });
  });
const tilesDone = () => until(() => currentDownload()?.done === plan.tiles);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("saves the tapped view while looking up its name once, listing it only when both are ready", async () => {
  const { answer, reads, cache, unfinished } = setup();
  const save = startDownload(bbox, plan);
  expect(currentDownload()).toEqual({ done: 0, total: 1 });
  void startDownload([0, 0, 1, 1], plan);
  await tilesDone();
  expect(reads).toHaveLength(4);
  expect(readAreas()).toEqual([]);
  // no map reads it yet
  expect(unfinished()).toMatchObject({ id: expect.stringMatching(/^update-/), bbox });
  expect(cache()?.has("/__owm/complete")).toBe(false);
  answer("Köln");
  await save;
  expect(readAreas()).toEqual([expect.objectContaining({ name: "Köln", bbox, ...plan })]);
  expect(cache()?.has("/__owm/complete")).toBe(true);
  expect(unfinished()).toBeNull();
  expect(currentDownload()).toBeUndefined();
});

it("cancels the lookup after the last tile without keeping anything", async () => {
  const { lookup, names, unfinished } = setup();
  const save = startDownload(bbox, plan);
  await tilesDone();
  cancelDownload();
  await save;
  expect(lookup()?.aborted).toBe(true);
  expect(names()).toEqual([]);
  expect(unfinished()).toBeNull();
  expect(readAreas()).toEqual([]);
  expect(currentDownload()).toBeUndefined();
});

it("goes on at the next visit when the page was closed", async () => {
  const { page, reads, answer, unfinished } = setup();
  const save = startDownload(bbox, plan);
  await tilesDone();
  page.dispatchEvent(new Event("pagehide"));
  await save;
  expect(unfinished()).toMatchObject({ done: 1, tiles: 1 });
  expect(readAreas()).toEqual([]);

  reads.length = 0;
  const next = goOn();
  await tilesDone();
  answer("Köln");
  await next;
  // the tiles were there: only the look whether the map is still the same
  expect(reads.sort()).toEqual([
    "/tiles/basemap.pmtiles bytes=0-16383",
    "/tiles/shields.pmtiles bytes=0-16383",
  ]);
  expect(readAreas()).toEqual([expect.objectContaining({ name: "Köln", bbox })]);
  expect(unfinished()).toBeNull();
});

it("starts over at the next visit when the map was updated in between", async () => {
  const { page, reads, answer, server, cache } = setup();
  const save = startDownload(bbox, plan);
  await tilesDone();
  page.dispatchEvent(new Event("pagehide"));
  await save;
  server.etag = '"new"';
  reads.length = 0;
  const next = goOn();
  await tilesDone();
  answer("Köln");
  await next;
  expect(reads).toHaveLength(4);
  const pieces = [...(cache() ?? [])].filter(([key]) => key.includes(".pmtiles"));
  expect(pieces.map(([, copy]) => copy.headers.get("etag"))).toEqual(Array(4).fill('"new"'));
});

it("doesn't go on by itself on mobile data, only when tapped", async () => {
  const { connection, page, answer, reads } = setup();
  const save = startDownload(bbox, plan);
  await tilesDone();
  page.dispatchEvent(new Event("pagehide"));
  await save;
  reads.length = 0;
  for (const state of [{ type: "cellular" }, { type: "wifi", metered: true }, { saveData: true }]) {
    Object.assign(connection, { type: "wifi", metered: false, saveData: false }, state);
    await goOn();
  }
  expect(reads).toEqual([]);
  const next = goOn(true);
  await tilesDone();
  answer("Köln");
  await next;
  expect(readAreas()).toHaveLength(1);
});

it("one that went on by itself stops when the connection becomes mobile", async () => {
  const { connection, page, unfinished } = setup();
  const save = startDownload(bbox, plan);
  await tilesDone();
  page.dispatchEvent(new Event("pagehide"));
  await save;
  const next = goOn();
  await tilesDone();
  Object.assign(connection, { type: "cellular" }).dispatchEvent(new Event("change"));
  await next;
  expect(currentDownload()?.failed).toBe("network");
  expect(unfinished()).toMatchObject({ done: 1 });
});

it("pauses for the Wi-Fi rule while only the name is missing", async () => {
  const { connection, lookup, names, unfinished } = setup();
  connection.type = "cellular";
  const save = startDownload(bbox, plan);
  await tilesDone();
  writeStored(wifiOnlyKey, true);
  await save;
  expect(lookup()?.aborted).toBe(true);
  expect(names()).toHaveLength(1);
  expect(unfinished()).toMatchObject({ done: 1 });
  expect(readAreas()).toEqual([]);
  expect(currentDownload()?.failed).toBe("network");
});

it("keeps what it has when a request fails, and tries again by itself", async () => {
  vi.useFakeTimers({ toFake: ["setInterval"] });
  const { server, answer, unfinished } = setup();
  watchUnfinished();
  server.tile = () => {
    throw new TypeError("Failed to fetch");
  };
  await startDownload(bbox, plan);
  expect(currentDownload()?.failed).toBe("interrupted");
  expect(unfinished()).toMatchObject({ bbox });
  server.tile = () => {};
  vi.advanceTimersByTime(60_000);
  await tilesDone();
  answer();
  await until(() => !currentDownload());
  // no name there: its coordinates
  expect(readAreas()).toEqual([expect.objectContaining({ name: "50.950, 6.950" })]);
});

it("keeps nothing when the storage fills before the name arrives", async () => {
  const { answer, names, unfinished } = setup();
  const save = startDownload(bbox, plan);
  await tilesDone();
  const write = localStorage.setItem;
  vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (value !== "null") throw new DOMException("Full", "QuotaExceededError");
    write(key, value);
  });
  answer("Köln");
  await save;
  expect(names()).toEqual([]);
  expect(unfinished()).toBeNull();
  expect(readAreas()).toEqual([]);
  expect(currentDownload()?.failed).toBe("save");
});

it("never lists an area whose map changed while it was saved", async () => {
  const { server, lookup, unfinished } = setup();
  server.tile = () => {
    server.etag = '"new"';
  };
  await startDownload(bbox, plan);
  expect(lookup()?.aborted).toBe(true);
  expect(readAreas()).toEqual([]);
  // the next try starts over with the new one
  expect(currentDownload()?.failed).toBe("interrupted");
  expect(unfinished()).toMatchObject({ bbox });
});

/** The same module as in another tab, with the same storage. */
async function otherTab() {
  vi.resetModules();
  return { ...(await import("./unfinished.ts")), ...(await import("./downloads.ts")) };
}

it("waits for the tab that is saving, and leaves the finished area alone", async () => {
  const { answer, names } = setup();
  const other = await otherTab();
  const save = startDownload(bbox, plan);
  await tilesDone();
  const waiting = other.goOn();
  expect(other.currentDownload()).toEqual({ done: 0, total: 1 });
  answer("Köln");
  await save;
  await waiting;
  expect(other.currentDownload()).toBeUndefined();
  expect(readAreas()).toHaveLength(1);
  expect(names()).toHaveLength(1);
});

it("takes over from a tab that was closed", async () => {
  const { page, answer } = setup();
  const other = await otherTab();
  const save = startDownload(bbox, plan);
  await tilesDone();
  page.dispatchEvent(new Event("pagehide"));
  const waiting = other.goOn();
  await save;
  await vi.waitUntil(() => other.currentDownload()?.done === 1);
  answer("Köln");
  await waiting;
  expect(readAreas()).toHaveLength(1);
});

it("stops when another tab cancels", async () => {
  const { names } = setup();
  const other = await otherTab();
  const save = startDownload(bbox, plan);
  await tilesDone();
  await other.discardUnfinished();
  await save;
  expect(currentDownload()).toBeUndefined();
  expect(names()).toEqual([]);
  expect(readAreas()).toEqual([]);
});

it("removes what a killed browser forgot, but nothing that is known or another tab's", async () => {
  vi.useFakeTimers({ toFake: ["setInterval"] });
  const { answer, names } = setup();
  const area = { id: "old", cacheId: "update-new", name: "Köln", bbox, ...plan };
  writeStored(areasKey, [area]);
  writeStored("offline-replacing", ["update-pending"]);
  const mine = ["owm-area-old", "owm-area-update-new", "owm-area-update-pending", "owm-shell-v2"];
  for (const name of [...mine, "owm-area-update-lost"]) await caches.open(name);
  // while another tab is saving, nobody can say whose it is
  const save = startDownload(bbox, plan);
  await tilesDone();
  const other = await otherTab();
  other.watchUnfinished();
  answer("Köln");
  await save;
  await vi.waitUntil(() => !other.currentDownload());
  expect(names()).toContain("owm-area-update-lost");

  (await otherTab()).watchUnfinished();
  await vi.waitUntil(() => !names().includes("owm-area-update-lost"));
  expect(names()).toEqual([...mine, expect.stringMatching(/^owm-area-update-.{36}$/)]);
});

it("discards a paused area", async () => {
  const { page, names, unfinished } = setup();
  const save = startDownload(bbox, plan);
  await tilesDone();
  page.dispatchEvent(new Event("pagehide"));
  await save;
  await discardUnfinished();
  expect(names()).toEqual([]);
  expect(unfinished()).toBeNull();
});

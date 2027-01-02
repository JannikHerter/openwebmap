import { COARSER_TILE } from "@openwebmap/shared/coarser-tile";
import type { NamedTiles } from "@openwebmap/shared/served-region";
import { EtagMismatch } from "pmtiles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rangeKey } from "../offline/ranges.ts";
import {
  InitialRanges,
  initialRanges,
  pmtilesArchive,
  pmtilesTile,
  prepareDirectory,
  RangeSource,
  rangeUrl,
  SharedTiles,
  setNamedTiles,
  setSavedTiles,
  type TileData,
} from "./pmtiles.ts";

const tile = (...bytes: number[]): TileData => ({ data: new Uint8Array(bytes) });

/** A loader whose loads finish when the test says so. */
function controlledLoader() {
  const calls: Array<{
    key: string;
    signal: AbortSignal;
    resolve: (t: TileData) => void;
    reject: (e: Error) => void;
  }> = [];
  const load = (key: string, signal: AbortSignal) =>
    new Promise<TileData>((resolve, reject) => calls.push({ key, signal, resolve, reject }));
  return { calls, load };
}

describe("SharedTiles", () => {
  it("loads a tile asked for twice while on its way once, each caller with its own copy", async () => {
    const { calls, load } = controlledLoader();
    const shared = new SharedTiles(load, 1000);
    const a = shared.get("t/15/1/2", new AbortController().signal);
    const b = shared.get("t/15/1/2", new AbortController().signal);
    expect(calls).toHaveLength(1);
    calls[0]?.resolve(tile(1, 2, 3));
    const [ta, tb] = await Promise.all([a, b]);
    expect([...(ta.data ?? [])]).toEqual([1, 2, 3]);
    expect(ta.data).not.toBe(tb.data);
    // MapLibre hands the buffer to a worker: the next caller still gets the bytes
    structuredClone(ta.data?.buffer, { transfer: [ta.data?.buffer as ArrayBuffer] });
    const again = await shared.get("t/15/1/2", new AbortController().signal);
    expect(calls).toHaveLength(1);
    expect([...(again.data ?? [])]).toEqual([1, 2, 3]);
  });

  it("cancels the load only when every caller gave up", async () => {
    const { calls, load } = controlledLoader();
    const shared = new SharedTiles(load, 1000);
    const first = new AbortController();
    const second = new AbortController();
    const a = shared.get("k", first.signal);
    const b = shared.get("k", second.signal);
    first.abort();
    await expect(a).rejects.toThrow(/abort/);
    expect(calls[0]?.signal.aborted).toBe(false);
    second.abort();
    await expect(b).rejects.toThrow(/abort/);
    expect(calls[0]?.signal.aborted).toBe(true);
    // asked again after that: a new load
    void shared.get("k", new AbortController().signal);
    expect(calls).toHaveLength(2);
  });

  it("passes errors on and doesn't keep them", async () => {
    const { calls, load } = controlledLoader();
    const shared = new SharedTiles(load, 1000);
    const a = shared.get("k", new AbortController().signal);
    calls[0]?.reject(new Error("HTTP 500"));
    await expect(a).rejects.toThrow("HTTP 500");
    void shared.get("k", new AbortController().signal);
    expect(calls).toHaveLength(2);
  });

  it("forgets the least recently used tiles beyond its size", async () => {
    const { calls, load } = controlledLoader();
    const shared = new SharedTiles(load, 20);
    for (const key of ["a", "b", "c", "d", "e"]) {
      const p = shared.get(key, new AbortController().signal);
      calls[calls.length - 1]?.resolve(tile(1, 2, 3, 4, 5));
      await p;
    }
    // five tiles of 5 bytes: a went
    for (const key of ["b", "c", "d", "e"]) void shared.get(key, new AbortController().signal);
    expect(calls).toHaveLength(5);
    void shared.get("a", new AbortController().signal);
    expect(calls).toHaveLength(6);
  });

  it("keeps no empty tiles, and nothing after clear()", async () => {
    const { calls, load } = controlledLoader();
    const shared = new SharedTiles(load, 1000);
    const get = async (key: string, answer: TileData) => {
      const p = shared.get(key, new AbortController().signal);
      calls[calls.length - 1]?.resolve(answer);
      await p;
    };
    await get("raster", { data: null });
    await get("vector", tile());
    await get("some", tile(1));
    void shared.get("raster", new AbortController().signal);
    void shared.get("vector", new AbortController().signal);
    expect(calls).toHaveLength(5);
    shared.clear();
    void shared.get("some", new AbortController().signal);
    expect(calls).toHaveLength(6);
  });

  it("a late reply cannot put a tile from a previous archive back in the cache", async () => {
    const { calls, load } = controlledLoader();
    const shared = new SharedTiles(load, 1000);
    const get = () => shared.get("k", new AbortController().signal);
    const old = get();
    shared.clear();
    const fresh = get();
    expect(calls).toHaveLength(2);
    calls[1]?.resolve(tile(2));
    await fresh;
    calls[0]?.resolve(tile(1));
    await old;
    expect(await get()).toEqual(tile(2));
  });
});

describe("RangeSource", () => {
  afterEach(() => {
    initialRanges.clear();
    vi.unstubAllGlobals();
  });

  it("shares the first view whether the worker or MapLibre gets to a range first", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const url = "https://x.org/a.pmtiles";
    const early = new InitialRanges();
    initialRanges.set(url, early);
    const source = new RangeSource(url);
    const header = { data: new ArrayBuffer(4), etag: '"build"' };
    early.put(rangeUrl(url, 0, 4), header);
    expect(await source.getBytes(0, 4)).toEqual(header);
    const tile = source.getBytes(8, 1, undefined, header.etag);
    const bytes = { data: new Uint8Array([42]).buffer, etag: header.etag };
    // A drag leaves this download running but releases requests outside the first view.
    const other = early.take("outside");
    early.finish(new Set([rangeUrl(url, 8, 1)]));
    expect(await other).toBeUndefined();
    early.put(rangeUrl(url, 8, 1), bytes);
    early.finish();
    expect(await tile).toEqual(bytes);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fetches normally after a worker failure or a different archive version", async () => {
    const url = "https://x.org/a.pmtiles";
    const early = new InitialRanges();
    initialRanges.set(url, early);
    const source = new RangeSource(url);
    const fetch = vi.fn(
      async () => new Response(new Uint8Array([42]), { status: 206, headers: { etag: '"new"' } }),
    );
    vi.stubGlobal("fetch", fetch);
    early.put(rangeUrl(url, 8, 1), { data: new Uint8Array([0]).buffer, etag: '"old"' });
    const pending = source.getBytes(9, 1, undefined, '"new"');
    early.finish();
    for (const result of [await pending, await source.getBytes(8, 1, undefined, '"new"')])
      expect(new Uint8Array(result.data)).toEqual(new Uint8Array([42]));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("uses a directory inside the header read, while respecting the range and the version", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(new Uint8Array([0, 1, 2, 3]), {
          status: 206,
          headers: { etag: '"build"' },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const source = new RangeSource("https://x.org/a.pmtiles");
    const header = await source.getBytes(0, 4);
    const directory = await source.getBytes(1, 3, undefined, header.etag);
    expect(new Uint8Array(directory.data)).toEqual(new Uint8Array([1, 2, 3]));
    await expect(source.getBytes(1, 3, AbortSignal.abort(), header.etag)).rejects.toThrow(/abort/i);
    expect(fetch).toHaveBeenCalledTimes(1);
    await source.getBytes(1, 4, undefined, header.etag);
    await expect(source.getBytes(1, 3, undefined, '"other"')).rejects.toBeInstanceOf(EtagMismatch);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("says so when the archive changed under it, and reloads past the browser cache", async () => {
    const fetches: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      fetches.push(init);
      return new Response(new Uint8Array(4), {
        status: 206,
        headers: { etag: '"new"', "content-length": "4" },
      });
    });
    let changes = 0;
    const source = new RangeSource("https://x.org/a.pmtiles", () => changes++);
    await expect(source.getBytes(0, 4, undefined, '"old"')).rejects.toBeInstanceOf(EtagMismatch);
    expect(changes).toBe(1);
    await source.getBytes(0, 4);
    expect(fetches.map((f) => f.cache)).toEqual(["default", "reload"]);
    // and the service worker offers no saved copy of the old version for it
    expect(fetches.map((f) => new Headers(f.headers).has("x-owm-newer"))).toEqual([false, true]);
  });

  /** Answers from this list, one after the other, each said to be the 4 bytes from 8 on. */
  function serve(...answers: Array<{ bytes: number; etag: string }>) {
    const asked: Array<RequestCache | undefined> = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked.push(init.cache);
      const { bytes, etag } = answers.shift() ?? { bytes: 0, etag: "" };
      return new Response(new Uint8Array(bytes), {
        status: 206,
        headers: { etag, "content-range": "bytes 8-11/100", "content-length": "4" },
      });
    });
    return asked;
  }

  it("asks again past the browser cache for an answer that Chromium cut short", async () => {
    const asked = serve({ bytes: 2, etag: '"build"' }, { bytes: 4, etag: '"build"' });
    const source = new RangeSource("https://x.org/a.pmtiles");
    const { data } = await source.getBytes(8, 4, undefined, '"build"');
    expect(data.byteLength).toBe(4);
    expect(asked).toEqual(["default", "reload"]);
  });

  it("notices that the archive changed when an answer of the old one was cut short", async () => {
    serve({ bytes: 2, etag: '"old"' }, { bytes: 4, etag: '"new"' });
    const source = new RangeSource("https://x.org/a.pmtiles");
    await expect(source.getBytes(8, 4, undefined, '"old"')).rejects.toBeInstanceOf(EtagMismatch);
  });

  describe("with a gateway that has slices", () => {
    const HEADER = '"build-1"';
    /** The header says so; then `answer` gets each request. */
    async function open(answer: (url: string, init: RequestInit) => Response) {
      const asked: Array<{ url: string; range: string | null; cache: unknown }> = [];
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (/[?&]r=0-/.test(url))
          return new Response(new Uint8Array(4), {
            status: 206,
            headers: { etag: HEADER, "x-owm-slices": "1" },
          });
        asked.push({ url, range: new Headers(init.headers).get("range"), cache: init.cache });
        return answer(url, init);
      });
      const source = new RangeSource("https://x.org/a.pmtiles");
      const { etag } = await source.getBytes(0, 4);
      return { asked, read: () => source.getBytes(100, 4, undefined, etag) };
    }
    const bytes = (etag: string, status: number, size = 4, slice = "100-103") =>
      new Response(new Uint8Array(4), {
        status,
        headers: {
          etag,
          "content-length": `${size}`,
          ...(status === 200 ? { "x-owm-slice": slice } : {}),
        },
      });

    it("asks for a file of its own that names the build, without a range", async () => {
      const { asked, read } = await open(() => bytes(HEADER, 200));
      expect((await read()).data.byteLength).toBe(4);
      expect(asked).toEqual([
        { url: "https://x.org/a.pmtiles?s=100-103&b=build-1", range: null, cache: "default" },
      ]);
    });

    it("never takes another build's bytes, whatever the URL said", async () => {
      const { read } = await open(() => bytes('"build-2"', 200));
      await expect(read()).rejects.toBeInstanceOf(EtagMismatch);
    });

    it.each([
      ["the whole archive", 24e9, ""],
      ["another slice", 4, "0-3"],
    ])("goes back to ranges when the server sends %s", async (_, size, slice) => {
      const { asked, read } = await open((url) =>
        url.includes("s=") ? bytes(HEADER, 200, size, slice) : bytes(HEADER, 206),
      );
      await read();
      await read();
      expect(asked.map(({ url, range }) => [url.split("?")[1], range])).toEqual([
        ["s=100-103&b=build-1", null],
        ["r=100-103", "bytes=100-103"],
        ["r=100-103", "bytes=100-103"],
      ]);
    });

    it("learns it from the startup worker's header too", async () => {
      const { asked } = await open(() => bytes(HEADER, 200));
      const url = "https://x.org/a.pmtiles";
      const early = new InitialRanges();
      initialRanges.set(url, early);
      const source = new RangeSource(url);
      const header = { data: new ArrayBuffer(4), etag: HEADER, slices: true };
      early.put(rangeUrl(url, 0, 4), header);
      early.finish();
      await source.getBytes(0, 4);
      await source.getBytes(100, 4, undefined, HEADER);
      expect(asked.at(-1)?.url).toContain("s=100-103");
    });
  });

  it("never hands out half a tile", async () => {
    serve({ bytes: 2, etag: '"build"' }, { bytes: 2, etag: '"build"' });
    const source = new RangeSource("https://x.org/a.pmtiles");
    await expect(source.getBytes(8, 4, undefined, '"build"')).rejects.toThrow("cut short");
  });
});

/** Uncompressed PMTiles v3 with a single tile (1/1/0, id 4) and its directory past the header read. */
function archiveBytes(tile = new Uint8Array([42])) {
  const bytes = new Uint8Array(16389 + tile.length);
  const header = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PMTiles\x03"));
  header.setUint32(8, 127, true); // root directory
  header.setUint32(16, 5, true);
  header.setUint32(40, 16384, true); // leaf directory
  header.setUint32(48, 5, true);
  header.setUint32(56, 16389, true); // tile
  bytes.set([1, 1, 1, 1, 1], 97); // no compression, MVT, minzoom = maxzoom = 1
  header.setInt32(110, 150000000, true); // east 15°
  header.setInt32(114, 600000000, true); // north 60°
  bytes.set([1, 4, 0, 5, 1], 127); // one directory at offset 0, length 5
  bytes.set([1, 4, 1, tile.length, 1], 16384); // one tile at offset 0
  bytes.set(tile, 16389);
  return bytes;
}

function serveArchive(
  beforeRead?: (start: number, init: RequestInit) => Promise<Response | undefined> | undefined,
  bytes = archiveBytes(),
) {
  const reads: number[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get("range") ?? "";
    const [start = 0, end = 0] = range.slice("bytes=".length).split("-").map(Number);
    reads.push(start);
    const response = await beforeRead?.(start, init);
    return response ?? new Response(bytes.slice(start, end + 1), { status: 206 });
  });
  return reads;
}

/** Hold one range request open until an on-demand tile has joined it. */
function holdRange(offset: number) {
  let release!: (response?: Response) => void;
  let started!: (init: RequestInit) => void;
  const ready = new Promise<RequestInit>((resolve) => {
    started = resolve;
  });
  let held = false;
  const reads = serveArchive((start, init) => {
    if (start !== offset || held) return;
    held = true;
    started(init);
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  return { reads, ready, finish: (response?: Response) => release(response) };
}

describe("a tile left out on purpose", () => {
  afterEach(() => vi.unstubAllGlobals());
  const load = (url: string) =>
    pmtilesTile({ url: `pmtiles://${url}`, type: "arrayBuffer" }, new AbortController());
  /** What MapLibre gets to decide by: the error's status, or the tile's bytes. */
  const outcome = (url: string) =>
    load(url).then(
      ({ data }) => [...(data as Uint8Array)],
      (e: Error & { status?: number }) => e.status ?? e.message,
    );

  it("is a 404 for MapLibre, which then takes the coarser tile", async () => {
    serveArchive(undefined, archiveBytes(COARSER_TILE));
    expect(await outcome("https://x.org/coarse.pmtiles/1/1/0")).toBe(404);
    // from the kept tiles too
    expect(await outcome("https://x.org/coarse.pmtiles/1/1/0")).toBe(404);
    // only a source that says so looks for it
    const json = await pmtilesTile(
      { url: "pmtiles://https://x.org/coarse.pmtiles", type: "json" },
      new AbortController(),
    );
    expect(json.data).toMatchObject({ sparse: true, maxzoom: 1 });
  });

  it("isn't a place without a tile: that one stays empty, like the open sea", async () => {
    serveArchive(undefined, archiveBytes(COARSER_TILE));
    expect(await outcome("https://x.org/sea.pmtiles/1/0/0")).toEqual([]);
  });

  it("isn't a request that failed: that one stays an error and is asked for again", async () => {
    let failures = 0;
    serveArchive(async (start) => {
      if (start !== 16389 || failures === 2) return;
      failures++;
      // (a 404 of the server's is no mark either)
      return new Response(null, { status: failures === 1 ? 503 : 404 });
    });
    expect(await outcome("https://x.org/failing.pmtiles/1/1/0")).toBe("tile range: HTTP 503");
    expect(await outcome("https://x.org/failing.pmtiles/1/1/0")).toBe("tile range: HTTP 404");
    expect(await outcome("https://x.org/failing.pmtiles/1/1/0")).toEqual([42]);
  });
});

describe("preparing a view", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads tiles in browsers without AbortSignal.any", async () => {
    serveArchive();
    vi.stubGlobal("AbortSignal", {});
    const archive = pmtilesArchive("https://x.org/embed.pmtiles");
    const tile = await archive.getZxy(1, 1, 0, new AbortController().signal);
    expect(tile?.data).toEqual(new Uint8Array([42]).buffer);
  });

  it("only fetches the directory in bounds and shares it with the real tile at max zoom", async () => {
    const reads = serveArchive();
    const url = "https://x.org/shared.pmtiles";
    await prepareDirectory(url, [-6, 50], 1);
    await prepareDirectory(url, [6, 50], 0);
    expect(reads).toEqual([0]);
    await prepareDirectory(url, [6, 50], 4);
    expect(reads).toEqual([0, 16384]);
    const tile = await pmtilesArchive(url).getZxy(1, 1, 0);
    expect(tile?.data).toEqual(new Uint8Array([42]).buffer);
    expect(reads).toEqual([0, 16384, 16389]);
  });

  it.each([0, 16384])(
    "a tile that joins a failed early read at offset %i still loads",
    async (offset) => {
      const { reads, ready, finish } = holdRange(offset);
      const url = `https://x.org/retry-${offset}.pmtiles`;
      const preparing = prepareDirectory(url, [6, 50], 1);
      await ready;
      const archive = pmtilesArchive(url);
      const calls = vi.spyOn(archive.cache, "getDirectory").mock.calls;
      const requested = archive.getZxy(1, 1, 0);
      if (offset > 0)
        await vi.waitFor(() => expect(calls.some(([, n]) => n === offset)).toBe(true));
      finish(new Response(null, { status: 503 }));
      await preparing;
      expect((await requested)?.data).toEqual(new Uint8Array([42]).buffer);
      expect(reads.filter((start) => start === offset)).toHaveLength(2);
    },
  );

  it.each([0, 16384])(
    "can prepare the next view after a tile's own index read at offset %i failed",
    async (offset) => {
      const { reads, ready, finish } = holdRange(offset);
      const url = `https://x.org/later-${offset}.pmtiles`;
      const archive = pmtilesArchive(url);
      const tile = () => archive.getZxy(1, 1, 0);
      const first = Promise.all([
        expect(tile()).rejects.toThrow("HTTP 503"),
        expect(tile()).rejects.toThrow("HTTP 503"),
      ]);
      await ready;
      finish(new Response(null, { status: 503 }));
      await first;
      expect(reads.filter((start) => start === offset)).toHaveLength(1);
      await prepareDirectory(url, [6, 50], 1);
      expect(reads.filter((start) => start === offset)).toHaveLength(2);
      expect((await tile())?.data).toEqual(new Uint8Array([42]).buffer);
      expect(reads.filter((start) => start === 16384)).toHaveLength(offset === 0 ? 1 : 2);
    },
  );

  it("aborting a tile leaves the shared directory request for the next tile", async () => {
    const { reads, ready, finish } = holdRange(16384);
    const url = "https://x.org/aborted.pmtiles";
    const preparing = prepareDirectory(url, [6, 50], 1);
    const request = await ready;
    const archive = pmtilesArchive(url);
    const calls = vi.spyOn(archive.cache, "getDirectory").mock.calls;
    const first = new AbortController();
    const cancelled = archive.getZxy(1, 1, 0, first.signal);
    const wanted = archive.getZxy(1, 1, 0);
    await vi.waitFor(() => expect(calls.filter(([, n]) => n === 16384)).toHaveLength(2));
    first.abort();
    expect(request.signal?.aborted).toBe(false);
    finish();
    await expect(cancelled).rejects.toThrow(/abort/i);
    await preparing;
    expect((await wanted)?.data).toEqual(new Uint8Array([42]).buffer);
    expect(reads).toEqual([0, 16384, 16389]);
  });

  it("reopens the archive if its ETag changes during an early read", async () => {
    const reads = serveArchive();
    const serve = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const result = await serve(url, init);
      result.headers.set("etag", reads.length === 1 ? '"old"' : '"new"');
      return result;
    });
    const url = "https://x.org/replaced.pmtiles";
    await prepareDirectory(url, [6, 50], 1);
    expect(reads).toEqual([0, 16384]);
    const archive = pmtilesArchive(url);
    expect((await archive.getZxy(1, 1, 0))?.data).toEqual(new Uint8Array([42]).buffer);
    expect((await archive.getHeader()).etag).toBe('"new"');
    expect(reads).toEqual([0, 16384, 0, 16384, 16389]);
  });

  it("skips invalid positions and data-saving or offline sessions", async () => {
    const reads = serveArchive();
    const url = "https://x.org/skipped.pmtiles";
    await prepareDirectory(url, [6, NaN], 1);
    await prepareDirectory(url, [180, 90], 1);
    await prepareDirectory(url, [6, 50], Infinity);
    await prepareDirectory(url, [6, 50], -1);
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    await prepareDirectory(url, [6, 50], 1);
    vi.stubGlobal("navigator", { onLine: false });
    await prepareDirectory(url, [6, 50], 1);
    expect(reads).toHaveLength(0);
    // The usual read still reaches the service worker for an offline area.
    expect((await pmtilesArchive(url).getZxy(1, 1, 0))?.data).toEqual(new Uint8Array([42]).buffer);
  });
});

describe("areas saved from different versions", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const HEADER = "bytes=0-16383";
  const DIRECTORY = "bytes=16384-16388";
  const TILE = "bytes=16389-16389";
  const LONG_TILE = `bytes=16389-${16388 + COARSER_TILE.length}`;

  /** Areas with these ranges, by version. As offline, the worker answers with the first one's. */
  function saveAreas(
    url: string,
    areas: Record<string, string[]>,
    tiles: Record<string, Uint8Array<ArrayBuffer>> = {},
  ) {
    const [pinned = ""] = Object.keys(areas);
    const copy = (version: string, range: string | null) => {
      if (!range || !areas[version]?.includes(range)) return undefined;
      const [start = 0, end = 0] = range.slice("bytes=".length).split("-").map(Number);
      const bytes = archiveBytes(tiles[version]);
      return new Response(bytes.slice(start, end + 1), { headers: { etag: `"${version}"` } });
    };
    vi.stubGlobal("navigator", { onLine: false });
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const hit = copy(pinned, new Headers(init.headers).get("range"));
      if (!hit) throw new TypeError("Failed to fetch");
      return new Response(hit.body, { status: 206, headers: hit.headers });
    });
    vi.stubGlobal("caches", {
      keys: async () => Object.keys(areas).map((version) => `owm-area-${version}`),
      match: async (key: string, { cacheName }: { cacheName: string }) =>
        [HEADER, DIRECTORY, TILE, LONG_TILE]
          .filter((range) => rangeKey(url, range) === key)
          .map((range) => copy(cacheName.slice("owm-area-".length), range))[0],
    });
  }
  /** As if this server offered the layer's tiles by address. */
  const offered = (layer: string) =>
    setNamedTiles(() => ({ [layer]: { path: `/tiles/${layer}/1`, minzoom: 0, maxzoom: 15 } }));
  afterEach(() => setNamedTiles(() => ({})));

  it("without a connection a place that an area knows to be empty is no error", async () => {
    offered("saved-sea");
    const url = "https://x.org/tiles/saved-sea.pmtiles";
    saveAreas(url, { a: [HEADER, DIRECTORY, TILE] });
    expect((await read(`${url}/1/1/0`)).data).toEqual(new Uint8Array([42]));
    // the directory says so, as it does for an archive …
    expect((await read(`${url}/1/0/0`)).data).toEqual(new Uint8Array());
    // … but not about zooms that the area's version doesn't have
    await expect(read(`${url}/2/0/0`)).rejects.toThrow("Failed to fetch");
    await expect(read(`${url}/0/0/0`)).rejects.toThrow("Failed to fetch");
  });

  it("without a connection a tile that an area lacks a part of stays an error", async () => {
    offered("saved-part");
    const url = "https://x.org/tiles/saved-part.pmtiles";
    saveAreas(url, { a: [HEADER, DIRECTORY], b: [HEADER, TILE] });
    await expect(read(`${url}/1/1/0`)).rejects.toThrow("Failed to fetch");
  });

  const read = (url: string) =>
    pmtilesTile(
      { url: `pmtiles://${url}` } as Parameters<typeof pmtilesTile>[0],
      new AbortController(),
    );

  const available = vi.fn(() => true);
  const used = vi.fn();
  setSavedTiles({
    load: () => import("../offline/savedTiles.ts"),
    available,
    used,
  });

  it("draws a tile that only the version the worker didn't pick has", async () => {
    const url = "https://x.org/two-versions.pmtiles";
    saveAreas(url, { a: [HEADER, DIRECTORY], b: [HEADER, DIRECTORY, TILE] });
    // Disconnected during a refresh: no race, but the saved tile still needs replacing.
    available.mockReturnValueOnce(false);
    expect((await read(`${url}/1/1/0`)).data).toEqual(new Uint8Array([42]));
    expect(used).toHaveBeenCalledWith(url);
    // it may lie outside what the picked version covers
    expect((await read(url)).data).toMatchObject({ bounds: undefined });
  });

  it.each([16384, 16389])(
    "uses a whole saved tile when the live read at %i stalls",
    async (offset) => {
      vi.useFakeTimers();
      const url = `https://x.org/stalled-${offset}.pmtiles`;
      saveAreas(
        url,
        { a: [HEADER, DIRECTORY], b: [HEADER, DIRECTORY, TILE] },
        { b: new Uint8Array([99]) },
      );
      vi.stubGlobal("navigator", { onLine: true });
      const { ready, finish } = holdRange(offset);
      const result = vi.fn();
      const tile = read(`${url}/1/1/0`).then(({ data }) => result(data));
      const request = await ready;
      await vi.advanceTimersByTimeAsync(999);
      expect(result).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await tile;
      expect(result).toHaveBeenCalledWith(new Uint8Array([99]));
      expect(request.signal?.aborted).toBe(true);
      finish();
      expect((await read(`${url}/1/1/0`)).data).toEqual(new Uint8Array([42]));
    },
  );

  it("keeps waiting for a slow live tile when no single saved version has all its parts", async () => {
    vi.useFakeTimers();
    const url = "https://x.org/stalled-incomplete.pmtiles";
    saveAreas(url, { a: [HEADER, DIRECTORY], b: [HEADER, TILE] }, { b: new Uint8Array([99]) });
    vi.stubGlobal("navigator", { onLine: true });
    const { ready, finish } = holdRange(16389);
    const tile = read(`${url}/1/1/0`);
    const request = await ready;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(request.signal?.aborted).toBe(false);
    finish();
    expect((await tile).data).toEqual(new Uint8Array([42]));
  });

  it("takes a whole tile rather than one left out, whichever version it is in", async () => {
    const whole = COARSER_TILE.map((byte) => byte + 1);
    const all = [HEADER, DIRECTORY, LONG_TILE];
    for (const [name, tiles] of Object.entries({
      "whole-first": { a: whole, b: COARSER_TILE },
      "whole-last": { a: COARSER_TILE, b: whole },
    })) {
      const url = `https://x.org/${name}.pmtiles`;
      saveAreas(url, { a: all, b: all }, tiles);
      expect((await read(`${url}/1/1/0`)).data).toEqual(whole);
    }
    const url = "https://x.org/both-left-out.pmtiles";
    saveAreas(url, { a: all, b: all }, { a: COARSER_TILE, b: COARSER_TILE });
    await expect(read(`${url}/1/1/0`)).rejects.toMatchObject({ status: 404 });
  });

  it("never completes one version's tile with another's bytes", async () => {
    const url = "https://x.org/incomplete.pmtiles";
    saveAreas(url, { a: [HEADER, DIRECTORY], b: [HEADER, TILE] });
    await expect(read(`${url}/1/1/0`)).rejects.toThrow("Failed to fetch");
  });

  it("doesn't read an update that is still downloading", async () => {
    const url = "https://x.org/half-updated.pmtiles";
    saveAreas(url, { a: [HEADER, DIRECTORY], "update-b": [HEADER, DIRECTORY, TILE] });
    await expect(read(`${url}/1/1/0`)).rejects.toThrow("Failed to fetch");
  });
});

describe("tiles with an address each", () => {
  const ROAD = new Uint8Array([7]);
  const offer = (path: string) => ({ basemap: { path, minzoom: 0, maxzoom: 15 } });
  const archive = "https://x.org/tiles/basemap.pmtiles";
  const load = (url: string, type: "json" | "arrayBuffer" | "image" = "arrayBuffer") =>
    pmtilesTile({ url: `pmtiles://${url}`, type }, new AbortController()).then(({ data }) => data);

  /** A server that hands out tiles at these addresses, beside the archive. */
  function serve(tiles: Record<string, () => Response>) {
    const asked: string[] = [];
    serveArchive();
    const ranges = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      asked.push(new URL(url).pathname);
      if (url.includes(".pmtiles")) return ranges(url, init);
      return tiles[new URL(url).pathname]?.() ?? new Response(null, { status: 404 });
    });
    return asked;
  }
  afterEach(() => {
    setNamedTiles(() => ({}));
    vi.unstubAllGlobals();
  });

  const EVERYWHERE = [-180, -85.051129, 180, 85.051129];

  it("come from there, without the archive's header and directories", async () => {
    const bounds = [5, 45, 15, 55] as const;
    const tiles = ["https://elsewhere.org/{z}/{x}/{y}"]; // (never into the style)
    setNamedTiles(() => ({ basemap: { ...offer("/tiles/basemap/one").basemap, bounds, tiles } }));
    const asked = serve({
      "/tiles/basemap/one/1/1/0": () => new Response(ROAD),
      "/tiles/basemap/one/4/8/5": () => new Response(null, { status: 204 }),
      "/tiles/basemap/one/2/2/1": () => new Response(COARSER_TILE),
    });
    expect(await load(archive, "json")).toEqual({
      tiles: [`pmtiles://${archive}/{z}/{x}/{y}`],
      minzoom: 0,
      maxzoom: 15,
      bounds: EVERYWHERE,
      sparse: true,
    });
    await prepareDirectory(archive, [6, 50], 5);
    expect(asked).toEqual([]);
    expect(await load(`${archive}/1/1/0`)).toEqual(ROAD);
    expect(await load(`${archive}/1/1/0`)).toEqual(ROAD);
    // no tile there: what MapLibre takes for one, for shapes and for pictures
    expect(await load(`${archive}/4/8/5`)).toEqual(new Uint8Array());
    expect(await load(`${archive}/4/8/5`, "image")).toBeNull();
    await expect(load(`${archive}/2/2/1`)).rejects.toMatchObject({ status: 404 });
    expect(asked).not.toContain("/tiles/basemap.pmtiles");
    // beyond the layer's box: answered here, whoever asks
    const before = asked.length;
    for (const place of ["5/15/10", "5/18/10", "5/16/9", "5/16/12"])
      expect(await load(`${archive}/${place}`)).toEqual(new Uint8Array());
    expect(asked).toHaveLength(before);
    expect(asked.filter((path) => path.endsWith("/1/1/0"))).toHaveLength(1);
  });

  it("a layer without an offer is read from its archive", async () => {
    setNamedTiles(() => offer("/tiles/basemap/two"));
    const asked = serve({});
    expect(await load("https://x.org/tiles/overlays.pmtiles/1/1/0")).toEqual(new Uint8Array([42]));
    expect(new Set(asked)).toEqual(new Set(["/tiles/overlays.pmtiles"]));
  });

  it("a server that has gone back to archives only gets one wrong question", async () => {
    setNamedTiles(() => offer("/tiles/basemap/gone"));
    const asked = serve({});
    const other = "https://x.org/tiles/basemap.pmtiles?v=1";
    expect(await load(`${other}/1/1/0`)).toEqual(new Uint8Array([42]));
    expect(await load(`${other}/1/0/0`)).toEqual(new Uint8Array());
    expect(asked.filter((path) => path.startsWith("/tiles/basemap/"))).toHaveLength(1);
  });

  it("an offer that changes under an open map counts for its next tiles", async () => {
    let now: NamedTiles = {
      ...offer("/tiles/basemap/small").basemap,
      bounds: [5, 45, 8, 55],
    };
    setNamedTiles(() => ({ basemap: now }));
    const asked = serve({
      "/tiles/basemap/small/6/32/20": () => new Response(ROAD),
      "/tiles/basemap/large/6/32/20": () => new Response(new Uint8Array([8])),
      "/tiles/basemap/large/6/35/20": () => new Response(new Uint8Array([8])),
    });
    // MapLibre keeps the box it has until it hears another one: it must not hear where the layer
    // ends, and must forget where a saved archive did
    expect(await load(archive, "json")).toMatchObject({ bounds: EVERYWHERE });
    expect(await load(`${archive}/6/32/20`)).toEqual(ROAD);
    expect(await load(`${archive}/6/35/20`)).toEqual(new Uint8Array());

    now = { path: "/tiles/basemap/large", minzoom: 0, maxzoom: 14, bounds: [5, 45, 20, 55] };
    // both of the new build, also the one that is still in memory from the old one
    expect(await load(`${archive}/6/32/20`)).toEqual(new Uint8Array([8]));
    expect(await load(`${archive}/6/35/20`)).toEqual(new Uint8Array([8]));
    // closer than the new build goes: the coarser tile, drawn larger
    const before = asked.length;
    await expect(load(`${archive}/15/17000/11000`)).rejects.toMatchObject({ status: 404 });
    expect(asked).toHaveLength(before);
  });

  it("one that fails is an error, and is asked for again", async () => {
    setNamedTiles(() => offer("/tiles/basemap/three"));
    let status = 503;
    const asked = serve({
      "/tiles/basemap/three/3/1/0": () =>
        status === 200 ? new Response(ROAD) : new Response(null, { status }),
    });
    await expect(load(`${archive}/3/1/0`)).rejects.toThrow("tile: HTTP 503");
    status = 200;
    expect(await load(`${archive}/3/1/0`)).toEqual(ROAD);
    expect(asked).not.toContain("/tiles/basemap.pmtiles");
  });

  it("without a connection the saved area has them, a part of the archive", async () => {
    setNamedTiles(() => offer("/tiles/basemap/four"));
    const saved = vi.fn(async () => ({ data: new Uint8Array([9]) }));
    setSavedTiles({
      load: async () => ({ savedTile: saved }),
      available: () => true,
      used: () => {},
    });
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
    expect(await load(`${archive}/4/1/0`)).toEqual(new Uint8Array([9]));
    expect(saved).toHaveBeenCalledWith(`pmtiles://${archive}/4/1/0`, expect.anything());
  });
});

describe("the first view from a worker", () => {
  const basemap = "https://x.org/tiles/basemap.pmtiles";
  const view = { center: [6, 50] as [number, number], zoom: 5, pitch: 0, bearing: 0 };

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal("location", { origin: "https://x.org", search: "", hash: "#map=5/50/6" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("the page waits for a slow worker, but not for one that ended without a word", async () => {
    const workers: FakeWorker[] = [];
    class FakeWorker {
      onmessage = (_: { data: unknown }) => {};
      postMessage = vi.fn();
      terminate = vi.fn();
      constructor() {
        workers.push(this);
      }
    }
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("document", {
      documentElement: { hasAttribute: () => true },
      querySelectorAll: () => [],
    });
    vi.stubGlobal("innerWidth", 412);
    vi.stubGlobal("innerHeight", 839);
    const reads = serveArchive();
    const { startInitialTiles } = await import("./startup.ts");
    const { RangeSource } = await import("./pmtiles.ts");
    startInitialTiles(view);
    const [worker] = workers;
    if (!worker) throw new Error("no worker started");
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    const header = new RangeSource(basemap).getBytes(0, 7);
    for (let i = 0; i < 40; i++) {
      worker.onmessage({ data: "alive" });
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(reads).toEqual([]);
    // the browser killed it: no error, no message
    await vi.advanceTimersByTimeAsync(3000);
    expect(new TextDecoder().decode((await header).data)).toBe("PMTiles");
    expect(reads).toEqual([0]);
    expect(worker.terminate).toHaveBeenCalled();
    // later ranges don't wait at all
    await new RangeSource(basemap).getBytes(16389, 1);
    expect(reads).toEqual([0, 16389]);
  });

  it("the worker names its downloads once it knows them, so a stalled one holds up no other range", async () => {
    const { reads, ready, finish } = holdRange(16389);
    const serve = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const result = await serve(url, init);
      result.headers.set("etag", '"build"');
      return result;
    });
    const messages: unknown[] = [];
    vi.stubGlobal("postMessage", (message: unknown) => messages.push(structuredClone(message)));
    const scope = { onmessage: (_: { data: unknown }) => {}, close: vi.fn() };
    vi.stubGlobal("self", scope);
    await import("./startup.ts");
    scope.onmessage({ data: { ...view, width: 10, height: 10, named: {} } });
    await ready;
    const inFlight = new Set([rangeUrl(basemap, 16389, 1)]);
    await vi.waitFor(() => expect(messages).toContainEqual({ archive: basemap, inFlight }));
    expect(messages).not.toContain("done");
    finish();
    await vi.waitFor(() => expect(messages.at(-1)).toBe("done"));
    expect(scope.close).toHaveBeenCalled();
    expect(reads.filter((start) => start === 16389)).toHaveLength(1);
  });

  it("the worker asks for tiles by address where the server has them", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(new URL(url).pathname);
      return new Response(new Uint8Array([7]), { status: url.includes("/5/") ? 200 : 503 });
    });
    const messages: { archive?: string; key?: string; result?: { data: ArrayBuffer } }[] = [];
    vi.stubGlobal("postMessage", (message: object) => messages.push(structuredClone(message)));
    const scope = { onmessage: (_: { data: unknown }) => {}, close: vi.fn() };
    vi.stubGlobal("self", scope);
    await import("./startup.ts");
    // 1000 pixels are three tiles wide, the map's data only one
    const bounds = [1, 46, 10, 52];
    const named = { [basemap]: { path: "/tiles/basemap/one", minzoom: 0, maxzoom: 15, bounds } };
    scope.onmessage({ data: { ...view, width: 1000, height: 10, named } });
    await vi.waitFor(() => expect(scope.close).toHaveBeenCalled());
    const key = "https://x.org/tiles/basemap/one/5/16/10";
    expect(asked).toContain(new URL(key).pathname);
    expect(asked).not.toContain(new URL(basemap).pathname);
    expect(messages).toContainEqual({ archive: basemap, inFlight: new Set([key]) });
    const tile = messages.find((message) => message.key === key)?.result;
    expect([...new Uint8Array(tile?.data ?? new ArrayBuffer())]).toEqual([7]);

    // the page takes it from there
    const { initialRanges, InitialRanges, pmtilesTile, setNamedTiles } = await import(
      "./pmtiles.ts"
    );
    setNamedTiles(() => ({ basemap: named[basemap] as { path: string; minzoom: 0; maxzoom: 15 } }));
    const ranges = new InitialRanges();
    initialRanges.set(basemap, ranges);
    const before = asked.length;
    const shown = pmtilesTile(
      { url: `pmtiles://${basemap}/5/16/10`, type: "arrayBuffer" },
      new AbortController(),
    );
    ranges.put(key, tile);
    expect((await shown).data).toEqual(new Uint8Array([7]));
    expect(asked).toHaveLength(before);
  });

  it("what the worker heard from a server without such addresses the page doesn't ask again", async () => {
    const workers: { onmessage: (_: { data: unknown }) => void }[] = [];
    vi.stubGlobal(
      "Worker",
      class {
        onmessage = () => {};
        postMessage() {}
        terminate() {}
        constructor() {
          workers.push(this);
        }
      },
    );
    vi.stubGlobal("document", {
      documentElement: { hasAttribute: () => true },
      querySelectorAll: () => [],
    });
    vi.stubGlobal("innerWidth", 412);
    vi.stubGlobal("innerHeight", 839);
    serveArchive();
    const ranges = fetch;
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes(".pmtiles")) return ranges(url, init);
      asked.push(url);
      return new Response(null, { status: 404 });
    });
    const { startInitialTiles } = await import("./startup.ts");
    const { pmtilesTile, setNamedTiles } = await import("./pmtiles.ts");
    setNamedTiles(() => ({ basemap: { path: "/tiles/basemap/old", minzoom: 0, maxzoom: 15 } }));
    startInitialTiles(view);
    const [worker] = workers;
    const key = "https://x.org/tiles/basemap/old/1/1/0";
    worker?.onmessage({ data: { archive: basemap, inFlight: new Set([key]) } });
    const url = `pmtiles://${basemap}/1/1/0`;
    const shown = pmtilesTile({ url, type: "arrayBuffer" }, new AbortController());
    worker?.onmessage({ data: { gone: "/tiles/basemap/old" } });
    worker?.onmessage({ data: { archive: basemap, key, result: undefined } });
    worker?.onmessage({ data: { archive: basemap } });
    expect((await shown).data).toEqual(new Uint8Array([42]));
    expect(asked).toEqual([]);
  });

  it("the worker tells an address that is gone from a download that failed", async () => {
    const messages: unknown[] = [];
    vi.stubGlobal("postMessage", (message: unknown) => messages.push(structuredClone(message)));
    const scope = { onmessage: (_: { data: unknown }) => {}, close: vi.fn() };
    vi.stubGlobal("self", scope);
    const status: Record<string, number> = { basemap: 404, shields: 503, overlays: 404 };
    vi.stubGlobal(
      "fetch",
      async (url: string) => new Response(null, { status: status[url.split("/")[4] ?? ""] ?? 500 }),
    );
    await import("./startup.ts");
    const offer = (layer: string) => ({ path: `/tiles/${layer}/1`, minzoom: 0, maxzoom: 15 });
    const named = {
      [basemap]: offer("basemap"),
      "https://x.org/tiles/shields.pmtiles": offer("shields"),
      "https://x.org/tiles/overlays.pmtiles": offer("overlays"),
    };
    scope.onmessage({ data: { ...view, zoom: 7, width: 10, height: 10, named } });
    await vi.waitFor(() => expect(scope.close).toHaveBeenCalled());
    expect(messages.filter((m) => typeof m === "object" && m && "gone" in m)).toEqual([
      { gone: "/tiles/basemap/1" },
    ]);
  });
});

describe("rangeUrl", () => {
  it("names the bytes in the URL", () => {
    expect(rangeUrl("https://x.org/tiles/basemap.pmtiles", 100, 50)).toBe(
      "https://x.org/tiles/basemap.pmtiles?r=100-149",
    );
    expect(rangeUrl("https://x.org/a.pmtiles?v=2", 0, 16384)).toBe(
      "https://x.org/a.pmtiles?v=2&r=0-16383",
    );
  });
});

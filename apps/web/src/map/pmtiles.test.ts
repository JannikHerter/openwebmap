import { EtagMismatch } from "pmtiles";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RangeSource, rangeUrl, SharedTiles, type TileData } from "./pmtiles.ts";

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
});

describe("RangeSource", () => {
  afterEach(() => vi.unstubAllGlobals());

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

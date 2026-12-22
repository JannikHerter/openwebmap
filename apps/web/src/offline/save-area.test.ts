import { afterEach, expect, it, vi } from "vitest";
import { type Bbox, rangeKey, saveArea } from "./offline.ts";

const world: Bbox = [-180, -85, 180, 85];
const plan = { minZoom: 0, maxZoom: 1, tiles: 5 };
const base = "/tiles/basemap.pmtiles";
const shields = "/tiles/shields.pmtiles";

/** Uncompressed PMTiles v3. A leaf beyond the header points at three ranges in file
 * order 1+2 (shared), 3, a one-byte gap, then 0. Only the shields have tile 4. */
function archive(url: string) {
  const bytes = new Uint8Array(16406);
  const h = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PMTiles\x03"));
  const leaf = url === base ? [3, 0, 1, 2, 1, 2, 1, 1, 2, 2, 6, 1, 0] : [1, 4, 1, 1, 1];
  h.setUint32(8, 127, true);
  h.setUint32(16, 5, true);
  h.setUint32(40, 16384, true);
  h.setUint32(48, leaf.length, true);
  h.setUint32(56, 16400, true);
  h.setUint32(64, 6, true);
  bytes.set([1, 1, 1, 0, 1], 97);
  bytes.set([1, 0, 0, leaf.length, 1], 127);
  bytes.set(leaf, 16384);
  bytes.set([11, 12, 13, 14, 15, 16], 16400);
  return bytes;
}

function setup(intercept?: (url: string, range: string, response: Response) => Response) {
  const saved = new Map<string, Response>();
  const remove = vi.fn();
  const publish = vi.fn();
  const controller = new AbortController();
  const progress = vi.fn();
  const reads: string[] = [];
  vi.stubGlobal("window", { location: { origin: "https://map.test" } });
  vi.stubGlobal("localStorage", { setItem: publish, getItem: () => publish.mock.lastCall?.[1] });
  vi.stubGlobal("caches", {
    open: async () => ({
      add: async () => {},
      put: async (key: string, res: Response) => saved.set(key, res),
    }),
    delete: remove,
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get("range") ?? "";
    reads.push(rangeKey(url, range));
    const [start = 0, end = 0] = range.slice(6).split("-").map(Number);
    const bytes = archive(url);
    const response = new Response(bytes.slice(start, end + 1), {
      status: 206,
      headers: {
        "content-range": `bytes ${start}-${end}/${bytes.length}`,
        "content-type": "application/octet-stream",
        etag: `"${url}"`,
      },
    });
    return intercept?.(url, range, response) ?? response;
  });
  const save = (update?: Parameters<typeof saveArea>[5]) =>
    saveArea("world", world, plan, progress, controller.signal, update);
  return { saved, remove, publish, controller, progress, reads, save };
}

afterEach(() => vi.unstubAllGlobals());

it("joins only adjacent ranges and saves each original request once, including the indexes", async () => {
  const { saved, progress, reads, save } = setup();
  const area = await save();
  const keys = (url: string, ranges: string[]) => ranges.map((r) => rangeKey(url, `bytes=${r}`));
  const indexes = [
    ...keys(base, ["0-16383", "16384-16396"]),
    ...keys(shields, ["0-16383", "16384-16388", "16400-16400"]),
  ];
  expect(reads.sort()).toEqual([...indexes, ...keys(base, ["16400-16403", "16405-16405"])].sort());
  expect([...saved.keys()].sort()).toEqual(
    [...indexes, ...keys(base, ["16400-16401", "16402-16403", "16405-16405"])].sort(),
  );
  let bytes = 0;
  for (const [key, response] of saved) {
    const url = new URL(key, "https://map.test");
    const range = url.searchParams.get("owm-range")?.slice(6) ?? "";
    const [start = 0, end = 0] = range.split("-").map(Number);
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-range": `bytes ${range}/16406`,
      "content-length": String(end - start + 1),
      "content-type": "application/octet-stream",
      etag: `"${url.pathname}"`,
    });
    expect(await response.arrayBuffer()).toEqual(
      archive(url.pathname).slice(start, end + 1).buffer,
    );
    bytes += end - start + 1;
  }
  expect(area).toMatchObject({ tiles: 5, bytes });
  expect(progress.mock.calls).toEqual([
    [1, 5],
    [2, 5],
    [3, 5],
    [4, 5],
    [5, 5],
  ]);
});

it("can still save from exact ranges when the service worker misses a grouped request", async () => {
  const { save, saved } = setup((_, range, res) => {
    if (range === "bytes=16400-16403") throw new TypeError("Failed to fetch");
    return res;
  });
  await save();
  expect(saved.size).toBe(8);
});

it.each(["etag", "content-range", "length", "status"])(
  "rejects a changed %s without publishing a partial area",
  async (field) => {
    const { save, remove, publish } = setup((_, range, res) => {
      if (range !== "bytes=16400-16403") return res;
      if (field === "length")
        return new Response(new Uint8Array(3), { status: 206, headers: res.headers });
      if (field === "status") return new Response();
      res.headers.set(field, field === "etag" ? '"new"' : "bytes 16401-16404/16406");
      return res;
    });
    await expect(save()).rejects.toThrow("tile download");
    expect(remove).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
  },
);

it("saves an update only from the expected archives and leaves publishing to the updater", async () => {
  const { save, remove, publish } = setup();
  const versions = new Map([base, shields].map((url) => [url, `"${url}"`]));
  await expect(save({ id: "next", versions })).resolves.toMatchObject({ id: "next" });
  expect(remove).not.toHaveBeenCalled();
  versions.set(shields, '"newer"');
  await expect(save({ id: "next", versions })).rejects.toThrow("tile download");
  expect(remove).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
});

it("stops progress and discards the cache when cancelled during a write", async () => {
  const { save, progress, controller, remove, publish } = setup();
  progress.mockImplementationOnce(() => controller.abort());
  await expect(save()).rejects.toMatchObject({ name: "AbortError" });
  expect(progress).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
});

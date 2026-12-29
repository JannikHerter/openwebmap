import { afterEach, describe, expect, it, vi } from "vitest";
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
  const controller = new AbortController();
  const progress = vi.fn();
  const reads: string[] = [];
  const add = vi.fn(async (_request: Request) => {});
  vi.stubGlobal("window", { location: { origin: "https://map.test" } });
  vi.stubGlobal("caches", {
    open: async () => ({
      add,
      put: async (key: string, res: Response) => saved.set(key, res),
      match: async (key: string) => saved.get(key)?.clone(),
      keys: async () => [...saved.keys()].map((key) => ({ url: `https://map.test${key}` })),
      delete: async ({ url }: Request) => saved.delete(url.slice("https://map.test".length)),
    }),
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
  const save = (options?: Omit<Parameters<typeof saveArea>[5], "id">) =>
    saveArea("world", world, plan, progress, controller.signal, { id: "area", ...options });
  return { saved, controller, progress, reads, save, add };
}

afterEach(() => vi.unstubAllGlobals());

it("saves the Noto notice before downloading glyphs, even on a first save", async () => {
  const { add, save } = setup();
  add.mockImplementation(async (request) => {
    if (new URL(request.url).pathname === "/map-assets/fonts/OFL.txt")
      throw new Error("notice unavailable");
  });
  await expect(save()).rejects.toThrow("notice unavailable");
  expect(add.mock.calls.some(([request]) => request.url.endsWith(".pbf"))).toBe(false);
});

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

it.each(["etag", "content-range", "length", "status"])("rejects a changed %s", async (field) => {
  const { save } = setup((_, range, res) => {
    if (range !== "bytes=16400-16403") return res;
    if (field === "length")
      return new Response(new Uint8Array(3), { status: 206, headers: res.headers });
    if (field === "status") return new Response();
    res.headers.set(field, field === "etag" ? '"new"' : "bytes 16401-16404/16406");
    return res;
  });
  await expect(save()).rejects.toThrow("tile download");
});

it("saves an update only from the expected archives", async () => {
  const { save } = setup();
  const versions = new Map([base, shields].map((url) => [url, `"${url}"`]));
  await expect(save({ versions })).resolves.toMatchObject({ id: "area" });
  versions.set(shields, '"newer"');
  await expect(save({ versions })).rejects.toThrow("tile download");
});

it("stops progress when cancelled during a write", async () => {
  const { save, progress, controller } = setup();
  progress.mockImplementationOnce(() => controller.abort());
  await expect(save()).rejects.toMatchObject({ name: "AbortError" });
  expect(progress).toHaveBeenCalledOnce();
});

describe("going on with an interrupted save", () => {
  const header = (url: string) => rangeKey(url, "bytes=0-16383");
  const last = rangeKey(base, "bytes=16405-16405");
  /** Everything but the last tile is there. Then `between` happens. */
  async function interrupted(between: (saved: Map<string, Response>) => void) {
    let etag = "";
    const { saved, reads, save, progress } = setup((_, _range, res) => {
      if (etag) res.headers.set("etag", etag);
      return res;
    });
    await save();
    saved.delete(last);
    const update = () => {
      etag = '"new"';
    };
    between(saved);
    reads.length = 0;
    progress.mockClear();
    return { saved, reads, save, progress, update };
  }

  it("asks only for the headers and what is missing", async () => {
    const { reads, save, saved, progress } = await interrupted(() => {});
    const area = await save({ resumed: true });
    expect(reads.sort()).toEqual([header(base), last, header(shields)].sort());
    expect(saved.size).toBe(8);
    expect(progress.mock.calls).toEqual([
      [4, 5],
      [5, 5],
    ]);
    // as large as one saved in one go
    vi.unstubAllGlobals();
    expect(area.bytes).toBe((await setup().save()).bytes);
  });

  it("downloads a damaged piece again", async () => {
    const damaged = rangeKey(base, "bytes=16400-16401");
    const other = rangeKey(base, "bytes=16402-16403");
    const { reads, save, saved } = await interrupted((saved) => {
      const { headers } = saved.get(damaged) as Response;
      saved.set(damaged, new Response(new Uint8Array(1), { headers }));
      saved.set(other, new Response(new Uint8Array(2), { headers: { etag: '"old"' } }));
    });
    await save({ resumed: true });
    expect(reads.sort()).toEqual(
      [header(base), rangeKey(base, "bytes=16400-16403"), last, header(shields)].sort(),
    );
    expect(await saved.get(damaged)?.arrayBuffer()).toEqual(new Uint8Array([11, 12]).buffer);
    expect(await saved.get(other)?.arrayBuffer()).toEqual(new Uint8Array([13, 14]).buffer);
  });

  it.each(["at once", "after it stopped while it threw the old map away"])(
    "starts over when the map was updated meanwhile, %s",
    async (when) => {
      const { reads, save, saved, update } = await interrupted((saved) => {
        // a piece the new map no longer has at this place
        saved.set(rangeKey(base, "bytes=99-100"), new Response("ab", { headers: { etag: "old" } }));
        if (when !== "at once") saved.delete(header(base));
      });
      update();
      await save({ resumed: true });
      expect(reads).toHaveLength(7);
      expect(saved.size).toBe(8);
      for (const copy of saved.values()) expect(copy.headers.get("etag")).toBe('"new"');
    },
  );

  it("starts over when the server doesn't say which version it has", async () => {
    const { save, reads } = await interrupted((saved) => {
      for (const copy of saved.values()) copy.headers.set("etag", 'W/"weak"');
    });
    await save({ resumed: true });
    expect(reads).toHaveLength(7);
  });
});

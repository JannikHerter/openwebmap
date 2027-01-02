import type { Map as MapLibreMap } from "maplibre-gl";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { DEM_SOURCE } from "../map/style.ts";

/** The version the map has read, by address. */
const read = new Map<string, string>();
let fallback: Parameters<typeof import("../map/pmtiles.ts").setSavedTiles>[0];
vi.mock("../map/pmtiles.ts", async (original) => ({
  ...(await original<typeof import("../map/pmtiles.ts")>()),
  setSavedTiles: (tiles: typeof fallback) => {
    fallback = tiles;
  },
  pmtilesArchive: (url: string) => ({
    getHeader: async () => ({ etag: read.get(url) ?? '"b"' }),
  }),
}));

const ARCHIVE = "https://owm.test/tiles/basemap.pmtiles";
const GLYPHS = "https://owm.test/map-assets/fonts/Noto Sans Regular/512-767.pbf";
let tell: (data: { archive: string; saved?: string }) => void;
let server: () => Promise<Response>;
let savedMap: typeof import("./savedMap.ts");

/** A map with the basemap, idle as soon as it has drawn again. */
function fakeMap() {
  const handlers = new Map<string, () => void>();
  const source = { url: `pmtiles://${ARCHIVE}`, setUrl: vi.fn() };
  const map = {
    once: (type: string, handler: () => void) => handlers.set(type, handler),
    getSource: (id: string) => (id === "protomaps" ? source : undefined),
    triggerRepaint: () => handlers.get("idle")?.(),
  };
  return { map: map as unknown as MapLibreMap, source };
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  read.clear();
  read.set(ARCHIVE, '"a"');
  const live = (etag: string) => new Response("x", { status: 206, headers: { etag } });
  server = async () => live('"b"');
  vi.stubGlobal(
    "fetch",
    vi.fn(() => server()),
  );
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: { origin: "https://owm.test" } }),
  );
  vi.stubGlobal("navigator", {
    onLine: true,
    languages: ["en"],
    userAgent: "",
    serviceWorker: {
      addEventListener: (_: string, handler: (event: { data: unknown }) => void) => {
        tell = (data) => handler({ data });
      },
    },
  });
  // the first one compiles the module: over 10 s on a busy machine
  savedMap = await import("./savedMap.ts");
}, 60_000);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("says so until the server answers, and then shows the newer map", async () => {
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  const answers = server;
  server = async () => {
    throw new TypeError("no route");
  };
  tell({ archive: ARCHIVE, saved: '"a"' });
  await vi.advanceTimersByTimeAsync(0);
  expect(savedMap.showsSavedMap()).toBe(true);
  // the browser says it is online before anything gets through
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(9_000);
  expect(savedMap.showsSavedMap()).toBe(true);
  server = answers;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(savedMap.showsSavedMap()).toBe(false);
  expect(source.setUrl).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(`^pmtiles://${ARCHIVE}\\?v=\\d+$`),
  );
  // the first request fails only now, and the worker tells of a copy that nobody reads
  tell({ archive: ARCHIVE, saved: '"a"' });
  await vi.advanceTimersByTimeAsync(0);
  expect(savedMap.showsSavedMap()).toBe(false);
  // no more requests once it is back
  const requests = vi.mocked(fetch).mock.calls.length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetch).toHaveBeenCalledTimes(requests);
});

it("reads the archive anew when the server no longer offers its tiles by address", async () => {
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  const tiles = { basemap: { path: "/tiles/basemap/old", minzoom: 0, maxzoom: 15 } };
  savedMap.reopenChanged(tiles, { ...tiles });
  await vi.advanceTimersByTimeAsync(0);
  expect(source.setUrl).not.toHaveBeenCalled();
  savedMap.reopenChanged(tiles, {});
  await vi.advanceTimersByTimeAsync(0);
  expect(source.setUrl).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(`^pmtiles://${ARCHIVE}\\?v=\\d+$`),
  );
});

it("asks which build of the tiles by address it is before it leaves the saved map", async () => {
  const region = (build: string) =>
    JSON.stringify({
      countries: ["de"],
      bounds: [5, 45, 15, 55],
      roadLimitM: 1,
      tiles: { basemap: { path: `/tiles/basemap/${build}`, minzoom: 0, maxzoom: 15 } },
    });
  let stored: string | null = region("old");
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === "owm:region" ? stored : null),
    setItem: (_: string, value: string) => (stored = value),
  });
  vi.resetModules();
  savedMap = await import("./savedMap.ts");
  const { servedTiles } = await import("../lib/servedRegion.ts");
  const { setNamedTiles } = await import("../map/pmtiles.ts");
  setNamedTiles(servedTiles);
  onTestFinished(() => setNamedTiles(() => ({})));
  let answer = () => new Response("", { status: 503 });
  vi.mocked(fetch).mockImplementation(async (url) =>
    url === "/tiles/region.json" ? answer() : server(),
  );
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  // the page started without a connection
  expect(await savedMap.refreshTiles()).toBe(false);
  tell({ archive: ARCHIVE, saved: '"a"' });
  await vi.advanceTimersByTimeAsync(10_000);
  // the archive is back, but which build is it?
  expect(savedMap.showsSavedMap()).toBe(true);
  expect(source.setUrl).not.toHaveBeenCalled();
  // and another one while the map was without a connection
  for (const [build, archive, saved] of [
    ["new", ARCHIVE, '"a"'],
    ["newer", ARCHIVE, '"b"'],
    // only a layer without such addresses came from a saved area
    ["newest", "https://owm.test/tiles/shields.pmtiles", '"b"'],
  ] as const) {
    answer = () => new Response(region(build));
    tell({ archive, saved });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(servedTiles().basemap?.path).toBe(`/tiles/basemap/${build}`);
    expect(source.setUrl).toHaveBeenCalledOnce();
    expect(savedMap.showsSavedMap()).toBe(false);
    source.setUrl.mockClear();
  }
}, 60_000);

it("drops terrain tiles first, as MapLibre would keep parts of the old ones", async () => {
  const { map } = fakeMap();
  const done: string[] = [];
  const terrain = {
    type: "raster-dem",
    url: "pmtiles://https://owm.test/tiles/terrain.pmtiles",
    setUrl: () => done.push("address"),
  };
  Object.assign(map, {
    getSource: (id: string) => (id === DEM_SOURCE ? terrain : undefined),
    style: { tileManagers: { [DEM_SOURCE]: { clearTiles: () => done.push("cleared") } } },
  });
  savedMap.trackSavedMap(map);
  savedMap.reopenChanged({ terrain: { path: "/tiles/terrain/old", minzoom: 0, maxzoom: 12 } }, {});
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toEqual(["cleared", "address"]);
});

it("leaves the map alone when the server has the same version", async () => {
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  read.set(ARCHIVE, '"b"');
  tell({ archive: ARCHIVE, saved: '"b"' });
  await vi.advanceTimersByTimeAsync(0);
  expect(savedMap.showsSavedMap()).toBe(true);
  tell({ archive: ARCHIVE });
  await vi.advanceTimersByTimeAsync(0);
  expect(savedMap.showsSavedMap()).toBe(false);
  expect(source.setUrl).not.toHaveBeenCalled();
});

it("replaces it too when the server answers before there is a map", async () => {
  tell({ archive: ARCHIVE, saved: '"a"' });
  await vi.advanceTimersByTimeAsync(0);
  tell({ archive: ARCHIVE });
  await vi.advanceTimersByTimeAsync(0);
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  await vi.advanceTimersByTimeAsync(0);
  expect(source.setUrl).toHaveBeenCalledOnce();
});

/** The saved areas: the version each cache holds. The list changes in this tab or another one. */
async function saved(areas: Record<string, string>, here = true, key = "offline-areas") {
  const list = Object.keys(areas).map((cacheId, i) => ({
    id: `area ${i}`,
    cacheId,
    bbox: [26, 44.38, 26.19, 44.48],
  }));
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(list) });
  vi.stubGlobal("caches", {
    match: async (_: string, { cacheName }: { cacheName: string }) =>
      new Response(null, { headers: { etag: areas[cacheName.replace("owm-area-", "")] ?? "" } }),
  });
  window.dispatchEvent(
    here
      ? new CustomEvent("owm-storage", { detail: key })
      : Object.assign(new Event("storage"), { key: `owm:${key}` }),
  );
  await vi.advanceTimersByTimeAsync(0);
}

it("only bounds the wait for labels over a saved area or in its preview", async () => {
  const { map } = fakeMap();
  const intersects = vi.fn(() => false);
  Object.assign(map, { getBounds: () => ({ intersects }) });
  savedMap.trackSavedMap(map);
  const glyph = () => savedMap.glyphRequest(GLYPHS, "Glyphs");
  expect(glyph()).toBeUndefined();
  await saved({ one: '"a"' });
  expect(glyph()).toBeUndefined();
  expect(intersects).toHaveBeenCalledWith([26, 44.38, 26.19, 44.48]);
  const preview = savedMap.glyphRequest(GLYPHS, "Glyphs", true);
  expect(preview).toBeDefined();
  intersects.mockReturnValue(true);
  expect(glyph()).toEqual(preview);
  expect(savedMap.glyphRequest(ARCHIVE, "Tile")).toBeUndefined();
  await saved({});
  expect(glyph()).toBeUndefined();
});

it("lets MapLibre draw locally if a new street label's glyph range stalls", async () => {
  const request = savedMap.glyphRequest(GLYPHS, "Glyphs", true);
  if (!request) throw new Error("no glyph request");
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  try {
    vi.mocked(fetch).mockImplementationOnce(async (_, init) => {
      const { signal } = init ?? {};
      if (!signal) throw new Error("no deadline");
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    });
    const waiting = savedMap.readGlyph(request, new AbortController());
    expect(fetch).toHaveBeenCalledWith(GLYPHS, expect.anything());
    expect(timeout).toHaveBeenCalledWith(1000);
    deadline.abort();
    await expect(waiting).rejects.toBe(deadline.signal.reason);
  } finally {
    timeout.mockRestore();
  }
  // Same URL as the service worker's saved copy. A response still draws in Noto.
  server = async () => new Response("glyphs");
  const result = await savedMap.readGlyph(request, new AbortController());
  expect(result.data).toEqual(new TextEncoder().encode("glyphs").buffer);
});

it("gives slow live tiles time to replace the saved ones before racing again", async () => {
  await saved({ one: '"b"', two: '"a"' });
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  read.set(ARCHIVE, '"b"');
  fallback.used(ARCHIVE);
  tell({ archive: ARCHIVE, saved: '"b"' }); // the header alone doesn't describe the tiles
  await vi.advanceTimersByTimeAsync(10_000);
  expect(source.setUrl).toHaveBeenCalledOnce();
  const url = source.setUrl.mock.calls[0]?.[0].slice("pmtiles://".length);
  expect(fallback.available(url)).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000); // even if the map never becomes idle
  expect(fallback.available(url)).toBe(true);
});

it.each([
  ["this tab", true],
  ["another tab", false],
])("a map from before an update by %s goes along to the new version", async (_, here) => {
  await saved({ one: '"a"', two: '"a"' }, here);
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  await saved({ "update-1": '"b"', "update-2": '"b"' }, here, "history");
  expect(source.setUrl).not.toHaveBeenCalled();
  await saved({ "update-1": '"b"', "update-2": '"b"' }, here);
  expect(source.setUrl).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(`^pmtiles://${ARCHIVE}\\?v=\\d+$`),
  );
});

it.each([
  ["an area is renamed", { one: '"a"' }, { one: '"a"' }],
  [
    "a renamed or deleted area leaves only other versions",
    { one: '"a"', two: '"c"' },
    { two: '"c"' },
  ],
  [
    "a new area has another version, and an older one still fits",
    { one: '"a"' },
    { two: '"b"', one: '"a"' },
  ],
])("the map stays when %s", async (_, before, after) => {
  await saved(before as Record<string, string>);
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  await saved(after as Record<string, string>);
  expect(source.setUrl).not.toHaveBeenCalled();
});

it("only has the worker look again when an area of the open version was saved", async () => {
  read.set(ARCHIVE, '"b"');
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  await saved({ one: '"b"' });
  // a request of the map (`r`) for the header, and no wait that ends with a saved copy (`v`)
  expect(
    vi
      .mocked(fetch)
      .mock.calls.map(([url, init]) => [
        String(url).replace(/v=\d+/, "v="),
        new Headers(init?.headers).get("range"),
      ]),
  ).toEqual(
    [ARCHIVE, "https://owm.test/tiles/shields.pmtiles"].map((archive) => [
      `${archive}?v=&r=0-16383`,
      "bytes=0-16383",
    ]),
  );
  expect(source.setUrl).not.toHaveBeenCalled();
});

it("shows the updated area as saved, without another swap, when another tab opens it", async () => {
  const { map, source } = fakeMap();
  savedMap.trackSavedMap(map);
  tell({ archive: ARCHIVE, saved: '"a"' });
  await vi.advanceTimersByTimeAsync(0);
  // the first bytes of an automatic update (updates.ts) arrive: the server is back
  tell({ archive: ARCHIVE });
  await vi.advanceTimersByTimeAsync(0);
  expect(savedMap.showsSavedMap()).toBe(false);
  expect(source.setUrl).toHaveBeenCalledOnce();
  // the update has replaced the area, and now the map gets it from there
  tell({ archive: ARCHIVE, saved: '"b"' });
  await vi.advanceTimersByTimeAsync(0);
  expect(savedMap.showsSavedMap()).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(savedMap.showsSavedMap()).toBe(false);
  expect(source.setUrl).toHaveBeenCalledOnce();
});

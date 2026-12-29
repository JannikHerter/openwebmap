import type { Map as MapLibreMap } from "maplibre-gl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
  const list = Object.keys(areas).map((cacheId, i) => ({ id: `area ${i}`, cacheId }));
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

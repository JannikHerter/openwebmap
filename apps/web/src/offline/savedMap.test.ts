import type { Map as MapLibreMap } from "maplibre-gl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The version the map has read, by address. */
const read = new Map<string, string>();
vi.mock("../map/pmtiles.ts", () => ({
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
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", {
    onLine: true,
    languages: ["en"],
    serviceWorker: {
      addEventListener: (_: string, handler: (event: { data: unknown }) => void) => {
        tell = (data) => handler({ data });
      },
    },
  });
  savedMap = await import("./savedMap.ts");
});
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

it("shows the updated area as saved, without another swap, when the connection goes again", async () => {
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

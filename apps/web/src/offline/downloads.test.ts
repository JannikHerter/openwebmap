import { afterEach, expect, it, vi } from "vitest";
import { writeStored } from "../lib/storage.ts";
import {
  cancelDownload,
  currentDownload,
  startDownload,
  subscribeDownload,
  wifiOnlyKey,
} from "./downloads.ts";
import { type Bbox, readAreas } from "./offline.ts";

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

function setup(changedArchive = false) {
  const remove = vi.fn();
  const put = vi.fn();
  const storage = new Map([[`owm:${wifiOnlyKey}`, "false"]]);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: { origin: "https://map.test" } }),
  );
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal("caches", { open: async () => ({ put, add: async () => {} }), delete: remove });
  let answer!: (name: string) => void;
  // like OfflineMaps: a stopped lookup still answers, with the coordinates
  const lookup = vi.fn(
    (signal: AbortSignal) =>
      new Promise<string>((resolve) => {
        answer = resolve;
        signal.addEventListener("abort", () => resolve("50.950, 6.950"));
      }),
  );
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const tile = new Headers(init.headers).get("range") === "bytes=132-132";
    return new Response(archive().slice(tile ? 132 : 0), {
      status: 206,
      headers: {
        etag: changedArchive && tile ? '"new"' : '"old"',
        "content-range": `bytes ${tile ? 132 : 0}-132/133`,
      },
    });
  });
  const save = startDownload(lookup, bbox, plan);
  return { save, lookup, answer, put, remove };
}

function tilesDone() {
  return new Promise<void>((resolve) => {
    const unsubscribe = subscribeDownload(() => {
      if (currentDownload()?.done !== plan.tiles) return;
      unsubscribe();
      resolve();
    });
  });
}

afterEach(() => vi.unstubAllGlobals());

it("saves the tapped view while looking up its name once, publishing only when both are ready", async () => {
  const { save, lookup, answer, put } = setup();
  expect(currentDownload()).toEqual({ done: 0, total: 1 });
  void startDownload(lookup, [0, 0, 1, 1], plan);
  await tilesDone();
  expect(lookup).toHaveBeenCalledOnce();
  expect(put).toHaveBeenCalledTimes(4);
  expect(readAreas()).toEqual([]);
  answer("Köln");
  await save;
  expect(readAreas()).toEqual([expect.objectContaining({ name: "Köln", bbox, ...plan })]);
  expect(currentDownload()).toBeUndefined();
});

it("cancels the lookup after the last tile without committing the coordinate fallback", async () => {
  const { save, lookup, remove } = setup();
  await tilesDone();
  cancelDownload();
  await save;
  expect(lookup.mock.calls[0]?.[0].aborted).toBe(true);
  expect(remove).toHaveBeenCalledOnce();
  expect(readAreas()).toEqual([]);
  expect(currentDownload()).toBeUndefined();
});

it("stops for the Wi-Fi rule while only the name is missing", async () => {
  const { save, lookup, remove } = setup();
  await tilesDone();
  writeStored(wifiOnlyKey, true);
  await save;
  expect(lookup.mock.calls[0]?.[0].aborted).toBe(true);
  expect(remove).toHaveBeenCalledOnce();
  expect(readAreas()).toEqual([]);
  expect(currentDownload()?.failed).toBe("network");
});

it("discards the unlisted cache if storage fills before the name arrives", async () => {
  const { save, answer, remove } = setup();
  await tilesDone();
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  answer("Köln");
  await save;
  expect(remove).toHaveBeenCalledOnce();
  expect(readAreas()).toEqual([]);
  expect(currentDownload()?.failed).toBe("save");
});

it("stops a pending lookup and discards the area when the archive changes mid-save", async () => {
  const { save, lookup, remove } = setup(true);
  await save;
  expect(lookup.mock.calls[0]?.[0].aborted).toBe(true);
  expect(remove).toHaveBeenCalledOnce();
  expect(readAreas()).toEqual([]);
  expect(currentDownload()?.failed).toBe("save");
});

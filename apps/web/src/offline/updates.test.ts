import { afterEach, expect, it, vi } from "vitest";
import { writeStored } from "../lib/storage.ts";
import * as offline from "./offline.ts";
import { refresh, updatesKey } from "./updates.ts";

const first: offline.OfflineArea = {
  id: "one",
  name: "Walk",
  bbox: [6.958, 50.941, 6.959, 50.942],
  bytes: 42,
  savedAt: "yesterday",
  minZoom: 14,
  maxZoom: 14,
  tiles: 1,
};
const second = { ...first, id: "two", name: "Trip" };
const run = () => refresh(new AbortController().signal);

function setup() {
  const storage = new Map<string, string>();
  const connection = { type: "wifi", metered: false, saveData: false };
  const space = { quota: 1e9, usage: 0 };
  const remove = vi.fn();
  const mark = vi.fn();
  const head = vi.fn(async () => new Response(null, { headers: { etag: '"new"' } }));
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  vi.stubGlobal("navigator", {
    onLine: true,
    connection,
    storage: { estimate: async () => space },
  });
  vi.stubGlobal("caches", {
    match: vi.fn(),
    delete: remove,
    open: async () => ({ put: mark }),
  });
  vi.stubGlobal("fetch", head);
  const save = vi
    .spyOn(offline, "saveArea")
    .mockImplementation(async (_name, _box, _plan, _progress, _signal, update) => ({
      ...first,
      id: update?.id ?? "",
      bytes: 100,
    }));
  writeStored(offline.areasKey, [first, second]);
  writeStored(updatesKey, "fixed");
  return { connection, space, remove, mark, head, save };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("retries an interrupted update after an hour without downloading on every tab switch", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { save } = setup();
  const stop = new AbortController();
  save.mockImplementationOnce(async () => {
    stop.abort();
    throw stop.signal.reason;
  });
  await expect(refresh(stop.signal)).rejects.toMatchObject({ name: "AbortError" });
  await run();
  expect(save).toHaveBeenCalledTimes(1);
  expect(offline.readAreas()).toEqual([first, second]);
  vi.setSystemTime(Date.now() + 60 * 60 * 1000);
  await run();
  expect(save).toHaveBeenCalledTimes(3);
});

it("checks only with consent on a suitable connection, then skips archives that match", async () => {
  const { connection, head, save } = setup();
  writeStored(updatesKey, false);
  await run();
  writeStored(updatesKey, "fixed");
  for (const type of ["cellular", "unknown"]) {
    connection.type = type;
    await run();
  }
  connection.type = "wifi";
  connection.saveData = true;
  await run();
  expect(head).not.toHaveBeenCalled();
  connection.saveData = false;
  vi.mocked(caches.match).mockResolvedValue(new Response(null, { headers: { etag: '"new"' } }));
  await run();
  await run();
  expect(head).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
});

it("doesn't stage replacements without space for both generations", async () => {
  const { space, save } = setup();
  // Beyond the 200 MiB reserve, room for both maps' tiles and only one copy
  // of the app, fonts and icons. Each staged area needs its own copy.
  space.usage = space.quota - 209 * 1024 ** 2;
  await run();
  expect(save).not.toHaveBeenCalled();
});

it("keeps the previous set usable when a later download fails", async () => {
  const { save, remove, mark } = setup();
  save.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error("offline"));
  await expect(run()).rejects.toThrow("offline");
  expect(mark).not.toHaveBeenCalled();
  expect(offline.readAreas()).toEqual([first, second]);
  expect(remove).toHaveBeenCalledTimes(2);
  for (const [name] of remove.mock.calls) expect(name).toMatch(/^owm-area-update-/);
});

it("respects a deletion and a rename during a transfer", async () => {
  const { save, mark } = setup();
  save.mockImplementationOnce(async () => {
    writeStored(offline.areasKey, [{ ...second, name: "Home" }]);
    return first;
  });
  await run();
  expect(offline.readAreas()).toEqual([
    { ...second, name: "Home", bytes: 100, cacheId: expect.stringMatching(/^update-/) },
  ]);
  expect(mark).toHaveBeenCalledTimes(2);
});

it("opens the preview from an area's replacement, not from the cache it replaced", async () => {
  setup();
  await run();
  const [area] = offline.readAreas();
  if (!area) throw new Error("no area");
  await expect(offline.savedArchive(area, "basemap").getHeader()).rejects.toThrow("Missing");
  expect(caches.match).toHaveBeenLastCalledWith(expect.any(String), {
    cacheName: `owm-area-${area.cacheId}`,
  });
});

it("updates the other areas when one is deleted before its turn", async () => {
  const { save, remove, mark } = setup();
  save.mockImplementationOnce(async (_name, _box, _plan, _progress, _signal, update) => {
    writeStored(offline.areasKey, [first]);
    return { ...first, id: update?.id ?? "", bytes: 100 };
  });
  await run();
  expect(offline.readAreas()).toEqual([
    { ...first, bytes: 100, cacheId: expect.stringMatching(/^update-/) },
  ]);
  expect(save).toHaveBeenCalledTimes(1);
  expect(mark).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledWith("owm-area-one");
});

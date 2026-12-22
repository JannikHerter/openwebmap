// @vitest-environment happy-dom
import { expect, onTestFinished, test, vi } from "vitest";
import { act, button, click, later, openApp, screen, waitFor } from "../test/app.tsx";

const one = {
  id: "one",
  name: "Walk",
  bbox: [6.958, 50.941, 6.959, 50.942],
  minZoom: 14,
  maxZoom: 14,
  tiles: 1,
  bytes: 42,
  savedAt: "2026-01-01",
};
const two = { ...one, id: "two", name: "Trip" };

/** A browser on Wi-Fi that can update saved maps, with these caches. */
function stubBrowser(...areas: string[]) {
  const names = new Set(areas.map((id) => `owm-area-${id}`));
  vi.stubGlobal("caches", {
    match: async () => undefined,
    open: async (name: string) => {
      names.add(name);
      return { add: async () => {}, put: async () => {} };
    },
    delete: async (name: string) => names.delete(name),
  });
  let last: Promise<unknown> = Promise.resolve();
  const request = (_: string, ...args: unknown[]) => {
    const run = last.then(args.at(-1) as () => Promise<unknown>);
    last = run.catch(() => {});
    return run;
  };
  const stubs = {
    connection: Object.assign(new EventTarget(), { type: "wifi" }),
    serviceWorker: new EventTarget(),
    locks: { request },
    storage: { estimate: async () => ({ quota: 1e9, usage: 0 }) },
  };
  for (const [key, value] of Object.entries(stubs))
    Object.defineProperty(navigator, key, { configurable: true, value });
  onTestFinished(() => {
    for (const key of Object.keys(stubs)) Reflect.deleteProperty(navigator, key);
  });
  return { names, request };
}

test.each([
  ["updates are off", { "offline-updates": false, "offline-areas": [one] }, ["owm-area-one"]],
  ["no area is left", { "offline-updates": "fixed", "offline-areas": [] }, []],
])("what a killed tab had downloaded goes when %s", async (_, stored, left) => {
  const { names, request } = stubBrowser("one", "update-1", "manual");
  if (!stored["offline-areas"].length) names.delete("owm-area-one");
  // another tab may be the one that is downloading it
  const other = later<void>();
  void request("owm-map-updates", () => other.promise);
  await openApp("/", { stored: { ...stored, "offline-replacing": ["update-1", "one"] } });
  expect(names).toContain("owm-area-update-1");
  await other.resolve();
  // a save that another tab has not listed yet stays
  await waitFor(() => expect([...names]).toEqual([...left, "owm-area-manual"]));
});

test("an update goes on when an area is saved or deleted, and stops when switched off", async () => {
  const { names } = stubBrowser("one", "two");
  const downloads: Request[] = [];
  await openApp("/", {
    stored: { "offline-updates": "fixed", "offline-areas": [one, two] },
    routes: {
      "/tiles/*": (request) => {
        if (request.method === "HEAD") return new Response(null, { headers: { etag: '"new"' } });
        downloads.push(request);
        return later().promise;
      },
    },
  });
  await waitFor(() => expect(downloads).not.toEqual([]));
  const stopped = () => downloads.some((request) => request.signal.aborted);

  await click(button("Settings"));
  await click(button("Delete Trip"));
  expect(stopped()).toBe(false);
  // another tab saves one
  await act(async () => {
    const key = "owm:offline-areas";
    localStorage.setItem(key, JSON.stringify([{ ...two, id: "three" }, one]));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  button("Delete Trip");
  expect(stopped()).toBe(false);

  await click(screen.getByRole("checkbox", { name: "Keep saved maps up to date" }));
  expect(stopped()).toBe(true);
  await waitFor(() => expect([...names]).toEqual(["owm-area-one"]));
});

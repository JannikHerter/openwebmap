// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import { act, button, click, later, openApp, screen, waitFor } from "../test/app.tsx";

/** What the browser says about its connection; without `type` it can't tell Wi-Fi. */
function stubConnection() {
  const connection = Object.assign(new EventTarget(), { effectiveType: "4g" });
  Object.defineProperty(navigator, "connection", { configurable: true, value: connection });
  const serviceWorker = new EventTarget(); // savedMap.ts listens to it
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, "connection");
    Reflect.deleteProperty(navigator, "serviceWorker");
  });
  return (type: string, saveData = false) =>
    act(async () => {
      Object.assign(connection, { type, saveData }).dispatchEvent(new Event("change"));
    });
}

/** The browser's caches, as far as saving an area uses them: the names of those there. */
function stubCaches() {
  const names = new Set<string>();
  vi.stubGlobal("caches", {
    open: async (name: string) => {
      names.add(name);
      return {
        add: async () => {},
        put: async () => {},
        match: async () => undefined,
        keys: async () => [],
      };
    },
    delete: async (name: string) => names.delete(name),
  });
  return names;
}

const only = () =>
  screen.getByRole<HTMLInputElement>("checkbox", { name: /only on detected Wi-Fi/ });
const save = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Save this view/ });

test("offline saves require reported Wi-Fi unless the user allows other networks", async () => {
  const report = stubConnection();
  stubCaches();
  await openApp("/#map=16/50.9413/6.9583");
  await click(button("Settings"));
  // A browser reporting only an estimated speed cannot confirm Wi-Fi.
  expect(only().checked).toBe(true);
  screen.getByText(/browser can’t identify Wi-Fi/);
  expect(save().disabled).toBe(true);
  await click(only());
  expect(save().disabled).toBe(false);

  // the choice is kept
  await openApp("/#map=16/50.9413/6.9583", { keepStorage: true });
  const names = stubCaches();
  await click(button("Settings"));
  expect(only().checked).toBe(false);
  await report("cellular");
  expect(save().disabled).toBe(false);
  await click(only());
  expect(save().disabled).toBe(true);
  await report("wifi", true); // data saver
  expect(save().disabled).toBe(true);
  await report("wifi");
  expect(save().disabled).toBe(false);
  expect(names.size).toBe(0);
});

test("a save pauses when Wi-Fi drops, also after the settings were closed, and goes on with it", async () => {
  const report = stubConnection();
  const names = stubCaches();
  await report("wifi");
  // the archive's first request stays unanswered
  const { asked } = await openApp("/#map=16/50.9413/6.9583", {
    routes: { "/tiles/basemap.pmtiles": () => later().promise },
  });
  await click(button("Settings"));
  await click(save());
  await waitFor(() => expect(asked("/tiles/basemap.pmtiles")).not.toEqual([]));
  expect([...names]).toEqual([expect.stringMatching(/^owm-area-/)]);
  await click(button("Back"));
  expect(screen.queryByRole("checkbox", { name: /only on detected Wi-Fi/ })).toBeNull();
  await report("cellular");
  await click(button("Settings"));
  await screen.findByText(/Saving paused because of the network/);
  // what is missing, and that the map isn't usable yet
  screen.getByText(/^About .+ missing\. This map can’t be used offline yet\./);
  expect(button("Continue")).toHaveProperty("disabled", true);
  expect(names.size).toBe(1);

  const before = asked("/tiles/basemap.pmtiles").length;
  await report("wifi");
  await waitFor(() => expect(asked("/tiles/basemap.pmtiles").length).toBeGreaterThan(before));
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  await click(button("Cancel"));
  await waitFor(() => expect([...names]).toEqual([]));
  expect(save().disabled).toBe(false);
});

const unfinished = {
  id: "update-1",
  name: "Köln",
  bbox: [6.958, 50.941, 6.959, 50.942],
  minZoom: 14,
  maxZoom: 15,
  tiles: 100,
  done: 60,
};

test("a visit goes on with an area that the last one didn't finish", async () => {
  const report = stubConnection();
  const names = stubCaches();
  await report("wifi");
  const { asked } = await openApp("/", {
    stored: { "offline-unfinished": unfinished },
    routes: { "/tiles/basemap.pmtiles": () => later().promise },
  });
  await waitFor(() => expect(asked("/tiles/basemap.pmtiles")).not.toEqual([]));
  expect([...names]).toEqual(["owm-area-update-1"]);
  await click(button("Settings"));
  screen.getByText("60 / 100");
  screen.getByText(/^If you close the page, saving stops\. It goes on the next time/);
});

test("on mobile data an unfinished area waits for a tap", async () => {
  const report = stubConnection();
  const names = stubCaches();
  await report("cellular");
  const { asked } = await openApp("/", {
    stored: { "offline-unfinished": unfinished, "offline-wifi-only": false },
    routes: { "/tiles/basemap.pmtiles": () => later().promise },
  });
  await click(button("Settings"));
  screen.getByText("60 / 100");
  screen.getByText("Köln.");
  screen.getByText(/About 1\.7 MB missing/);
  expect(names.size).toBe(0);
  await click(button("Continue"));
  await waitFor(() => expect(asked("/tiles/basemap.pmtiles")).not.toEqual([]));
  await click(button("Cancel"));
  await waitFor(() => expect(names.size).toBe(0));
  save();
});

test("the save button and previously saved maps include their own app files in the size", async () => {
  stubConnection();
  stubCaches();
  // A small saved view from before the storage estimate, with only its tile bytes recorded.
  const area = {
    id: "station",
    name: "Köln",
    bbox: [6.958, 50.941, 6.959, 50.942],
    minZoom: 10,
    maxZoom: 15,
    tiles: 6,
    bytes: 607653,
    savedAt: "2026-01-01",
  };
  await openApp("/#map=17/50.94673/6.96026", { stored: { "offline-areas": [area] } });
  await click(button("Settings"));
  expect(save().textContent).toContain("~6.3 MB");
  screen.getByText(/~6\.6 MB/);
});

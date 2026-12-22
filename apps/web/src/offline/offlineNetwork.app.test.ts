// @vitest-environment happy-dom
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
      return { add: async () => {}, put: async () => {} };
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

test("a save stops when Wi-Fi drops, also after the settings were closed", async () => {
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
  await screen.findByText(/Saving stopped because/);
  expect(save().disabled).toBe(true);
  // no half-saved area
  expect([...names]).toEqual([]);
});

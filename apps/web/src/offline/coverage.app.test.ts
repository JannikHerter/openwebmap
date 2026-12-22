// @vitest-environment happy-dom
import { expect, onTestFinished, test, vi } from "vitest";
import { act, button, click, openApp, screen, waitFor } from "../test/app.tsx";
import { FakeMap } from "../test/fakeMap.ts";

const area = (id: string, name: string) => ({
  id,
  name,
  bbox: [6.94, 50.93, 6.97, 50.95],
  minZoom: 9,
  maxZoom: 15,
  bytes: 12345,
  tiles: 10,
  savedAt: "2026-01-01",
});

/** The list of saved areas as another tab, a download or an update leaves it. */
const save = (areas: object[]) =>
  act(async () => {
    localStorage.setItem("owm:offline-areas", JSON.stringify(areas));
    window.dispatchEvent(new StorageEvent("storage", { key: "owm:offline-areas" }));
  });

test("an open preview starts over only when an update replaced its own tiles", async () => {
  vi.stubGlobal("caches", { match: async () => undefined });
  const serviceWorker = new EventTarget(); // savedMap.ts listens to it
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "serviceWorker"));
  const town = area("town", "Old town");
  await openApp("/#map=12/52.52/13.405", { stored: { "offline-areas": [town] } });
  await click(button("Settings"));
  await click(button("Show coverage of Old town"));
  const dialog = screen.getByRole("dialog", { name: "Old town" });
  const inPreview = () =>
    FakeMap.made.filter((map) => !map.removed && map.getContainer().closest(".offline-coverage"));
  await waitFor(() => expect(inPreview()).toHaveLength(1));
  const [map] = inPreview();

  // another area was saved, and this one renamed: the reader's place on the map stays
  await save([{ ...town, name: "Centre" }, area("home", "Home")]);
  screen.getByRole("dialog", { name: "Centre" });
  expect(inPreview()).toEqual([map]);
  expect(dialog.isConnected).toBe(true);

  await save([{ ...town, cacheId: "update-1" }]);
  await waitFor(() => expect(inPreview()).toHaveLength(1));
  expect(inPreview()[0]).not.toBe(map);
  expect(map?.removed).toBe(true);
});

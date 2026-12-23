// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import { BASEMAP_SOURCE, SHIELD_TILES_SOURCE } from "../map/style.ts";
import { act, button, click, openApp, screen, waitFor, within } from "../test/app.tsx";
import { FakeMap, fakeMapLibre } from "../test/fakeMap.ts";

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

const inPreview = () =>
  FakeMap.made.filter((map) => !map.removed && map.getContainer().closest(".offline-coverage"));

/** The preview of a saved area whose tiles the browser has evicted. */
async function openPreview(town: object) {
  vi.stubGlobal("caches", { match: async () => undefined });
  const serviceWorker = new EventTarget(); // savedMap.ts listens to it
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "serviceWorker"));
  await openApp("/#map=12/52.52/13.405", { stored: { "offline-areas": [town] } });
  await click(button("Settings"));
  await click(button("Show coverage of Old town"));
  await waitFor(() => expect(inPreview()).toHaveLength(1));
  return screen.getByRole("dialog", { name: "Old town" });
}

test("a preview says so when the browser has evicted the area's tiles", async () => {
  const addProtocol = vi.spyOn(fakeMapLibre, "addProtocol");
  const dialog = await openPreview(area("town", "Old town"));
  const [, readTile] = addProtocol.mock.calls.find(([scheme]) => scheme === "owm-saved") ?? [];
  if (!readTile) throw new Error("the preview reads no saved tiles");
  // (an error is returned: `act` doesn't render what changed when it gets one)
  const read = (source: string) =>
    act(async () =>
      readTile({ url: `owm-saved://${source}/9/265/171` }, new AbortController()).catch(
        (error: unknown) => error,
      ),
    );

  // areas from before the road shields had their own archive have none
  expect(await read(SHIELD_TILES_SOURCE)).toEqual({ data: new ArrayBuffer(0) });
  expect(within(dialog).queryByRole("alert")).toBeNull();
  const outline = dialog.querySelector<HTMLElement>(".offline-outline");
  expect(Number.parseFloat(outline?.style.width ?? "")).toBeGreaterThan(0);
  expect(Number.parseFloat(outline?.style.height ?? "")).toBeGreaterThan(0);

  // the list outlives the tiles, and an online basemap would hide that
  expect(await read(BASEMAP_SOURCE)).toEqual(new Error("Missing saved map range"));
  expect(within(dialog).getByRole("alert").textContent).toBe("The map can't be loaded right now.");
});

test("an open preview starts over only when an update replaced its own tiles", async () => {
  const town = area("town", "Old town");
  const dialog = await openPreview(town);
  const [map] = inPreview();

  // another area was saved, and this one renamed: the reader's place on the map stays
  await save([{ ...town, name: "Centre" }, area("home", "Home")]);
  screen.getByRole("dialog", { name: "Centre" });
  expect(inPreview()).toHaveLength(1);
  expect(inPreview()[0]).toBe(map);
  expect(dialog.isConnected).toBe(true);

  await save([{ ...town, cacheId: "update-1" }]);
  await waitFor(() => expect(inPreview()).toHaveLength(1));
  expect(inPreview()[0]).not.toBe(map);
  expect(map?.removed).toBe(true);
});

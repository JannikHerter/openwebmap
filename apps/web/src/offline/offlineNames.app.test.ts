// @vitest-environment happy-dom
import { expect, onTestFinished, test, vi } from "vitest";
import { button, click, fill, openApp, screen, waitFor, within } from "../test/app.tsx";

test("offline map names stay with their saved area across edits and reloads", async () => {
  const area = {
    name: "Köln",
    bbox: [6.9, 50.9, 7, 51],
    minZoom: 9,
    maxZoom: 15,
    tiles: 20,
    bytes: 2000000,
    savedAt: "2026-01-01",
  };
  // Two views can have the same automatic name. Only the chosen id should change.
  const stored = {
    "offline-areas": [
      { ...area, id: "one" },
      { ...area, id: "two" },
    ],
  };
  // what a browser needs to have for offline maps
  const serviceWorker = new EventTarget(); // savedMap.ts listens to it
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "serviceWorker"));
  const caches = { delete: vi.fn(async () => true) };
  vi.stubGlobal("caches", caches);
  const { $$ } = await openApp("/", { stored });
  const row = (i: number) => within($$(".offline-areas li")[i] as HTMLElement);
  const dialog = () => within(screen.getByRole("dialog"));
  const field = () =>
    dialog().getByRole<HTMLInputElement>("textbox", { name: "Map name on this device" });
  await click(button("Settings"));
  await click(row(1).getByRole("button", { name: /^Rename / }));
  expect(field().value).toBe("Köln");
  await fill(field(), "  Family visits  ");
  await click(dialog().getByRole("button", { name: "Save" }));
  row(1).getByRole("button", { name: "Rename Family visits" });

  await openApp("/", { keepStorage: true });
  vi.stubGlobal("caches", caches);
  await click(button("Settings"));
  row(0).getByRole("button", { name: "Rename Köln" });
  row(1).getByRole("button", { name: "Delete Family visits" });
  await click(row(1).getByRole("button", { name: "Rename Family visits" }));
  await fill(field(), "");
  await click(dialog().getByRole("button", { name: "Save" }));
  row(1).getByRole("button", { name: "Rename Köln" });
  await click(row(1).getByRole("button", { name: "Delete Köln" }));
  await waitFor(() => expect($$(".offline-areas li")).toHaveLength(1));
  expect(caches.delete).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("two"));
});

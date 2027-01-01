import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures.ts";

test("map updates replace a saved view in place, independently of the current view", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const area = {
    id: "koeln",
    name: "My walk",
    originalName: "Cologne",
    bbox: [6.958, 50.941, 6.959, 50.942],
    minZoom: 14,
    maxZoom: 14,
    tiles: 1,
    bytes: 42,
    savedAt: "2025-01-01",
  };
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "connection", {
      value: Object.assign(new EventTarget(), { type: "wifi" }),
    });
  });
  await page.goto("/#map=12/52.52/13.405");
  await page.evaluate(async (area) => {
    const old = await caches.open("owm-area-koeln");
    await old.put(
      "/tiles/basemap.pmtiles?owm-range=bytes%3D0-16383",
      new Response("old", { headers: { etag: '"old"' } }),
    );
    localStorage.setItem("owm:offline-areas", JSON.stringify([area]));
  }, area);
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  const toggle = page.getByRole("checkbox", { name: "Keep saved maps up to date" });
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText("My walk", { exact: true })).toBeVisible();
  await toggle.check();
  await expect
    .poll(() => page.evaluate(() => caches.has("owm-area-koeln")), { timeout: 90_000 })
    .toBe(false);
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("owm:offline-areas") ?? "[]"),
  );
  expect(saved).toEqual([
    {
      ...area,
      cacheId: expect.stringMatching(/^update-/),
      bytes: expect.any(Number),
      savedAt: expect.any(String),
    },
  ]);
  expect(saved[0].bytes).toBeGreaterThan(42);
  // Both clients use the same Protomaps glyphs. The gateway must serve the complete
  // notice, and the saved map must keep it at the address the settings link to.
  const notice = await page
    .getByRole("link", { name: "Map font licence (Noto)" })
    .evaluate(
      async (link: HTMLAnchorElement, id: string) =>
        (await caches.match(link.href, { cacheName: `owm-area-${id}` }))?.text(),
      saved[0].cacheId,
    );
  expect(notice).toBe(
    readFileSync(
      new URL("../../android/app/src/main/assets/offline/fonts/OFL.txt", import.meta.url),
      "utf8",
    ),
  );
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await page.getByRole("button", { name: "Delete My walk" }).click();
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await caches.keys()).filter((name) => name.startsWith("owm-area-")),
      ),
    )
    .toEqual([]);
});

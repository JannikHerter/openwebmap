import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "./fixtures.ts";

/**
 * The embeddable map (/embed, src/embed/) and the app's "Embed" dialog, as a browser draws them.
 * The rest: src/embed/embedPage.app.test.ts, src/ui/embedDialog.app.test.ts.
 */

test("embed: a route across the region fits the default frame, and asks nobody else", {
  tag: "@desktop",
}, async ({ page, baseURL, context }) => {
  await page.setViewportSize({ width: 600, height: 450 });
  const origin = new URL(baseURL ?? "").origin;
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // requests that leave our own origin, or ask a service for what the link has
  const requests: string[] = [];
  page.on("request", (r) => {
    const url = r.url();
    if (/^(data|blob):/.test(url)) return;
    if (!url.startsWith(origin) || url.includes("/api/")) requests.push(url);
  });
  // Flensburg → Konstanz, the region's longest drive
  const shape = encodePolyline(
    [
      [9.4369, 54.7937],
      [9.9937, 53.5511],
      [8.6821, 50.1109],
      [9.1829, 47.6779],
    ],
    5,
  );
  await page.goto(`/embed?dir=9.4369,54.7937;9.1829,47.6779&mode=auto&shape=${shape}`);
  await expect(page.locator(".embed-map[data-ready][data-route=drawn]")).toBeAttached({
    timeout: 30_000,
  });
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect(page.locator(".maplibregl-ctrl-attrib")).toContainText("OpenStreetMap");
  for (const marker of [".marker.start", ".marker.pin.end"]) {
    const box = await page.locator(marker).boundingBox();
    expect(box, marker).not.toBeNull();
    expect(box?.y ?? -1, marker).toBeGreaterThanOrEqual(0);
    expect((box?.y ?? 0) + (box?.height ?? 0), marker).toBeLessThanOrEqual(450);
  }

  expect(await context.cookies()).toEqual([]);
  // (only what playwright.config.ts put there for the app)
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["owm:map-detail"]);
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});

test("place card: the Embed dialog fits a narrow split view and shows the real embed", {
  tag: "@desktop",
}, async ({ page, context }) => {
  await page.setViewportSize({ width: 240, height: 360 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Embed", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Embed a map" });
  // both size fields next to each other, without sideways scrolling
  await dialog.getByRole("button", { name: "Custom" }).click();
  await expect(dialog.getByRole("spinbutton", { name: "Width" })).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  const preview = dialog.frameLocator("iframe");
  await expect(preview.locator(".embed-title")).toHaveText("Kölner Dom", { timeout: 30_000 });

  await dialog.getByRole("button", { name: "Copy HTML" }).click();
  await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
  const code = dialog.getByRole("textbox", { name: "HTML for your website" });
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await code.inputValue());
});

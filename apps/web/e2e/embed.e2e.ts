import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "./fixtures.ts";

/**
 * The embeddable map (/embed, src/embed/) and the app's "Embed" dialog, as a browser draws them.
 * The rest: src/embed/embedPage.app.test.ts, src/ui/embedDialog.app.test.ts.
 */

test("embed: a route across the region fits clear of the controls, and asks nobody else", {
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
  // Konstanz → Flensburg. The northern pin points down from under the title if only
  // the coordinates of the route, not the markers themselves, fit the frame.
  const shape = encodePolyline(
    [
      [9.1829, 47.6779],
      [8.6821, 50.1109],
      [9.9937, 53.5511],
      [9.4369, 54.7937],
    ],
    5,
  );
  const query = new URLSearchParams({
    dir: "9.1829,47.6779;9.4369,54.7937",
    names: "Konstanz Hauptbahnhof|Flensburg Hauptbahnhof",
    mode: "auto",
    shape,
  });
  await page.goto(`/embed?${query}`);
  await expect(page.locator(".embed-map[data-ready][data-route=drawn]")).toBeAttached({
    timeout: 30_000,
  });
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  const credits = page.locator(".maplibregl-ctrl-attrib-inner");
  await expect(credits).toContainText("OpenStreetMap");
  await expect(credits).toBeVisible();
  await expect(page.locator(".embed-title")).toBeVisible();
  const markers = page.locator(".marker.start, .marker.pin.end");
  await expect(markers).toHaveCount(2);
  const obscured = () =>
    markers.evaluateAll((pins) => {
      const controls = document.querySelectorAll(".embed-card, .maplibregl-ctrl");
      return pins
        .filter((pin) => {
          const p = pin.getBoundingClientRect();
          if (p.left < 0 || p.right > innerWidth || p.top < 0 || p.bottom > innerHeight)
            return true;
          return Array.from(controls).some((control) => {
            const c = control.getBoundingClientRect();
            return p.left < c.right && p.right > c.left && p.top < c.bottom && p.bottom > c.top;
          });
        })
        .map((pin) => pin.className);
    });
  expect(await obscured()).toEqual([]);
  // The dialog also resizes its live preview. At the smallest custom size the credits wrap.
  await page.setViewportSize({ width: 150, height: 150 });
  await expect.poll(obscured).toEqual([]);
  await expect(credits).toBeVisible();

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

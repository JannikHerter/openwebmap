import { expect, test } from "./fixtures.ts";

// Chromium needs the browser scale as well as the emulated DPR for a fractional viewport.
// 959 physical pixels at 125% are 767.2 CSS pixels, although innerWidth rounds to 767.
test.use({
  launchOptions: { args: ["--force-device-scale-factor=1.25"] },
  deviceScaleFactor: 1.25,
  viewport: { width: 767, height: 1024 },
});

test("the selected pin stays clear of the place panel across the 768px breakpoint", {
  tag: "@desktop", // sets its own window
}, async ({ page }) => {
  await page.goto("/?place=6.958176,50.942253&name=Cafe#map=16/50.942253/6.958176");
  expect(await page.evaluate(() => matchMedia("(767px < width < 768px)").matches)).toBe(true);
  const panel = page.locator(".panel");
  const pin = page.locator(".marker.pin");
  await expect(pin).toBeInViewport({ ratio: 1, timeout: 20_000 });
  await expect
    .poll(async () => {
      const sheet = await panel.boundingBox();
      const marker = await pin.boundingBox();
      return !!sheet && !!marker && marker.y + marker.height < sheet.y;
    })
    .toBe(true);

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect
    .poll(async () => {
      const sidebar = await panel.boundingBox();
      const marker = await pin.boundingBox();
      return !!sidebar && !!marker && marker.x > sidebar.x + sidebar.width;
    })
    .toBe(true);
});

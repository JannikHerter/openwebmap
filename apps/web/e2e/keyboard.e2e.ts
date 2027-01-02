import { expect, test } from "./fixtures.ts";

/**
 * The map by keyboard, with what only a browser has: tiles drawn to number, MapLibre's own
 * keys and focus rings. What the keys do in detail: src/map/MapKeyboard.app.test.ts.
 */
test("the map by keyboard: numbers open what is drawn, keys zoom, open the menu and the help", {
  tag: "@desktop",
}, async ({ page }) => {
  // Pariser Platz, Berlin: named places around the centre
  await page.goto("/#map=17/52.5163/13.3777");
  const canvas = page.locator("canvas.maplibregl-canvas");
  const badges = page.locator(".map-badge");
  const heading = page.locator(".place-header h2");
  const announcement = page.getByTestId("map-announcement");
  await expect(canvas).toHaveAttribute("role", "application", { timeout: 20_000 });
  // none of it with a mouse: a click gives the canvas the focus, but no :focus-visible
  await canvas.click();
  await expect(heading).toBeVisible({ timeout: 10_000 });
  await expect(badges).toHaveCount(0);
  await expect(announcement).toHaveText("");
  await page.keyboard.press("Escape");
  await expect(heading).toHaveCount(0);

  // away from the map and back to it, like a keyboard user
  await page.keyboard.press("Shift+Tab");
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    if (await canvas.evaluate((c) => c === document.activeElement)) break;
  }
  await expect(canvas).toBeFocused();
  await expect(badges.first()).toBeVisible({ timeout: 30_000 });
  await expect(announcement).toContainText(/Zoom 17\. \d shown: 1: /);
  // A late tile can renumber the map between Playwright calls. Read what was announced
  // at keydown, before the map handles the key or the card changes the view.
  const atKey = await announcement.evaluateHandle((region) => {
    const snapshot = { text: "" };
    const capture = () => {
      snapshot.text = region.textContent ?? "";
    };
    document.addEventListener("keydown", capture, { capture: true, once: true });
    return snapshot;
  });
  await page.keyboard.press("1");
  const first = /1: ([^;,.]+)/.exec((await atKey.jsonValue()).text)?.[1];
  expect(first).toBeTruthy();
  await expect(heading).toBeFocused({ timeout: 10_000 });
  await expect(heading).toContainText(first as string);
  await page.keyboard.press("Escape");
  await expect(heading).toHaveCount(0);
  await expect(canvas).toBeFocused();

  await page.keyboard.press("Minus");
  await expect(announcement).toContainText("Zoom 16.", { timeout: 10_000 });

  // In landscape the menu can be taller than the space on either side of the point.
  await page.setViewportSize({ width: 896, height: 414 });
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("button", { name: "Directions from here" })).toBeFocused();
  const actions = page.locator(".context-menu button");
  await actions.first().click({ trial: true }); // above the search chips
  const count = await actions.count();
  for (let i = 1; i < count; i++) await page.keyboard.press("Tab");
  await expect(actions.last()).toBeFocused();
  await expect(actions.last()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(canvas).toBeFocused();

  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(canvas).toBeFocused();
});

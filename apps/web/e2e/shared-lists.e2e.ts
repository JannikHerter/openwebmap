import { expect, test } from "./fixtures.ts";

// A CSV file's name can become the list name, with no spaces to wrap at.
const name = "North_Coast_500_Campsites_and_Viewpoints_2027";
const SAVED = [
  {
    id: "w4532022",
    name: "Kölner Dom",
    lngLat: [6.95812, 50.94128],
    osm: { type: "way", id: 4532022 },
    category: "amenity=place_of_worship",
    list: name,
  },
];

/** Sharing, opening and copying a list: src/place/sharedList.app.test.ts. */
test("a long list name leaves the actions in reach and the QR code stays in view", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.addInitScript((s) => localStorage.setItem("owm:saved", JSON.stringify(s)), SAVED);
  await page.goto("/");
  const panel = page.locator(".panel-body");
  const fits = () => panel.evaluate((el) => el.scrollWidth <= el.clientWidth);
  await expect(page.locator(".list-title")).toHaveText(name);
  expect(await fits()).toBe(true);
  await page.getByRole("button", { name: "Saved places" }).click();
  const list = page.getByRole("button", { name: `${name} 1 place` });
  await expect(list).toBeVisible();
  expect(await fits()).toBe(true);
  await list.click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  expect(await fits()).toBe(true);
  await page.setViewportSize({ width: 568, height: 240 });
  await page.getByRole("button", { name: "Share list" }).click();
  const dialog = page.getByRole("dialog", { name: `Share “${name}”` });
  const code = dialog.getByRole("img", { name: "QR code" });
  await expect(code).toBeInViewport({ ratio: 1 });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await close.scrollIntoViewIfNeeded();
  await expect(code).toBeInViewport({ ratio: 1 });
  await close.click();
  await expect(dialog).toBeHidden();
});

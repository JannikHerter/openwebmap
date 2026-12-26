import { expect, test } from "./fixtures.ts";

/** Sharing, opening and copying a list: src/place/sharedList.app.test.ts. */
const SAVED = [
  {
    id: "w4532022",
    name: "Kölner Dom",
    lngLat: [6.95812, 50.94128],
    osm: { type: "way", id: 4532022 },
    category: "amenity=place_of_worship",
    list: "Köln",
  },
];

test("the list QR code stays in view while scrolling to the actions", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 240 });
  await page.addInitScript((s) => localStorage.setItem("owm:saved", JSON.stringify(s)), SAVED);
  await page.goto("/");
  await page.getByRole("button", { name: "Saved places" }).click();
  await page.getByRole("button", { name: "Köln 1 place" }).click();
  await page.getByRole("button", { name: "Share list" }).click();
  const dialog = page.getByRole("dialog", { name: "Share “Köln”" });
  const code = dialog.getByRole("img", { name: "QR code" });
  await expect(code).toBeInViewport({ ratio: 1 });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await close.scrollIntoViewIfNeeded();
  await expect(code).toBeInViewport({ ratio: 1 });
  await close.click();
  await expect(dialog).toBeHidden();
});

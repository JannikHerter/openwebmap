import { expect, type Page, test } from "./fixtures.ts";

/**
 * A list "Köln" of two places with a note, and home (also in that list: never shared). Ids as
 * the app gives them: from a link ("w…") and from search ("N…").
 */
const SAVED = [
  {
    id: "w4532022",
    name: "Kölner Dom",
    lngLat: [6.95812, 50.94128],
    osm: { type: "way", id: 4532022 },
    category: "amenity=place_of_worship",
    list: "Köln",
    note: "Climb the tower",
  },
  {
    id: "N252716455",
    name: "Früh am Dom",
    lngLat: [6.95707, 50.93969],
    osm: { type: "node", id: 252716455 },
    category: "amenity=restaurant",
    list: "Köln",
  },
  { id: "n1", name: "My flat", lngLat: [6.93, 50.92], list: "Köln", label: "home" },
];

const saved = (page: Page) =>
  page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("owm:saved") ?? "[]") as Array<{
        id: string;
        list?: string;
        note?: string;
      }>,
  );

/**
 * The "Share list" dialog of the list "Köln": from the home panel on a desktop, from a place
 * card on a phone (the phone's home screen doesn't show the lists).
 */
async function openShareDialog(page: Page, mobile: boolean) {
  if (mobile) {
    await page.goto("/?place=6.95812,50.94128&name=K%C3%B6lner%20Dom&osm=w4532022");
    await page.getByRole("button", { name: "Share list" }).click();
  } else {
    await page.goto("/");
    await page.getByRole("button", { name: "Share “Köln”" }).click();
  }
  const dialog = page.getByRole("dialog", { name: "Share “Köln”" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Home and work are left out.");
  return dialog;
}

const linkOf = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLElement>(".share-list-dialog")?.dataset.url ?? "");

test("the list QR code stays in view while scrolling to the actions", async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 240 });
  await page.addInitScript((s) => localStorage.setItem("owm:saved", JSON.stringify(s)), SAVED);
  const dialog = await openShareDialog(page, true);
  const code = dialog.getByRole("img", { name: "QR code" });
  await expect(code).toBeInViewport({ ratio: 1 });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await close.scrollIntoViewIfNeeded();
  await expect(code).toBeInViewport({ ratio: 1 });
  await close.click();
  await expect(dialog).toBeHidden();
});

test("a list is shared by link, shown on the map and saved as a copy", async ({
  page,
  browser,
  isMobile,
}) => {
  await page.addInitScript((s) => localStorage.setItem("owm:saved", JSON.stringify(s)), SAVED);
  const dialog = await openShareDialog(page, isMobile);
  // short: a QR code; notes only when asked
  await expect(dialog.getByRole("img", { name: "QR code" })).toBeVisible();
  await expect.poll(() => linkOf(page)).toContain("#list=");
  const withoutNotes = await linkOf(page);
  await dialog.getByRole("checkbox", { name: "Include my notes" }).check();
  // The dialog clears data-url while it compresses the list again. Keep the link we checked.
  let link = "";
  await expect
    .poll(async () => {
      link = await linkOf(page);
      return link !== withoutNotes && /#list=.+/.test(link);
    })
    .toBe(true);

  // (a new page gets the project's settings: a phone in the "mobile" project)
  const other = await browser.newPage();
  try {
    await other.goto(link.replace(/^https?:\/\/[^/]+/, ""));
    const list = other.getByRole("region", { name: "Shared list" });
    await expect(list).toContainText("Köln");
    await expect(list).toContainText("2 places");
    await expect(list).toContainText("Climb the tower");
    await expect(list).not.toContainText("My flat");
    // the value leaves the address bar at once
    expect(other.url()).not.toContain("list=");
    // the places as dots on the map; a tap opens the place
    const dot = other.locator(".marker.shared-place");
    await expect(dot).toHaveCount(2);
    await other.locator('.marker.shared-place[aria-label="Früh am Dom"]').click();
    await expect(other.getByRole("article", { name: "Früh am Dom" })).toBeVisible();
    await other.keyboard.press("Escape");
    // still there after a reload of the tab
    await other.reload();
    await expect(list).toContainText("Köln");

    await list.getByRole("button", { name: "Save a copy" }).click();
    await expect(list.getByRole("status")).toContainText("Saved to your list “Köln” (2 new).");
    await expect(list.getByRole("button", { name: "Save a copy" })).toBeDisabled();
    const copy = await saved(other);
    expect(copy.map((p) => [p.id, p.list, p.note])).toEqual([
      ["W4532022", "Köln", "Climb the tower"],
      ["N252716455", "Köln", undefined],
    ]);

    await list.getByRole("button", { name: "Close shared list" }).click();
    await expect(list).toBeHidden();
    await expect(dot).toHaveCount(0);
    await other.reload();
    await expect(other.getByRole("region", { name: "Shared list" })).toBeHidden();
  } finally {
    await other.close();
  }

  // the sharer's own link: all of it saved already
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.goto(link.replace(/^https?:\/\/[^/]+/, ""));
  const own = page.getByRole("region", { name: "Shared list" });
  await expect(own).toContainText("2 places");
  await expect(own.getByRole("button", { name: "Save a copy" })).toBeDisabled();
  // (saved from a link: "w…", in the list "W…") its card says so too
  await own.getByRole("button", { name: /Kölner Dom/ }).click();
  await expect(
    page.getByRole("article", { name: "Kölner Dom" }).getByRole("button", { name: "Saved" }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("a shared list cut short by a messenger says so", async ({ page, isMobile }) => {
  await page.addInitScript((s) => localStorage.setItem("owm:saved", JSON.stringify(s)), SAVED);
  await openShareDialog(page, isMobile);
  await expect.poll(() => linkOf(page)).toContain("#list=");
  const link = await linkOf(page);
  await page.goto(link.replace(/^https?:\/\/[^/]+/, "").slice(0, -10));
  const list = page.getByRole("region", { name: "Shared list" });
  await expect(list).toContainText("the link is incomplete or damaged");
  await expect(page.locator(".marker.shared-place")).toHaveCount(0);
});

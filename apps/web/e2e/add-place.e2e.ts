import { expect, mapIdle, type Page, test } from "./fixtures.ts";

/**
 * "Add a missing place" (ui/AddPlacePanel.tsx): from a search that doesn't find it and from a
 * spot on the map, a form whose pin the map moves, sent as an OSM note through our places
 * service. The notes request is always intercepted: no test creates a real note.
 */

type Note = { lat: number; lon: number; text: string };

/** The notes sent; with `hold`, each answer waits until it resolves. */
async function interceptNotes(page: Page, hold?: Promise<void>): Promise<Note[]> {
  const sent: Note[] = [];
  await page.route("**/api/places/v1/notes", async (route) => {
    sent.push(JSON.parse(route.request().postData() ?? "{}"));
    await hold;
    await route.fulfill({ json: { id: 7, url: "https://www.openstreetmap.org/note/7" } });
  });
  return sent;
}

/** The coordinates the form shows for its pin. */
async function pinShown(page: Page): Promise<[number, number]> {
  const text = (await page.locator(".add-place-pin bdi").textContent()) ?? "";
  const [lat, lon] = text.split(",").map((n) => Number(n.trim()));
  return [lat ?? Number.NaN, lon ?? Number.NaN];
}

test("a place search can't find becomes a note with suggested tags", async ({ page }) => {
  const sent = await interceptNotes(page);
  // nothing found, whatever the index holds
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({ json: { type: "FeatureCollection", features: [] } }),
  );
  await page.goto("/?place=6.958300,50.941300");
  await page.getByRole("button", { name: "Back" }).first().click();
  const search = page.getByPlaceholder("Search places and addresses");
  await search.fill("Physio Müller");
  await expect(page.getByRole("status").filter({ hasText: "No results" })).toBeVisible();
  // the last option of the list, by keyboard too
  await expect(
    page.getByRole("option", { name: "Can't find it? Add a missing place" }),
  ).toBeVisible();
  await search.press("ArrowDown");
  await search.press("Enter");

  const form = page.locator(".add-place");
  await expect(form.getByRole("heading", { name: "Add a missing place" })).toBeVisible();
  await expect(form.getByLabel("Name")).toHaveValue("Physio Müller");
  const send = form.getByRole("button", { name: "Send to OpenStreetMap" });
  await expect(send).toBeDisabled();
  await form.getByLabel("Kind of place").selectOption({ label: "Physiotherapist" });
  await form.getByLabel(/Website/).fill("not a site");
  await expect(form.getByText("Please check the website")).toBeVisible();
  await expect(send).toBeDisabled();
  await form.getByLabel(/Website/).fill("physio-mueller.de");
  await form.getByLabel(/Phone/).fill("0221 123456");
  await form.getByLabel(/Opening hours/).fill("Mo–Fr 8–18");

  // its pin is only where the map looked: nothing is sent until the user put it on the place
  await expect(form.locator(".add-place-pin")).toContainText("Where is it?");
  await expect(send).toBeDisabled();
  const map = page.locator(".maplibregl-canvas");
  const box = await map.boundingBox();
  if (!box) throw new Error("no map");
  await map.click({ position: { x: box.width * 0.75, y: Math.min(box.height * 0.3, 220) } });
  await expect(form.locator(".add-place-pin bdi")).toBeVisible();
  await expect(send).toBeEnabled();
  const [lat, lon] = await pinShown(page);
  // the note is public: Enter in a field doesn't send it, only the button does
  await form.getByLabel(/Phone/).press("Enter");
  await expect(send).toBeEnabled();
  expect(sent).toHaveLength(0);

  await send.click();
  await expect(form.getByRole("status")).toHaveText(/Thank you/);
  await expect(form).toContainText("next monthly map update");
  expect(sent).toHaveLength(1);
  expect(sent[0]?.lat).toBeCloseTo(lat, 4);
  expect(sent[0]?.lon).toBeCloseTo(lon, 4);
  expect(sent[0]?.text).toBe(
    [
      "Missing place: Physio Müller",
      "Kind of place: Physiotherapist",
      "Opening hours: Mo–Fr 8–18",
      "",
      "Suggested tags:",
      "name=Physio Müller",
      "healthcare=physiotherapist",
      "website=https://physio-mueller.de/",
      "phone=0221 123456",
    ].join("\n"),
  );

  // the pin stays where the note is: a tap on the map no longer moves it
  await map.click({ position: { x: box.width * 0.6, y: Math.min(box.height * 0.4, 260) } });
  // kept on this device, with the note's link, where the note is
  await form.getByRole("button", { name: "Save to my places" }).click();
  await expect(form.getByRole("button", { name: "Saved" })).toBeDisabled();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("owm:saved") ?? "[]"));
  expect(saved[0]).toMatchObject({
    name: "Physio Müller",
    category: "healthcare=physiotherapist",
    note: "Reported to OpenStreetMap: https://www.openstreetmap.org/note/7",
  });
  expect(saved[0]?.lngLat[0]).toBeCloseTo(lon, 5);
  expect(saved[0]?.lngLat[1]).toBeCloseTo(lat, 5);
  await form.getByRole("button", { name: "Close" }).click();
  await expect(form).toBeHidden();
});

test("a dropped pin's card adds a place there; back returns to the card", async ({ page }) => {
  let answer = () => {};
  const sent = await interceptNotes(
    page,
    new Promise<void>((resolve) => {
      answer = resolve;
    }),
  );
  await page.goto("/?place=6.958300,50.941300");
  await page.getByRole("button", { name: "Add a place here" }).click();
  const form = page.locator(".add-place");
  expect(await pinShown(page)).toEqual([50.9413, 6.9583]);
  await form.getByLabel("Name").fill("Repair-Café Dom");
  // "something else" needs a word on what it is
  await form.getByLabel("Kind of place").selectOption({ label: "Something else" });
  const send = form.getByRole("button", { name: "Send to OpenStreetMap" });
  await expect(send).toBeDisabled();
  await form.getByLabel("What is it?").fill("A repair café, every 1st Saturday");
  await send.click();
  // on its way: the pin stays, the form can't be cancelled (the note would go out unseen)
  await expect(form.getByRole("button", { name: "Sending…" })).toBeDisabled();
  await expect(form.getByRole("button", { name: "Cancel" })).toBeDisabled();
  const map = page.locator(".maplibregl-canvas");
  const box = await map.boundingBox();
  if (!box) throw new Error("no map");
  await map.click({ position: { x: box.width * 0.75, y: Math.min(box.height * 0.3, 220) } });
  expect(await pinShown(page)).toEqual([50.9413, 6.9583]);
  answer();
  await expect(form.getByRole("status")).toHaveText(/Thank you/);
  expect(sent[0]).toMatchObject({ lat: 50.9413, lon: 6.9583 });
  expect(sent[0]?.text).toBe(
    "Missing place: Repair-Café Dom\nA repair café, every 1st Saturday\n\nSuggested tags:\nname=Repair-Café Dom",
  );

  // cancelled: the pin's card again
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".place-card h2")).toHaveText("Dropped pin");
  await page.getByRole("button", { name: "Add a place here" }).click();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".place-card h2")).toHaveText("Dropped pin");

  // a house's card (a tap on a building with an address) offers it too: shops are in houses
  await page.goto("/?place=6.958300,50.941300&name=Domkloster%204&cat=place=house");
  await expect(page.locator(".place-card h2")).toHaveText("Domkloster 4");
  await expect(page.getByRole("button", { name: "Add a place here" })).toBeVisible();
});

test("the map's menu opens the form there; cancel returns to the directions", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "a right click: phones have a long press for the same menu");
  // (a trip with two routes, smoke.e2e.ts)
  await page.goto(
    "/?dir=9.402225,48.234986;9.211414,48.491951&names=Geisingen|Reutlingen&mode=auto",
  );
  await expect(page.locator(".route-option").nth(1)).toBeVisible({ timeout: 20_000 });
  // the second of the routes chosen
  const second = page.locator(".route-option").nth(1);
  await second.click();
  await expect(second).toHaveClass(/selected/);
  const map = page.locator(".maplibregl-canvas");
  const box = await map.boundingBox();
  if (!box) throw new Error("no map");
  // (the menu stays at its spot on the map: a camera still moving would carry it away)
  await mapIdle(page);
  await map.click({ button: "right", position: { x: box.width * 0.7, y: box.height * 0.5 } });
  await page.getByRole("button", { name: "Add a missing place here" }).click();
  const form = page.locator(".add-place");
  await expect(form.locator("h2")).toHaveText("Add a missing place");
  await expect(form.getByLabel("Name")).toHaveValue("");
  // the spot of the menu is where the user meant: the pin is placed already
  await expect(form.locator(".add-place-pin bdi")).toBeVisible();
  await form.getByLabel("Name").fill("Bäckerei");
  // the menu again: a new, empty form (after the flight to the pin)
  await mapIdle(page);
  await map.click({ button: "right", position: { x: box.width * 0.6, y: box.height * 0.5 } });
  await page.getByRole("button", { name: "Add a missing place here" }).click();
  await expect(form.getByLabel("Name")).toHaveValue("");
  // the trip is still there
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  await expect(page.locator(".route-summary")).toBeVisible();
  await expect(second).toHaveClass(/selected/);
});

import { expect, type Page, test } from "./fixtures.ts";

/** Pariser Platz, Berlin: named places around the centre at zoom 17. */
const BERLIN = "/#map=17/52.5163/13.3777";
/** The middle of the Müggelsee: little to number, so the mocked report always gets one. */
const LAKE = "/#map=16/52.4395/13.6460";

/**
 * Tab (like a keyboard user, so the canvas gets :focus-visible) until the map has focus. Only
 * what users see: the production build has no window.__owmMap.
 */
async function tabToMap(page: Page, { badges = true } = {}) {
  const canvas = page.locator("canvas.maplibregl-canvas");
  await expect(canvas).toHaveAttribute("role", "application", { timeout: 20_000 });
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    if (await canvas.evaluate((c) => c === document.activeElement)) break;
  }
  await expect(canvas).toBeFocused();
  // the numbered badges show once the map has loaded and the view is described
  if (badges) await expect(page.locator(".map-badge").first()).toBeVisible({ timeout: 30_000 });
  return canvas;
}

test("typing straight after choosing a start goes into the destination", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "owm:recent",
      JSON.stringify([{ id: "dom", name: "Kölner Dom", lngLat: [6.958, 50.941] }]),
    );
  });
  await page.clock.install({ time: new Date("2026-03-10T12:00:00Z") });
  await page.goto("/?dir=;&mode=auto");
  const start = page.getByRole("combobox", { name: "Start", exact: true });
  const destination = page.getByRole("combobox", { name: "Destination" });
  await expect(start).toBeFocused();
  await page.clock.pauseAt(new Date("2026-03-10T12:02:00Z"));
  // A blur of Destination is still pending when choosing the recent place in Start.
  await destination.focus();
  await start.focus();
  await page.keyboard.press("ArrowDown"); // Your location
  await page.keyboard.press("ArrowDown"); // Kölner Dom
  await page.keyboard.press("Enter");
  await page.keyboard.type("B");
  await expect(start).toHaveValue("Kölner Dom");
  await expect(destination).toHaveValue("B");
  await page.clock.fastForward(250);
  await expect(destination).toBeFocused();
  await expect(destination).toHaveValue("B");
});

test("pasting, returning to cached suggestions and Enter skip the typing delay", async ({
  page,
}) => {
  const queried: string[] = [];
  await page.route("**/api/search/api?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const query = params.get("q") ?? "";
    const local = params.has("lon") && params.get("lang") === "en";
    if (local) queried.push(query);
    const feature = {
      geometry: { type: "Point", coordinates: [13.3777, 52.5163] },
      properties: { name: query === "Be" ? "Berg" : "Berlin" },
    };
    return route.fulfill({ json: { features: local ? [feature] : [] } });
  });
  await page.route("**/api/search/brand?*", (route) => route.fulfill({ json: { features: [] } }));
  await page.clock.install({ time: new Date("2026-03-10T12:00:00Z") });
  await page.goto(BERLIN);
  const box = page.getByRole("combobox", { name: "Search places and addresses" });
  await box.focus();
  // Hold the typing timer still while the browser gets the answers.
  await page.clock.pauseAt(new Date("2026-03-10T12:02:00Z"));
  const result = page.getByRole("listbox").locator(".result-name");
  await page.keyboard.type("Be");
  await expect(result).toHaveText("Berg");
  // Confirming a character with an input method must leave the field open.
  await box.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(box).toBeFocused();
  await page.keyboard.insertText("rl");
  await expect(result).toHaveText("Berlin");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(result).toHaveText("Berg");
  expect(queried).toEqual(["Be", "Berl"]);
  // "Berg" still matches "Ber". Enter must ask for "Ber" and use its own first result.
  await page.keyboard.type("r");
  await box.dispatchEvent("keydown", { key: "ArrowDown", isComposing: true });
  await page.keyboard.press("Enter");
  await expect.poll(() => queried).toEqual(["Be", "Berl", "Ber"]);
  await page.clock.resume();
  await expect(page.getByRole("article", { name: "Berlin" })).toBeVisible();
});

test("Escape dismisses suggestions without clearing a confirmed destination", async ({
  page,
  isMobile,
}) => {
  // A recent place gives the unchanged field a matching suggestion.
  await page.addInitScript(() => {
    localStorage.setItem(
      "owm:recent",
      JSON.stringify([{ id: "hbf", name: "Berlin Hauptbahnhof", lngLat: [13.369661, 52.524945] }]),
    );
  });
  await page.goto(
    "/?dir=13.376640,52.509403;13.369661,52.524945&names=Potsdamer+Platz|Berlin+Hauptbahnhof&mode=auto",
  );
  const summary = page.locator(".route-summary");
  await expect(summary).toBeVisible({ timeout: 20_000 });
  const route = new URL(page.url()).search;
  const destination = page.getByRole("combobox", { name: "Destination" });
  if (isMobile) await destination.tap();
  else await destination.click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toBeHidden();
  await expect(destination).toHaveValue("Berlin Hauptbahnhof");
  await expect(summary).toBeVisible();
  expect(new URL(page.url()).search).toBe(route);

  await destination.clear();
  await expect(summary).toBeHidden();
  await expect(destination).toHaveValue("");
});

test("the map tells screen readers how to use it and hands them the keys", async ({ page }) => {
  await page.goto(BERLIN);
  const canvas = page.locator("canvas.maplibregl-canvas");
  await expect(canvas).toHaveAttribute("role", "application", { timeout: 20_000 });
  await expect(canvas).toHaveAccessibleName("Map");
  await expect(canvas).toHaveAccessibleDescription(/arrow keys.*Number keys 1 to 9/);
});

test("number keys open the places numbered on the map, Escape goes back to the map", async ({
  page,
}) => {
  await page.goto(BERLIN);
  const canvas = await tabToMap(page);
  const announcement = page.getByTestId("map-announcement");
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
  const heading = page.locator(".place-header h2");
  await expect(heading).toBeFocused({ timeout: 10_000 });
  await expect(heading).toContainText(first as string);

  await page.keyboard.press("Escape");
  await expect(page.locator(".place-header")).toHaveCount(0);
  await expect(canvas).toBeFocused();
});

test("moving the map by keyboard says what is in view afterwards", async ({ page }) => {
  await page.goto(BERLIN);
  await tabToMap(page);
  const announcement = page.getByTestId("map-announcement");
  await expect(announcement).toContainText("shown");
  await page.keyboard.press("Minus");
  await expect(announcement).toContainText("Zoom 16.", { timeout: 10_000 });
  await page.keyboard.press("Equal");
  await expect(announcement).toContainText("Zoom 17.", { timeout: 10_000 });
});

test("Enter shows what's at the centre, the menu key opens the map menu there", async ({
  page,
}) => {
  await page.goto(BERLIN);
  const canvas = await tabToMap(page);
  await page.keyboard.press("Shift+F10");
  const menu = page.locator(".context-menu");
  await expect(menu.getByRole("button", { name: "Directions from here" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(canvas).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(page.locator(".app")).toHaveClass(/view-place/, { timeout: 10_000 });
  await expect(page.locator(".place-header h2")).toBeFocused({ timeout: 10_000 });
});

test("What's here from the keyboard menu opens a card that takes focus", async ({ page }) => {
  // a slow address lookup: the card is there at once all the same
  await page.route("**/api/search/reverse?*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 6000));
    await route.continue().catch(() => {});
  });
  await page.goto(BERLIN);
  const canvas = await tabToMap(page);
  await page.keyboard.press("Shift+F10");
  await page.locator(".context-menu").getByRole("button", { name: "What's here?" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".place-header h2")).toBeFocused({ timeout: 10_000 });
  // and closes back to the map
  await page.keyboard.press("Escape");
  await expect(page.locator(".place-header")).toHaveCount(0);
  await expect(canvas).toBeFocused();
});

test("measuring from the keyboard menu keeps the map focused, ? and Escape leave it on", async ({
  page,
}) => {
  await page.goto(BERLIN);
  const canvas = await tabToMap(page);
  await page.keyboard.press("Shift+F10");
  const measureButton = page.locator(".context-menu").getByRole("button", {
    name: "Measure distance",
  });
  await measureButton.focus();
  await page.keyboard.press("Enter");
  const bar = page.getByRole("status", { name: "Measure distance" });
  await expect(bar).toBeVisible();
  await expect(canvas).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const aim = page.locator(".measure-aim");
  await expect(aim).toBeVisible();
  await expect(page.locator(".map-badge").first()).toBeVisible();
  const total = bar.locator(".measure-total");
  const preview = (await total.textContent()) ?? "";
  await expect(page.getByTestId("measure-announcement")).toHaveText(preview);
  await page.keyboard.press("Enter");
  await expect(aim).toBeHidden();
  await expect(total).toHaveText(preview);
  await page.keyboard.press("Backspace");
  await expect(total).toHaveText("0 m");
  // the shortcut list closes with Escape; the measuring goes on
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(bar).toBeVisible();
});

/** A mocked traffic report in the middle of the lake. */
const jam = {
  type: "Feature",
  id: "kbd-jam",
  geometry: { type: "Point", coordinates: [13.646, 52.4395] },
  properties: {
    id: "kbd-jam",
    source: "autobahn",
    kind: "jam",
    title: "Keyboard test jam",
    description: [],
    active: true,
    blocking: false,
    updatedAt: new Date().toISOString(),
  },
};

async function mockJam(page: Page, delayMs = 0) {
  // no live flow either: the test is about the keys, not about the traffic service (whose
  // per-client limit all tests share)
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/shapes",
    (route) => route.fulfill({ json: { epoch: "e2e", precision: 5, sources: [], features: [] } }),
  );
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/speeds",
    (route) => route.fulfill({ json: { epoch: "e2e", speeds: [], measuredAt: {} } }),
  );
  await page.route("**/api/traffic/v1/events?*", (route) =>
    route.fulfill({ json: { type: "FeatureCollection", features: [jam] } }),
  );
  await page.route("**/api/traffic/v1/events/kbd-jam", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({ json: jam });
  });
}

/**
 * The number the announcement gives the mocked report, once the badge on the map says the same
 * (while tiles load the list grows and is announced again).
 */
async function jamNumber(page: Page) {
  const announcement = page.getByTestId("map-announcement");
  const badge = page.locator(".map-badge.event");
  let n = "";
  await expect
    .poll(
      async () => {
        const said = (await announcement.textContent()) ?? "";
        n = /(\d): Keyboard test jam, traffic report/.exec(said)?.[1] ?? "";
        return n !== "" && (await badge.count()) === 1 && (await badge.textContent()) === n;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return n;
}

test("a traffic report gets a number and opens its popup by keyboard", async ({ page }) => {
  await mockJam(page);
  await page.goto(LAKE);
  const canvas = await tabToMap(page);
  // the badge on the map says the same number as the announcement, in the report colour
  const n = await jamNumber(page);
  await page.keyboard.press(n);
  const popup = page.locator(".maplibregl-popup");
  await expect(popup).toContainText("Keyboard test jam");
  // its ×, named and focused since the popup opened (the loaded report replaced only the text)
  await expect(popup.getByRole("button", { name: "Close", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect(canvas).toBeFocused();
});

test("a report that loads late leaves focus where the user went meanwhile", async ({ page }) => {
  await mockJam(page, 1500);
  await page.goto(LAKE);
  await tabToMap(page);
  await page.keyboard.press(await jamNumber(page));
  const popup = page.locator(".maplibregl-popup");
  await expect(popup).toContainText("Loading");
  const search = page.getByRole("combobox", { name: "Search places and addresses" });
  await search.focus();
  await page.keyboard.type("Ber");
  await expect(popup).toContainText("Keyboard test jam", { timeout: 10_000 });
  await page.waitForTimeout(300); // past the field's 150 ms blur reset
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("Ber");
});

test("I says it again, a number with nothing behind it says so", async ({ page }) => {
  await page.goto(LAKE);
  await tabToMap(page, { badges: false });
  const announcement = page.getByTestId("map-announcement");
  await expect(announcement).toContainText("Zoom 16.", { timeout: 30_000 });
  const n = await page.locator(".map-badge").count();
  expect(n).toBeLessThan(9);
  await page.keyboard.press(String(n + 1));
  await expect(announcement).toHaveText(`Nothing with number ${n + 1} in view.`);
  await page.keyboard.press("i");
  await expect(announcement).toContainText("Zoom 16.");
});

test("a mouse click on a place opens its card without badges or announcements", async ({
  page,
}) => {
  await page.goto(BERLIN);
  const dev = await page.evaluate(
    () => !!document.querySelector('script[src="/@vite/client"],meta[name="owm-e2e"]'),
  );
  test.skip(!dev, "needs window.__owmMap of the dev build");
  const point = await page.waitForFunction(
    () => {
      const map = (
        window as unknown as {
          __owmMap?: {
            loaded(): boolean;
            queryRenderedFeatures(o: { layers: string[] }): {
              geometry: { type: string; coordinates: [number, number] };
            }[];
            project(c: [number, number]): { x: number; y: number };
            getCanvas(): HTMLCanvasElement;
          };
        }
      ).__owmMap;
      if (!map?.loaded()) return undefined;
      const rect = map.getCanvas().getBoundingClientRect();
      for (const f of map.queryRenderedFeatures({ layers: ["pois"] })) {
        if (f.geometry.type !== "Point") continue;
        const p = map.project(f.geometry.coordinates);
        const x = rect.left + p.x;
        const y = rect.top + p.y;
        if (document.elementFromPoint(x, y) === map.getCanvas()) return { x, y };
      }
      return undefined;
    },
    null,
    { timeout: 30_000 },
  );
  const { x, y } = (await point.jsonValue()) as { x: number; y: number };
  await page.mouse.click(x, y);
  await expect(page.locator(".place-header h2")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".map-badge")).toHaveCount(0);
  await expect(page.getByTestId("map-announcement")).toHaveText("");
});

test("? lists the shortcuts and / goes to the search, from the map only", async ({ page }) => {
  await page.goto(BERLIN);
  const search = page.getByRole("combobox", { name: "Search places and addresses" });
  await expect(search).toBeVisible({ timeout: 20_000 });
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  // not on the page at large (WCAG 2.1.4): the skip link has focus here
  await page.keyboard.press("Tab");
  await page.keyboard.press("?");
  await expect(dialog).toBeHidden();

  const canvas = await tabToMap(page);
  await page.keyboard.press("?");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("row", { name: /1 – 9.*numbered place/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(canvas).toBeFocused();

  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await page.keyboard.type("a?/");
  await expect(search).toHaveValue("a?/");
  await expect(dialog).toBeHidden();
});

test("returning to a pending search and pressing Enter uses the same answer", async ({ page }) => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route("**/api/search/api?*", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has("lon") || params.get("lang") !== "en")
      return route.fulfill({ json: { features: [] } });
    const first = params.get("q") === "Ber";
    if (first) {
      requests++;
      await waiting;
    }
    const feature = {
      geometry: { type: "Point", coordinates: [13.3777, 52.5163] },
      properties: { name: first ? "Berlin" : "Berg" },
    };
    return route.fulfill({ json: { features: [feature] } });
  });
  await page.route("**/api/search/brand?*", (route) => route.fulfill({ json: { features: [] } }));
  await page.goto(BERLIN);
  await expect(page.getByRole("application", { name: "Map" })).toBeVisible();
  const box = page.getByRole("combobox", { name: "Search places and addresses" });
  await box.fill("Ber");
  await expect.poll(() => requests).toBe(1);
  await page.keyboard.press("Backspace");
  await expect(page.getByRole("listbox").locator(".result-name")).toHaveText("Berg");
  await page.keyboard.type("r");
  await page.keyboard.press("Enter");
  release();
  await expect(page.getByRole("article", { name: "Berlin" })).toBeVisible();
  expect(requests).toBe(1);
});

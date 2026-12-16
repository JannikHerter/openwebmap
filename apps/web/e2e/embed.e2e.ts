import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, type Page, test } from "./fixtures.ts";

/** The embeddable map (/embed, src/embed/) and the app's "Embed" dialog. */

const DOM = "/embed?place=6.958300,50.941300&name=K%C3%B6lner%20Dom&osm=w4532022";

/** Every request the page makes that leaves our own origin (there must be none). */
function foreignRequests(page: Page, origin: string): string[] {
  const foreign: string[] = [];
  page.on("request", (r) => {
    const url = r.url();
    if (!url.startsWith(origin) && !/^(data|blob):/.test(url)) foreign.push(url);
  });
  return foreign;
}

test("embed: a place shows the map, a pin and a link to the larger map, nothing else", async ({
  page,
  baseURL,
  context,
}) => {
  const origin = new URL(baseURL ?? "").origin;
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const foreign = foreignRequests(page, origin);
  await page.goto(DOM);
  await expect(page.locator(".embed-map[data-ready]")).toBeAttached({ timeout: 30_000 });
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect(page.locator(".marker.pin")).toBeVisible();
  await expect(page.locator(".embed-title")).toHaveText("Kölner Dom");
  // none of the app: no search, no panels
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.locator(".panel, .sheet")).toHaveCount(0);
  // the map's attribution stays
  await expect(page.locator(".maplibregl-ctrl-attrib")).toContainText("OpenStreetMap");

  const larger = page.getByRole("link", { name: "View larger map" });
  await expect(larger).toHaveAttribute("target", "_blank");
  const href = new URL((await larger.getAttribute("href")) ?? "");
  expect(href.pathname).toBe("/");
  expect(href.searchParams.get("place")).toBe("6.958300,50.941300");
  expect(href.searchParams.get("osm")).toBe("w4532022");
  // opens where the visitor looks
  expect(href.hash).toMatch(/^#map=\d+\.\d\d\/50\.94\d+\/6\.95\d+$/);
  const directions = new URL(
    (await page.getByRole("link", { name: "Directions" }).getAttribute("href")) ?? "",
  );
  expect(directions.searchParams.get("dir")).toBe(";6.958300,50.941300");

  // no cookies, nothing stored, no requests to anyone else
  expect(await context.cookies()).toEqual([]);
  // (only what playwright.config.ts put there for the app)
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["owm:map-detail"]);
  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test("embed: a route draws the line from its link without asking the router", async ({ page }) => {
  const routing: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) routing.push(r.url());
  });
  const shape = encodePolyline(
    [
      [6.9603, 50.9375],
      [6.9, 51.05],
      [6.8, 51.15],
      [6.7735, 51.2277],
    ],
    5,
  );
  await page.goto(
    `/embed?dir=6.9603,50.9375;6.7735,51.2277&names=K%C3%B6ln|D%C3%BCsseldorf&mode=auto&shape=${shape}`,
  );
  await expect(page.locator(".embed-map[data-route=drawn]")).toBeAttached({ timeout: 30_000 });
  await expect(page.locator(".embed-title")).toHaveText("Köln → Düsseldorf");
  await expect(page.locator(".marker.start")).toBeVisible();
  await expect(page.locator(".marker.pin.end")).toBeVisible();
  const href = new URL(
    (await page.getByRole("link", { name: "View larger map" }).getAttribute("href")) ?? "",
  );
  expect(href.searchParams.get("dir")).toBe("6.9603,50.9375;6.7735,51.2277");
  expect(href.searchParams.has("shape")).toBe(false);
  // the app fits the whole trip itself
  expect(href.hash).toBe("");
  await expect(page.locator(".embed-map[data-ready]")).toBeAttached({ timeout: 30_000 });
  expect(routing).toEqual([]);
});

test("embed: a route across the region fits the default frame", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 450 });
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
  await expect(page.locator(".embed-map[data-ready]")).toBeAttached({ timeout: 30_000 });
  for (const marker of [".marker.start", ".marker.pin.end"]) {
    const box = await page.locator(marker).boundingBox();
    expect(box, marker).not.toBeNull();
    expect(box?.y ?? -1, marker).toBeGreaterThanOrEqual(0);
    expect((box?.y ?? 0) + (box?.height ?? 0), marker).toBeLessThanOrEqual(450);
  }
});

test("embed: the route stays below the labels when the colour scheme changes", async ({ page }) => {
  const shape = encodePolyline(
    [
      [6.9603, 50.9375],
      [6.7735, 51.2277],
    ],
    5,
  );
  await page.goto(`/embed?dir=6.9603,50.9375;6.7735,51.2277&mode=auto&shape=${shape}`);
  await expect(page.locator(".embed-map[data-ready]")).toBeAttached({ timeout: 30_000 });
  test.skip(
    !(await page.evaluate(() => "__owmMap" in window)),
    "needs window.__owmMap of the dev build",
  );
  // the line stays below the labels when the visitor's colour scheme changes
  type Style = { layers: { id: string; paint?: unknown }[] };
  const style = () =>
    page.evaluate(() => {
      const { layers } = (
        window as unknown as { __owmMap: { getStyle(): Style } }
      ).__owmMap.getStyle();
      const ids = layers.map((l) => l.id);
      const line = ids.indexOf("embed-route-line");
      return {
        first: JSON.stringify(layers[0]?.paint),
        lineBelowLabels: line >= 0 && line < ids.indexOf("water_waterway_label"),
      };
    });
  const light = await style();
  expect(light.lineBelowLabels).toBe(true);
  await page.emulateMedia({ colorScheme: "dark" });
  // once the dark style is in place
  await expect.poll(async () => (await style()).first, { timeout: 10_000 }).not.toBe(light.first);
  expect((await style()).lineBelowLabels).toBe(true);
});

test("embed: the colours can be set by the snippet", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`${DOM}&theme=dark`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.goto(DOM);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  // without the parameter it follows the visitor's setting, also when it changes
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("place card: Embed gives the HTML for the place, in the chosen size", async ({
  page,
  context,
  baseURL,
  isMobile,
}) => {
  // A narrow split view must fit both custom size fields without sideways scrolling.
  if (isMobile) await page.setViewportSize({ width: 240, height: 360 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Embed", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Embed a map" });
  const code = dialog.getByRole("textbox", { name: "HTML for your website" });
  const origin = new URL(baseURL ?? "").origin;
  await expect(code).toHaveValue(
    new RegExp(
      `^<iframe src="${origin}/embed\\?place=6\\.958300%2C50\\.941300&amp;name=K%C3%B6lner\\+Dom" width="600" height="450" `,
    ),
  );
  await expect(code).toHaveValue(/title="Map: Kölner Dom"/);

  await dialog.getByRole("button", { name: /^Large/ }).click();
  await expect(code).toHaveValue(/width="800" height="600"/);
  await dialog.getByRole("button", { name: "Custom" }).click();
  await dialog.getByRole("spinbutton", { name: "Width" }).fill("500");
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(code).toHaveValue(/width="500" height="600"/);
  // out of range: the field shows what the snippet uses once it's left
  const width = dialog.getByRole("spinbutton", { name: "Width" });
  await width.fill("2000");
  await width.blur();
  await expect(width).toHaveValue("1920");
  await expect(code).toHaveValue(/width="1920" height="600"/);
  await dialog.getByRole("combobox", { name: "Colours" }).selectOption("dark");
  await expect(code).toHaveValue(/theme=dark/);

  // the preview is the real embed
  const preview = dialog.frameLocator("iframe");
  await expect(preview.locator(".embed-title")).toHaveText("Kölner Dom", { timeout: 30_000 });

  await dialog.getByRole("button", { name: "Copy HTML" }).click();
  await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await code.inputValue());
});

test("directions: Embed puts the route's line in the snippet", async ({ page }) => {
  await page.goto("/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto");
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Embed", exact: true }).click();
  const code = page
    .getByRole("dialog", { name: "Embed a map" })
    .getByRole("textbox", { name: "HTML for your website" });
  const src = /src="([^"]+)"/.exec(await code.inputValue())?.[1]?.replaceAll("&amp;", "&") ?? "";
  const url = new URL(src);
  expect(url.pathname).toBe("/embed");
  expect(url.searchParams.get("dir")).toBe("6.960300,50.937500;6.773500,51.227700");
  expect(url.searchParams.get("mode")).toBe("auto");
  const shape = url.searchParams.get("shape") ?? "";
  expect(shape.length).toBeGreaterThan(20);
  expect(shape.length).toBeLessThanOrEqual(2000);
  await expect(code).toHaveValue(/title="Map: Cologne → Düsseldorf"/);
});

test("directions: no Embed for a route from My location (the line would show where you are)", async ({
  page,
}) => {
  // playwright.config.ts puts the browser in Berlin
  await page.goto("/?dir=;13.377700,52.516300&names=|Brandenburger%20Tor&mode=auto");
  await page.getByRole("combobox", { name: "Start" }).click();
  await page.getByRole("option", { name: /Your location/ }).click();
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Send to phone" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Embed", exact: true })).toHaveCount(0);
});

test("embed: loads when the browser blocks its storage (third-party cookies off)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
  });
  await page.goto(DOM);
  await expect(page.locator(".embed-map[data-ready]")).toBeAttached({ timeout: 30_000 });
  await expect(page.locator(".embed-title")).toHaveText("Kölner Dom");
  await expect(page.getByRole("link", { name: "View larger map" })).toBeVisible();
  expect(errors).toEqual([]);
});

/** Uses eval/pages/classes.html like a visitor: node eval/classes.ts [chromium|firefox|webkit] [out.png] */
import { createRequire } from "node:module";

const require = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const playwright = require("@playwright/test") as typeof import("@playwright/test");
const name = (process.argv[2] ?? "chromium") as "chromium" | "firefox" | "webkit";
const browser = await playwright[name].launch(
  name === "chromium" ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } : {},
);
const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
page.on("console", (m) => console.log(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => console.log(`[uncaught] ${e.stack ?? e}`));
page.on("requestfailed", (r) => console.log(`[failed] ${r.url()} ${r.failure()?.errorText}`));
const step = async (what: string, act: () => Promise<unknown>) => {
  try {
    await act();
  } catch (error) {
    console.log(`FAILED ${what}: ${String(error).split("\n")[0]}`);
  }
};
const seen = (key: string) =>
  page.waitForFunction((k) => k in (window as unknown as { seen: object }).seen, key, {
    timeout: 8000,
  });
/** Where a position is on the screen. */
const at = (lat: number, lng: number) =>
  page.evaluate(
    ([a, b]) => {
      // biome-ignore lint/suspicious/noExplicitAny: the page's own globals
      const { map, google } = window as any;
      const bounds = map.getBounds();
      const p = map.getProjection();
      const scale = 2 ** map.getZoom();
      const nw = p.fromLatLngToPoint(
        new google.maps.LatLng(bounds.getNorthEast().lat(), bounds.getSouthWest().lng()),
      );
      const q = p.fromLatLngToPoint(new google.maps.LatLng(a, b));
      const box = map.getDiv().getBoundingClientRect();
      return { x: box.left + (q.x - nw.x) * scale, y: box.top + (q.y - nw.y) * scale };
    },
    [lat, lng] as const,
  );
await page.goto("http://127.0.0.1:18201/classes.html");
await step("tilesloaded", () =>
  page.waitForFunction(
    () => (window as unknown as { ready: Promise<void> }).ready.then(() => true),
    undefined,
    { timeout: 20_000 },
  ),
);
for (const key of ["geocode", "reverse", "directions", "matrix", "nearby"])
  await step(key, () => seen(key));
await step("marker click", async () => {
  const p = await at(52.5125, 13.3985);
  await page.mouse.click(p.x, p.y - 20);
  await seen("domready");
});
if (process.argv[3]) await page.screenshot({ path: process.argv[3] });
await step("close", async () => {
  await page.click(".gm-ui-hover-effect", { timeout: 4000 });
  await seen("closeclick");
});
await step("data click", async () => {
  const p = await at(52.514, 13.356);
  await page.mouse.click(p.x, p.y);
  await seen("dataClick");
});
await step("advanced click", async () => {
  const p = await at(52.52, 13.369);
  await page.mouse.click(p.x, p.y - 15);
  await seen("advancedClick");
});
await step("map click", async () => {
  const p = await at(52.5075, 13.3575);
  await page.mouse.click(p.x, p.y);
  await seen("mapClick");
});
await step("drag", async () => {
  await page.mouse.move(700, 420);
  await page.mouse.down();
  await page.mouse.move(600, 380, { steps: 8 });
  await page.mouse.up();
  await seen("dragend");
});
await step("autocomplete", async () => {
  await page.locator("#ac").pressSequentially("Fernsehturm Berlin", { delay: 30 });
  await page.waitForSelector(".pac-item", { timeout: 8000 });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await seen("place");
});
console.log(await page.evaluate(() => (window as unknown as { seen: object }).seen));
await browser.close();

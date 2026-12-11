/**
 * Takes screenshots of the running web app with headless Chromium — handy for checking UI
 * changes without a browser (e.g. by coding agents).
 *
 *   node scripts/screenshot.ts [url] [out.png] [--mobile] [--dark] [--lite] [--click=selector ...] [--type=text]
 *
 * The normal map, with 3D buildings when the URL tilts it (`#map=zoom/lat/lon/bearing/pitch`),
 * although headless Chromium has no GPU; `--lite` shows the lite map the app would pick there.
 * Prints browser console errors and failed requests.
 */
import { chromium } from "@playwright/test";
import { assertOwnDevServer, devUrl } from "../dev-server.ts";
import { fullMapStorage } from "./full-map.ts";

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--"));
const url = positional[0] ?? devUrl;
const out = positional[1] ?? "screenshot.png";
const mobile = args.includes("--mobile");
const dark = args.includes("--dark");
const lite = args.includes("--lite");
const actions = args.filter(
  (a) => a.startsWith("--click=") || a.startsWith("--type=") || a.startsWith("--wait="),
);

// a URL given explicitly is taken as is (another checkout, the gateway)
if (!positional[0]) await assertOwnDevServer(url);
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: mobile ? { width: 390, height: 844 } : { width: 1400, height: 900 },
  deviceScaleFactor: mobile ? 2 : 1,
  colorScheme: dark ? "dark" : "light",
  locale: "de-DE",
  geolocation: { latitude: 52.52, longitude: 13.405 },
  permissions: ["geolocation"],
  ...(lite ? {} : { storageState: fullMapStorage(url) }),
});
const page = await context.newPage();
page.on("console", (msg) => {
  if (msg.type() === "error" || msg.type() === "warning")
    console.log(`[console.${msg.type()}] ${msg.text()}`);
});
page.on("pageerror", (err) => console.log(`[pageerror] ${err.message}`));
page.on("requestfailed", (req) =>
  console.log(`[requestfailed] ${req.url()} ${req.failure()?.errorText}`),
);
page.on("response", (res) => {
  if (res.status() >= 400) console.log(`[http ${res.status()}] ${res.url()}`);
});

await page.goto(url, { waitUntil: "load" });
await page.waitForTimeout(3000);
for (const action of actions) {
  const [kind, value = ""] = action.slice(2).split(/=(.*)/s);
  if (kind === "click") await page.click(value);
  else if (kind === "type") await page.keyboard.type(value, { delay: 30 });
  else if (kind === "wait") await page.waitForTimeout(Number(value));
  await page.waitForTimeout(800);
}
await page.waitForTimeout(2500);
await page.screenshot({ path: out });
console.log(`saved ${out}`);
await browser.close();

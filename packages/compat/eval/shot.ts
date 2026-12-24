/** Opens a page and takes a picture: node eval/shot.ts <url> <out.png> [js to run before] */
import { createRequire } from "node:module";

const require = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test") as typeof import("@playwright/test");
const [url = "", out = "", code] = process.argv.slice(2);
const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("console", (m) => console.log(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => console.log(`[uncaught] ${e.stack ?? e}`));
page.on("requestfailed", (r) => console.log(`[failed] ${r.url()} ${r.failure()?.errorText}`));
const t0 = Date.now();
await page.goto(url);
console.log(`load ${Date.now() - t0} ms`);
await Promise.race([
  page.evaluate(() => (window as unknown as { ready?: Promise<void> }).ready),
  new Promise((r) => setTimeout(r, 10_000)),
]);
console.log(`ready ${Date.now() - t0} ms`);
if (code) console.log(await page.evaluate(code));
await page.screenshot({ path: out });
await browser.close();
process.exit(0);

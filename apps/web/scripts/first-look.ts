/** Temporary: start map and app map side by side. node scripts/first-look.ts <out> [w h ratio lang dark] */
import { createSecureServer } from "node:http2";
import { chromium } from "@playwright/test";
import { askUpstream, BACKEND, buildFile, localCertificate } from "./gateway.ts";
const [out = "/tmp/x", w = "412", h = "839", ratio = "2.625", lang = "de-DE", dark = ""] = process.argv.slice(2);
const { key, cert, spki } = localCertificate();
const dist = new URL("../dist", import.meta.url).pathname;
let hold = true; const held: Array<() => void> = [];
const server = createSecureServer({ key, cert }, async (req, res) => {
  const path = req.url.split("?")[0] ?? "/";
  if (hold && path.startsWith("/assets/")) await new Promise<void>((r) => held.push(r));
  const a = BACKEND.test(path) ? await askUpstream("https://openwebmap.org", req, Buffer.alloc(0)) : buildFile(dist, path, true);
  res.writeHead(a.status, a.headers); res.end(a.body);
}).listen(0, "127.0.0.1", async () => {
  const url = `https://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${spki}`, "--use-gl=angle", "--use-angle=gl"] });
  const page = await browser.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: +ratio, locale: lang, colorScheme: dark ? "dark" : "light", isMobile: true, hasTouch: true, serviceWorkers: "block" });
  page.on("console", (m) => console.log(m.type(), m.text().slice(0, 200)));
  page.on("pageerror", (e) => console.log("ERROR", e.message));
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__owmFirst?.painted, undefined, { timeout: 5000 });
  console.log("draw ms", await page.evaluate(() => { performance.mark("a"); dispatchEvent(new Event("resize")); return new Promise((r) => requestAnimationFrame(() => { performance.measure("m", "a"); r(performance.getEntriesByName("m")[0]?.duration); })); }));
  await page.screenshot({ path: `${out}-first.png` });
  hold = false; for (const r of held) r();
  await page.waitForFunction(() => !window.__owmFirst, undefined, { timeout: 60000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}-app.png` });
  await browser.close(); process.exit(0);
});

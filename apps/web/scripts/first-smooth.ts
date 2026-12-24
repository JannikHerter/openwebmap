/** Temporary: does the start map move while the app keeps the main thread busy? Counts the compositor's frames. */
import { createSecureServer } from "node:http2"; import { chromium } from "@playwright/test"; import { writeFileSync } from "node:fs";
import { askUpstream, BACKEND, buildFile, localCertificate } from "./gateway.ts";
const rate = Number(process.argv[2] ?? 4);
const { key, cert, spki } = localCertificate(); const dist = new URL("../dist", import.meta.url).pathname;
let hold = true; const held: Array<() => void> = [];
const server = createSecureServer({ key, cert }, async (req, res) => {
  const path = req.url.split("?")[0] ?? "/";
  if (hold && path.startsWith("/assets/")) await new Promise<void>((r) => held.push(r));
  const a = BACKEND.test(path) ? await askUpstream("https://openwebmap.org", req, Buffer.alloc(0)) : buildFile(dist, path, true);
  if (res.destroyed) return; res.writeHead(a.status, a.headers); res.end(a.body);
}).listen(0, "127.0.0.1", async () => {
  const url = `https://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${spki}`, "--use-gl=angle", "--use-angle=gl"] });
  const page = await browser.newPage({ viewport: { width: 412, height: 839 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block", locale: "de-DE" });
  page.on("pageerror", (e) => console.log("ERROR", e.message));
  const cdp = await page.context().newCDPSession(page);
  await page.goto(url, { waitUntil: "commit" }); await page.waitForFunction(() => window.__owmFirst?.painted);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await page.evaluate(() => { new MutationObserver(() => { const m = document.querySelector<HTMLElement>(".map"); if (m?.dataset.shown !== undefined && !(window as any).was) { (window as any).was = 1; performance.mark("owm-shown"); } }).observe(document, { subtree: true, childList: true, attributes: true }); });
  await browser.startTracing(page, { categories: ["devtools.timeline", "devtools.timeline.frame", "cc", "blink.user_timing", "toplevel", "input", "benchmark", "viz"] });
  const touch = (type: string, x?: number, y?: number) => { void cdp.send("Input.dispatchTouchEvent", { type: type as never, touchPoints: x === undefined ? [] : [{ x, y: y as number }] }); };
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  hold = false; for (const r of held) r();
  const end = Date.now() + 7000; let way = -1;
  while (Date.now() < end) { // one drag after the other, each with a new finger
    let x = way < 0 ? 300 : 120; touch("touchStart", x, 500);
    for (let i = 0; i < 36; i++) { x += way * 5; touch("touchMove", x, 500); await pause(16); }
    touch("touchEnd"); way = -way; await pause(60);
  }
  const trace = JSON.parse((await browser.stopTracing()).toString()).traceEvents as any[];
  writeFileSync("../../.bench/smooth.json", JSON.stringify({ traceEvents: trace }));
  await browser.close(); process.exit(0);
});

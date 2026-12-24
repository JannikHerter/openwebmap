/** Temporary: a finger moves the map while the app takes over. */
import { createSecureServer } from "node:http2";
import { chromium } from "@playwright/test";
import { askUpstream, BACKEND, buildFile, localCertificate } from "./gateway.ts";
const rate = Number(process.argv[2] ?? 4);
const { key, cert, spki } = localCertificate();
const dist = new URL("../dist", import.meta.url).pathname;
let hold = true; const held: Array<() => void> = [];
const server = createSecureServer({ key, cert }, async (req, res) => {
  const path = req.url.split("?")[0] ?? "/";
  if (hold && path.startsWith("/assets/")) await new Promise<void>((r) => held.push(r));
  const a = BACKEND.test(path) ? await askUpstream("https://openwebmap.org", req, Buffer.alloc(0)) : buildFile(dist, path, true);
  if (res.destroyed) return;
  res.writeHead(a.status, a.headers); res.end(a.body);
}).listen(0, "127.0.0.1", async () => {
  const url = `https://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${spki}`, "--use-gl=angle", "--use-angle=gl"] });
  const page = await browser.newPage({ viewport: { width: 412, height: 839 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block", locale: "de-DE" });
  page.on("pageerror", (e) => console.log("ERROR", e.message));
  const cdp = await page.context().newCDPSession(page);
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__owmFirst?.painted);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await page.evaluate(() => {
    const log: unknown[] = []; (window as any).log = log; let last = performance.now();
    const f = () => { const now = performance.now(); const m = document.querySelector(".map");
      const first = window.__owmFirst;
      log.push([Math.round(now), Math.round(now - last), first ? first.camera().center.map((n) => +n.toFixed(3)).join() : "-", m ? (m as HTMLElement).dataset.shown ?? "hidden" : "none"]); last = now; requestAnimationFrame(f); };
    requestAnimationFrame(f);
    new PerformanceObserver((l) => { for (const e of l.getEntries()) log.push(["TASK", Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: "longtask" });
  });
  const touch = (type: string, x?: number, y?: number) => cdp.send("Input.dispatchTouchEvent", { type: type as never, touchPoints: x === undefined ? [] : [{ x, y: y as number }] });
  let x = 300; const y = 500;
  await touch("touchStart", x, y);
  hold = false; for (const r of held) r();
  // to and fro until the app's map is shown, and a while longer
  let after = 0, step = -4, shot = 0;
  for (let i = 0; i < 2000 && after < 40; i++) {
    x += step; if (x < 100 || x > 300) step = -step;
    await touch("touchMove", x, y); await new Promise((r) => setTimeout(r, 16));
    if (i % 20 === 0 || after) { const shown = await page.evaluate(() => document.querySelector<HTMLElement>(".map")?.dataset.shown !== undefined); if (shown) after++; if (after === 1 && !shot++) await page.screenshot({ path: "../../.bench/drag-mid.png" }); }
  }
  console.log("finger moved in all", x - 300, "first still there:", await page.evaluate(() => !!window.__owmFirst), "expected lon", 8.6 - ((x - 300) / (512 * 2 ** 5.6)) * 360, await page.evaluate(() => window.__owmFirst?.camera().center[0]));
  await page.screenshot({ path: "../../.bench/drag-held.png" });
  await touch("touchEnd");
  await page.waitForFunction(() => !window.__owmFirst, undefined, { timeout: 5000 }).catch(() => console.log("start map never left"));
  await page.waitForTimeout(500);
  console.log("url", await page.evaluate(() => location.hash));
  await touch("touchStart", 200, 500); for (let i = 1; i <= 10; i++) { await touch("touchMove", 200 + i * 10, 500); await page.waitForTimeout(16); } await page.waitForTimeout(300); await touch("touchEnd"); await page.waitForTimeout(700);
  console.log("url after another drag of 100 px", await page.evaluate(() => location.hash));
  const log = (await page.evaluate(() => (window as any).log)) as Array<Array<string | number>>;
  const gaps = log.filter((l) => l[0] !== "TASK" && Number(l[1]) > 50);
  console.log("frames", log.length, "gaps > 50 ms:", gaps.map((g) => `${g[0]}:${g[1]}${g[3] === "hidden" || g[3] === "none" ? "" : "*"}`).join(" "));
  console.log("long tasks", log.filter((l) => l[0] === "TASK").map((l) => `${l[1]}:${l[2]}`).join(" "));
  await browser.close(); process.exit(0);
});

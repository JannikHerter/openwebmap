/** Temporary: CPU profile of the page until the start map is painted. */
import { createSecureServer } from "node:http2";
import { chromium } from "@playwright/test";
import { buildFile, localCertificate } from "./gateway.ts";
const { key, cert, spki } = localCertificate();
const dist = new URL("../dist", import.meta.url).pathname;
const server = createSecureServer({ key, cert }, async (req, res) => {
  const path = req.url.split("?")[0] ?? "/";
  if (path !== "/" && path !== "/blank") return; // nothing else ever answers
  const a = path === "/" ? buildFile(dist, path, true) : { status: 200, headers: { "content-type": "text/html" }, body: "x" };
  res.writeHead(a.status, a.headers); res.end(a.body);
}).listen(0, "127.0.0.1", async () => {
  const url = `https://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${spki}`] });
  const page = await browser.newPage({ viewport: { width: 412, height: 839 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true });
  const cdp = await page.context().newCDPSession(page);
  await page.goto(`${url}blank`);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 100 }); await cdp.send("Profiler.start");
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__owmFirst?.painted);
  const { profile } = await cdp.send("Profiler.stop");
  const self = new Map<string, number>(); const by = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples?.forEach((id, i) => { const n = by.get(id)!; const k = `${n.callFrame.functionName || "?"}:${n.callFrame.lineNumber}:${n.callFrame.columnNumber}`; self.set(k, (self.get(k) ?? 0) + (profile.timeDeltas?.[i] ?? 0) / 1000); });
  for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 18)) console.log(v.toFixed(1), k);
  await browser.close(); process.exit(0);
});

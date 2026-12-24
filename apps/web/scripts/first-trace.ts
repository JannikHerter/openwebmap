/** Temporary: which long tasks run while the app starts (4x slower processor). */
import { createSecureServer } from "node:http2"; import { chromium } from "@playwright/test"; import { readFileSync, writeFileSync } from "node:fs";
import { askUpstream, BACKEND, buildFile, localCertificate } from "./gateway.ts";
const { key, cert, spki } = localCertificate(); const dist = process.argv[2] ?? new URL("../dist", import.meta.url).pathname;
const server = createSecureServer({ key, cert }, async (req, res) => {
  const path = req.url.split("?")[0] ?? "/";
  const a = BACKEND.test(path) ? await askUpstream("https://openwebmap.org", req, Buffer.alloc(0)) : buildFile(dist, path, true);
  if (res.destroyed) return; res.writeHead(a.status, a.headers); res.end(a.body);
}).listen(0, "127.0.0.1", async () => {
  const url = `https://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${spki}`, "--use-gl=angle", "--use-angle=gl"] });
  const page = await browser.newPage({ viewport: { width: 412, height: 839 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block", locale: "de-DE" });
  const cdp = await page.context().newCDPSession(page); await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await browser.startTracing(page, { categories: ["devtools.timeline", "v8.execute", "disabled-by-default-v8.cpu_profiler", "toplevel"] });
  await page.goto(url, { waitUntil: "commit" }); await page.waitForTimeout(9000);
  const trace = JSON.parse((await browser.stopTracing()).toString()).traceEvents as any[]; await browser.close();
  const main = trace.find((e) => e.name === "CrRendererMain" || (e.name === "thread_name" && e.args?.name === "CrRendererMain" && trace.some((x) => x.pid === e.pid && x.name === "EvaluateScript" && JSON.stringify(x.args).includes("127.0.0.1"))));
  const evs = trace.filter((e) => e.pid === main.pid && e.tid === main.tid && e.ph === "X"); const t0 = Math.min(...evs.map((e) => e.ts));
  const tasks = evs.filter((e) => e.name === "RunTask" || e.name === "ThreadControllerImpl::RunTask").filter((e) => e.dur > 100_000);
  for (const t of tasks) { const inside = evs.filter((e) => e !== t && e.ts >= t.ts && e.ts + e.dur <= t.ts + t.dur && !/RunTask|ThreadController/.test(e.name) && e.dur > t.dur * 0.12).sort((a, b) => b.dur - a.dur).slice(0, 7);
    console.log(`${Math.round((t.ts - t0) / 1000)}: ${Math.round(t.dur / 1000)} ms |`, inside.map((e) => `${e.name} ${Math.round(e.dur / 1000)} ${(e.args?.data?.url ?? "").split("/").pop()} ${e.args?.data?.functionName ?? ""}`).join(" · ")); }
  process.exit(0);
});

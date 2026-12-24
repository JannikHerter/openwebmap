/** Temporary: the start map in Chrome on an Android emulator, with touches from Android itself. */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium, type Page } from "@playwright/test";
import { askUpstream, BACKEND, buildFile } from "./gateway.ts";

const out = new URL("../phone-lab/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const dist = new URL("../dist", import.meta.url).pathname;
const adb = (...args: string[]) => execFileSync("adb", args, { encoding: "utf8" });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

createServer(async (req, res) => {
  const path = req.url?.split("?")[0] ?? "/";
  const answer = BACKEND.test(path)
    ? await askUpstream("https://openwebmap.org", req as never, Buffer.alloc(0))
    : buildFile(dist, path, true);
  if (res.destroyed) return;
  res.writeHead(answer.status, answer.headers);
  res.end(answer.body);
}).listen(8000);

adb("root");
await pause(3000);
adb("wait-for-device");
adb(
  "shell",
  "echo '_ --disable-fre --no-first-run --no-default-browser-check --disable-notifications' > /data/local/tmp/chrome-command-line; settings put global debug_app com.android.chrome; settings put global window_animation_scale 0",
);
adb("reverse", "tcp:8000", "tcp:8000");
adb("shell", "pm grant com.android.chrome android.permission.POST_NOTIFICATIONS || true");
adb("shell", "am start -n com.android.chrome/com.google.android.apps.chrome.Main -d about:blank");
console.log(adb("shell", "dumpsys package com.android.chrome | grep versionName"));
await pause(8000);
adb("forward", "tcp:9222", "localabstract:chrome_devtools_remote");
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const context = browser.contexts()[0]!;
const page = context.pages()[0]!;
page.on("pageerror", (e) => console.log("ERROR", e.message));
const cdp = await context.newCDPSession(page);
const url = "http://localhost:8000/";
const fresh = async (stored: Record<string, unknown> = {}) => {
  await page.goto("http://localhost:8000/icon.svg");
  await cdp.send("Storage.clearDataForOrigin", {
    origin: "http://localhost:8000",
    storageTypes: "all",
  });
  await page.evaluate((s) => {
    for (const k in s) localStorage.setItem(`owm:${k}`, JSON.stringify(s[k]));
  }, stored);
};
const shown = (p: Page) =>
  p.waitForFunction(() => !window.__owmFirst, undefined, { timeout: 60_000 });

// 1. how it looks: the start map and the app's map, in Android's own font
for (const [name, stored] of [
  ["light-de", { language: "de" }],
  ["dark-en", { theme: "dark", language: "en" }],
  ["light-ar", { language: "ar" }],
] as const) {
  try {
    await fresh(stored);
    let free = () => {};
    const gate = new Promise<void>((r) => {
      free = r;
    });
    await page.route("**/assets/*.js", async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto(url, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__owmFirst?.painted, undefined, { timeout: 60_000 });
    await pause(500);
    await page.screenshot({ path: `${out}${name}-first.png` });
    free();
    await shown(page);
    await pause(1500);
    await page.screenshot({ path: `${out}${name}-app.png` });
    await page.unroute("**/assets/*.js");
    console.log("looked at", name);
  } catch (e) {
    console.log(name, String(e).slice(0, 300));
    await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
  }
}

// 2. drags while the app starts
for (const rate of [1, 4]) {
  await fresh({ language: "de" });
  const record = spawn("adb", [
    "shell",
    "screenrecord",
    "--time-limit",
    "25",
    "--bit-rate",
    "4000000",
    "/sdcard/lab.mp4",
  ]);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: 200_000,
    uploadThroughput: 90_000,
  });
  await browser.startTracing(page, {
    categories: [
      "cc",
      "input",
      "viz",
      "toplevel",
      "devtools.timeline",
      "blink.user_timing",
      "benchmark",
    ],
  });
  await page.goto(url, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__owmFirst?.painted, undefined, { timeout: 60_000 });
  let over = false;
  void shown(page).then(
    () => {
      over = true;
    },
    () => {
      over = true;
    },
  );
  let there = true;
  const end = Date.now() + 20_000;
  while (!over && Date.now() < end) {
    // 180 dp in 0.7 s, then the way back
    const [a, b] = there ? ["520", "205"] : ["205", "520"];
    await new Promise((r) =>
      spawn("adb", ["shell", "input", "swipe", a, "900", b, "900", "700"]).on("exit", r),
    );
    there = !there;
  }
  const trace = await browser.stopTracing();
  writeFileSync(`${out}trace-${rate}.json`, trace);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await page.screenshot({ path: `${out}after-${rate}.png` });
  console.log("rate", rate, "taken over", over, await page.evaluate(() => location.hash));
  record.kill("SIGINT");
  adb("shell", "pkill -INT screenrecord || true");
  await pause(2000);
  try {
    adb("pull", "/sdcard/lab.mp4", `${out}drag-${rate}.mp4`);
  } catch {}
  report(JSON.parse(trace.toString()).traceEvents);
}
process.exit(0);

// biome-ignore lint/suspicious/noExplicitAny: a trace event
function report(t: any[]) {
  const names = new Map(
    t.filter((e) => e.name === "thread_name").map((e) => [`${e.pid}/${e.tid}`, e.args.name]),
  );
  const t0 = Math.min(...t.filter((e) => e.ts > 0).map((e) => e.ts));
  const ms = (x: number) => Math.round((x - t0) / 1000);
  const at = (name: RegExp) =>
    t
      .filter((e) => name.test(e.name) && e.ph !== "E" && e.ph !== "e")
      .map((e) => ms(e.ts))
      .sort((a, b) => a - b);
  const draws = at(/^Display::DrawAndSwap$/);
  const scrolls = at(/^InputHandler::ScrollUpdate$/);
  console.log(
    "frames",
    draws.length,
    "scroll updates",
    scrolls.length,
    "begins",
    at(/^InputHandlerProxy::HandleGestureScrollBegin$/).length,
    "asked the page",
    at(/FindScrollTargetOnMainThread/).length,
  );
  const tasks = t.filter(
    (e) =>
      names.get(`${e.pid}/${e.tid}`) === "CrRendererMain" &&
      /RunTask/.test(e.name) &&
      e.dur > 100_000,
  );
  for (const e of tasks) {
    const [a, b] = [ms(e.ts), ms(e.ts + e.dur)];
    const within = (l: number[]) => l.filter((x) => x >= a && x <= b);
    const all = [a, ...within(draws), b];
    console.log(
      `${a}-${b} (${b - a} ms): frames ${all.length - 2}, scroll updates ${within(scrolls).length}, longest gap ${Math.max(...all.slice(1).map((x, i) => x - all[i]!))}`,
    );
  }
}

/** Temporary: the start map in Chrome on an Android emulator, with touches from Android itself. */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { CATEGORIES, connect, report } from "./cdp.ts";
import { askUpstream, BACKEND, buildFile } from "./gateway.ts";

const out = new URL("../phone-lab/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const dist = new URL("../dist", import.meta.url).pathname;
const adb = (...args: string[]) => execFileSync("adb", args, { encoding: "utf8" });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

let hold = false;
createServer(async (req, res) => {
  const path = req.url?.split("?")[0] ?? "/";
  // not left waiting: over HTTP/1.1 they would take the connections from the tiles
  if (hold && path.startsWith("/assets/")) return res.writeHead(503).end();
  const answer = BACKEND.test(path)
    ? await askUpstream("https://openwebmap.org", req as never, Buffer.alloc(0))
    : buildFile(dist, path, true);
  if (res.destroyed) return;
  res.writeHead(answer.status, answer.headers);
  res.end(answer.body);
}).listen(8000);

for (let attempt = 1; ; attempt++) {
  try {
    adb("wait-for-device");
    adb("root");
    break;
  } catch (error) {
    if (attempt === 5) throw error;
    await pause(3000);
  }
}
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
const chrome = await connect(9222);
const page = await chrome.page();
await page.send("Page.enable");
await page.send("Page.addScriptToEvaluateOnNewDocument", {
  source: `new MutationObserver((l, o) => { if (document.querySelector(".map[data-shown]")) { performance.mark("owm-shown"); o.disconnect(); } }).observe(document, { subtree: true, childList: true, attributes: true });`,
});
const origin = "http://localhost:8000";
const PAINTED = "window.__owmFirst?.painted";
const GONE = "document.querySelector('.map[data-shown]') && !window.__owmFirst";
const screen = (name: string) =>
  writeFileSync(
    `${out}${name}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1e8 }),
  );
const go = async (url: string) => {
  await page.send("Page.navigate", { url });
};
const fresh = async (stored: Record<string, unknown> = {}) => {
  await go(`${origin}/icon.svg`);
  await page.until("location.pathname === '/icon.svg'");
  await page.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
  await page.send("Network.clearBrowserCache");
  await page.evaluate(
    `for (const [k, v] of Object.entries(${JSON.stringify(stored)})) localStorage.setItem("owm:" + k, JSON.stringify(v))`,
  );
};

// 1. how it looks: the start map and the app's map, in Android's own font
for (const [name, stored, hash] of [
  ["light-de", { language: "de" }, ""],
  ["dark-en", { theme: "dark", language: "en" }, ""],
  ["city-de", { language: "de" }, "#map=15/50.9413/6.9583"],
] as const) {
  await fresh(stored);
  hold = true;
  await go(`${origin}/${hash}`);
  await page.until(PAINTED);
  await pause(4000);
  screen(`${name}-first`);
  hold = false;
  await page.send("Page.reload", { ignoreCache: true });
  await page.until("document.querySelector('.app') && !window.__owmFirst");
  await pause(12_000);
  screen(`${name}-app`);
  console.log("looked at", name);
}

// 2. drags while the app starts, as on a slow connection
for (const rate of [1, 3]) {
  await fresh({ language: "de" });
  spawn("adb", [
    "shell",
    "screenrecord",
    "--time-limit",
    "20",
    "--bit-rate",
    "3000000",
    "/sdcard/lab.mp4",
  ]);
  await pause(1000);
  await page.send("Network.enable");
  await page.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: 400_000,
    uploadThroughput: 90_000,
  });
  await page.send("Emulation.setCPUThrottlingRate", { rate });
  const stop = await chrome.trace(CATEGORIES);
  await go(`${origin}/`);
  await page.until(PAINTED);
  let over = false;
  void page.until(GONE).then(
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
  await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await page.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  const events = await stop();
  console.log("== rate", rate, "taken over", over, await page.evaluate("location.hash"));
  writeFileSync(`${out}trace-${rate}.json.gz`, gzipSync(JSON.stringify(events)));
  report(events);
  screen(`after-${rate}`);
  adb("shell", "pkill -INT screenrecord || true");
  await pause(2500);
  try {
    adb("pull", "/sdcard/lab.mp4", `${out}drag-${rate}.mp4`);
  } catch {}
}
process.exit(0);

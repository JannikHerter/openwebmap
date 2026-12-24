// Time from a key press to the answer on the screen, in the real app: node run.mjs PORT PAIRS.json OUT.jsonl
// Each pair: two searches in the same town, typed letter by letter (KEY_MS apart, 300: a phone). Once with today's server, once
// on the device; every time a fresh browser context, so an empty cache.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(`${process.env.WEB}/package.json`);
const { chromium } = require("@playwright/test");
const [, , port, pairs, out] = process.argv;
const KEY = Number(process.env.KEY_MS ?? 300), CPU = Number(process.env.SLOW ?? 1);
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
writeFileSync(out, "");
const watch = () => {
  const log = (globalThis.__log = { keys: [], lists: [] });
  addEventListener("input", (e) => log.keys.push([performance.now(), e.target.value]), true);
  const look = () => {
    const list = document.querySelector(".place-results");
    const input = document.querySelector("input[type=search]");
    const now = { value: input?.value ?? "", shown: document.querySelector(".place-input-field")?.dataset.for ?? "", busy: list?.getAttribute("aria-busy") !== "false", text: [...(list?.querySelectorAll("[role=option]") ?? [])].map((o) => o.innerText).join("|") };
    const last = log.lists.at(-1);
    if (!last || last[1].busy !== now.busy || last[1].text !== now.text || last[1].shown !== now.shown || last[1].value !== now.value) log.lists.push([performance.now(), now]);
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-busy", "data-for"] });
};
async function search(page, text) {
  await page.evaluate(() => { __log.keys.length = 0; __log.lists.length = 0; });
  await page.keyboard.type(text, { delay: KEY });
  // until nothing has changed for a while
  await page.waitForFunction(() => {
    const at = Math.max(__log.keys.at(-1)?.[0] ?? Infinity, __log.lists.at(-1)?.[0] ?? 0);
    const last = __log.lists.at(-1)?.[1];
    return performance.now() - at > (last?.busy ? 12_000 : 2_000);
  }, undefined, { timeout: 40_000, polling: 100 });
  const { keys, lists } = await page.evaluate(() => __log);
  const final = lists.at(-1)[1];
  let i = lists.length - 1;
  while (i > 0 && lists[i - 1][1].text === final.text && lists[i - 1][1].shown === final.shown && !lists[i - 1][1].busy && lists[i - 1][1].value === final.value) i--;
  const last = keys.at(-1)[0];
  // of every letter: how long until the answer for its text, or for a longer one, stood there (`own`: before the next letter)
  const texts = keys.map((k) => k[1].trim());
  const each = keys.map(([at, value], k) => {
    const shown = lists.find(([t, l]) => t >= at && texts.indexOf(l.shown, k) >= k);
    return shown ? [Math.round(shown[0] - at), shown[0] < (keys[k + 1]?.[0] ?? Infinity) ? 1 : 0] : null;
  }).slice(1); // (one letter alone isn't searched for)
  // how long the list was empty while typing
  let empty = 0;
  for (const [j, [t, l]] of lists.entries()) if (!l.text) empty += Math.max(0, Math.min(lists[j + 1]?.[0] ?? t, keys.at(-1)[0]) - Math.max(t, keys[1]?.[0] ?? t));
  const first = lists.find(([, l]) => l.text);
  return { q: text, last: final.busy ? null : Math.max(0, Math.round(lists[i][0] - last)), empty: Math.round(empty), typed: Math.round(keys.at(-1)[0] - (keys[1]?.[0] ?? keys[0][0])), first: first ? Math.round(first[0] - keys[0][0]) : null, each, answer: final.text.slice(0, 200) };
}
for (const [n, pair] of JSON.parse(readFileSync(pairs, "utf8")).entries()) {
  for (const mode of n % 2 ? ["server", "device"] : ["device", "server"]) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, locale: pair.lang, serviceWorkers: "block" });
    try {
      await context.addInitScript(watch);
      if (mode === "device") await context.addInitScript(() => localStorage.setItem("owm:searchFiles", '"/tiles/search.json"'));
      const page = await context.newPage();
      const asked = []; page.on("request", (r) => /tiles\/search|api\/search/.test(r.url()) && asked.push(r.url()));
      if (process.env.DEBUG) page.on("console", (m) => console.log(mode, m.text()));
      await page.goto(`https://127.0.0.1:${port}/#map=${pair.zoom}/${pair.lat}/${pair.lon}`, { timeout: 90_000 });
      const input = page.locator("input[type=search]").first();
      await input.waitFor({ timeout: 60_000 });
      // the app is there; on the device also the module and what every search needs (prepareSearch)
      const from = Date.now(); let quiet = Date.now(), seen = 0;
      while (Date.now() - from < 25_000 && (Date.now() - quiet < 2_500 || (mode === "device" && !asked.some((u) => u.includes("search.pack"))))) {
        if (seen !== asked.length) { seen = asked.length; quiet = Date.now(); }
        await page.waitForTimeout(100);
      }
      const ready = asked.length;
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
      await input.click();
      const one = await search(page, pair.q[0]);
      await input.fill("");
      await page.waitForTimeout(500);
      const two = await search(page, pair.q[1]);
      appendFileSync(out, `${JSON.stringify({ n, mode, ready, server: asked.filter((u) => u.includes("api/search")).length, one, two })}\n`);
    } catch (e) {
      appendFileSync(out, `${JSON.stringify({ n, mode, error: String(e).slice(0, 300) })}\n`);
    } finally {
      await context.close();
    }
  }
}
await browser.close();

/**
 * What a visitor's first view costs the server: the bytes by kind, code and fonts as Brotli sends
 * them. Needs `node eval/gateway.ts` and a build without `--mode eval` for true code sizes.
 *
 *   node eval/weight.ts [width] [height] [lat] [lng] [zoom]
 */
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, constants } from "node:zlib";
import { chromium } from "@playwright/test";

const [width = 600, height = 450, lat = 52.52, lng = 13.405, zoom = 15] = process.argv
  .slice(2)
  .map(Number);
const origin = process.env.OWM_COMPAT_GATEWAY ?? "http://127.0.0.1:18200";
const browser = await chromium.launch({
  // (the light style for software drawing loads less: this asks for the usual one)
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const kinds = new Map<string, { requests: number; bytes: number }>();
page.on("pageerror", (e) => console.log(String(e)));
const seen = new Set<string>();
const waiting: Array<Promise<void>> = [];
page.on("response", (r) => {
  const { pathname, origin: from } = new URL(r.url());
  if (from !== origin) return;
  // the workers import one file, each for itself; the browser's cache answers all but the first
  if (seen.has(`${r.url()} ${r.request().headers().range}`)) return;
  seen.add(`${r.url()} ${r.request().headers().range}`);
  waiting.push(
    r.body().then((body) => {
      if (process.env.FILES) console.log(r.status(), body.length, pathname);
      const packed = /\.(pmtiles|png)$/.test(pathname);
      const kind = pathname.startsWith("/compat")
        ? "code"
        : (/^\/tiles\/(\w[\w-]*)\./.exec(pathname)?.[1] ?? pathname.split("/")[1] ?? "?");
      const k = kinds.get(kind) ?? { requests: 0, bytes: 0 };
      k.requests++;
      k.bytes += packed
        ? body.length
        : brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
      kinds.set(kind, k);
    }),
  );
});
// (a real server: Chrome lets no made-up page ask this machine)
const site = createServer((_, res) =>
  res
    .setHeader("content-type", "text/html")
    .end(`<div id="m" style="width:${width}px;height:${height}px"></div>
<script src="${origin}/compat/v1/maps.js"></script><script>
const at = { lat: ${lat}, lng: ${lng} };
const map = new google.maps.Map(document.getElementById("m"), { zoom: ${zoom}, center: at });
new google.maps.Marker({ map, position: at });
window.ready = new Promise((r) => google.maps.event.addListenerOnce(map, "tilesloaded", r));
</script>`),
).listen(0, "127.0.0.1");
await once(site, "listening");
await page.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
await page.evaluate(() => (window as unknown as { ready: Promise<void> }).ready);
await Promise.all(waiting);
let sum = 0;
for (const [kind, { requests, bytes }] of [...kinds].sort((a, b) => b[1].bytes - a[1].bytes)) {
  sum += bytes;
  console.log(
    `${kind.padEnd(14)} ${String(requests).padStart(3)}  ${(bytes / 1000).toFixed(0)} kB`,
  );
}
console.log(`${"all".padEnd(18)} ${(sum / 1000).toFixed(0)} kB`);
await browser.close();
site.close();

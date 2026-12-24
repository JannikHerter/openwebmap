// The answers of two servers, numbers may differ by 0.000002 (one of them may write coordinates with fewer): same-pack.mjs URL_A URL_B PREFIXES_OF FILE.jsonl …
import { readFileSync } from "node:fs";
const [a, b, some, ...files] = process.argv.slice(2);
const number = /-?\d+\.\d+/g, text = (s) => s.replace(number, "#"), all = (s) => s.match(number) ?? [];
const same = (x, y) => { if (text(x) !== text(y)) return text(x.replace(/(\d)(?=[,\]}])/g, "$1")) === text(y); const b = all(y); return all(x).every((n, i) => Math.abs(n - b[i]) < 2e-6); };
for (const f of files) {
  const urls = [];
  readFileSync(f, "utf8").trim().split("\n").forEach((l, i, all) => {
    const { path = "/api", params } = JSON.parse(l), q = params.q, own = i % Math.max(1, Math.floor(all.length / Math.max(1, Number(some)))) === 0;
    urls.push(`${path}?${new URLSearchParams(params)}`);
    if (q && own && Number(some)) for (let n = 1; n < q.length; n += 2) urls.push(`${path}?${new URLSearchParams({ ...params, q: q.slice(0, n) })}`);
  });
  let at = 0, differ = [];
  await Promise.all([0, 1].map(async () => { while (at < urls.length) { const u = urls[at++]; const [x, y] = await Promise.all([a, b].map(async (h) => { const r = await fetch(h + u); return `${r.status} ${await r.text()}`; })); if (!same(x, y)) differ.push(u); } }));
  console.log(`${f.split("/").pop()}: ${urls.length} requests, ${differ.length} answers differ`); for (const u of differ.slice(0, 4)) console.log("  ", u);
}

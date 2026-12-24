// offline: a walk that looks worth it on the page alone and isn't next to the trips around: how far away is the nearest trip that says so?
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { pageOf, realWalks, stretches, timeOn } from "../apps/transit/src/longwalks.ts";
const [dir, labs] = process.argv.slice(2) as [string, string];
const byQ = new Map<string, any[]>();
for (const d of readdirSync(dir).filter((x) => x.startsWith("lw-serial"))) for (const l of gunzipSync(readFileSync(`${dir}/${d}/motis.jsonl.gz`)).toString().trim().split("\n")) { const j = JSON.parse(l); byQ.set(j.q, [...(byQ.get(j.q) ?? []), j]); }
const B: number[] = [], A: number[] = []; let same = 0, none = 0, total = 0; const P = new Map<string, number>();
for (const d of readdirSync(labs)) for (const r of JSON.parse(gunzipSync(readFileSync(`${labs}/${d}/lab.json.gz`)).toString())) {
  const l = byQ.get(r.id)!; const first = l.find((x) => !x.far), far = l.filter((x) => x.far); const q = new URLSearchParams(first.query), page = pageOf(first.res, q)!;
  if (stretches(page).length > 1) continue;
  const all = far.flatMap((f) => f.res.itineraries).map((it: any) => realWalks(it, 900, 900) ?? it);
  const key = (t: any) => `${t.startTime}|${t.endTime}|${t.transfers}`; const have = new Set(all.map(key));
  for (const f of r.page.found as string[]) {
    total++; if (have.has(f)) { same++; continue; }
    const [s, e, t] = f.split("|") as [string, string, string]; let best: [number, boolean] | undefined;
    for (const n of all) {
      const later = (Date.parse(s) - Date.parse(n.startTime)) / 6e4, earlier = (Date.parse(n.endTime) - Date.parse(e)) / 6e4; const c = (x: number) => (x < 0 ? x / 3 : x);
      if (c(later) + c(earlier) + Math.max(0, n.transfers - Number(t)) * 5 > 25) continue; // about what it walks more
      const at = timeOn(page, n); const out = at < page.from ? page.from - at : at >= page.to ? at - page.to : 0;
      if (!best || out < best[0]) best = [out, at < page.from];
    }
    if (!best) { none++; continue; }
    (best[1] ? B : A).push(Math.round(best[0] / 60)); P.set(r.id, Math.max(P.get(r.id) ?? 0, best[0] / 60));
  }
}
const h = (v: number[]) => [0, 5, 10, 15, 20, 30, 45, 60, 90].map((m) => `≤${m}: ${v.filter((x) => x <= m).length}`).join("  ");
console.log({ total, same, none }); console.log("before", B.length, h(B)); console.log("on or after the page", A.length, h(A)); console.log("plans", P.size, h([...P.values()]));

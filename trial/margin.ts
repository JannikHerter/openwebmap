// offline: which walks would be offered if trips only up to M minutes around the page were compared?
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { around, isOn, longWalkQueries, onCall, pageOf, realWalks, stretches, timeOn, worthWalking } from "../apps/transit/src/longwalks.ts";
const dir = process.argv[2]!;
const byQ = new Map<string, any[]>();
for (const d of readdirSync(dir).filter((x) => x.startsWith("lw-serial"))) for (const l of gunzipSync(readFileSync(`${dir}/${d}/motis.jsonl.gz`)).toString().trim().split("\n")) { const j = JSON.parse(l); byQ.set(j.q, [...(byQ.get(j.q) ?? []), j]); }
const Ms = [90, 75, 60, 45, 30, 15, 0]; const out: Record<number, any> = Object.fromEntries(Ms.map((m) => [m, { plans: 0, trips: 0, additional: 0, gone: 0, before: 0, after: 0 }])); let n = 0, pages2 = 0;
for (const [, l] of byQ) {
  const first = l.find((x) => !x.far), far = l.filter((x) => x.far); if (!first || !far.length) continue;
  const q = new URLSearchParams(first.query); const page = pageOf(first.res, q); if (!page || stretches(page).length > 1) continue; n++;
  const asked = new Date(q.get("time")!); const its = far.flatMap((f) => f.res.itineraries); const plain = first.res.itineraries;
  const added = (M: number) => {
    const t = around(page, asked, M * 60); const F = new Map<any, number>(); const others = [...plain];
    for (const it of its) { const long = realWalks(it, 900, 900); const at = timeOn(page, long ?? it); if (!isOn(t, at)) continue; if (long) F.set(long, at); else if (!isOn(page, at)) others.push(it); }
    return worthWalking(others, [...F.keys()]).filter((x) => isOn(page, F.get(x)!)).map((x) => `${x.startTime}|${x.endTime}|${x.transfers}`);
  };
  const ref = added(90);
  { const more = added(0).filter((x) => !ref.includes(x)); if (more.length) console.log(first.q, new Date(page.from * 1000).toISOString().slice(0, 16), new Date(page.to * 1000).toISOString().slice(0, 16), more, its.map((i: any) => realWalks(i, 900, 900) ?? i).filter((i: any) => !isOn(page, timeOn(page, i))).map((i: any) => `${i.startTime.slice(5, 16)}-${i.endTime.slice(5, 16)} ${i.transfers}`).slice(0, 6)); if (first.q.endsWith("+")) pages2++; }
  for (const M of Ms) { const a = added(M), o = out[M]; o.plans += +!!a.length; o.trips += a.length; o.additional += a.filter((x) => !ref.includes(x)).length; o.gone += ref.filter((x) => !a.includes(x)).length; }
}
console.log(n, "plans, of them later pages", pages2); console.table(out);

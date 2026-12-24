// the recorded searches again, asked in other ways: what each costs and which trips worth a walk it finds
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { around, isOn, LONG_WALK_S, longWalkQueries, onCall, type Page, pageOf, realWalks, stretches, timeOn, worthWalking } from "../apps/transit/src/longwalks.ts";
import { http, motis } from "./lib.ts";
const PORT = Number(process.env.PORT ?? 18200);
const say = (s: string) => { console.log(s); appendFileSync("out/summary.txt", `${s}\n`); };
const byQ = new Map<string, any[]>();
for (const l of gunzipSync(readFileSync("w/motis.jsonl.gz")).toString().trim().split("\n")) { const j = JSON.parse(l); byQ.set(j.q, [...(byQ.get(j.q) ?? []), j]); }
const cg = await motis("one", "w/new", PORT, "6g");
const cpu = () => Number(/usage_usec (\d+)/.exec(readFileSync(`${cg}/cpu.stat`, "utf8"))?.[1]) / 1000;
const ask = async (q: URLSearchParams, from: any[], to: any[]) => JSON.parse((await http(PORT, "POST", `/api/v6/plan?${q}`, JSON.stringify({ fromOffsets: from, toOffsets: to }))).body.toString());
type Its = any[];
interface Ctx { first: any; page: Page; asked: Date; sides: Array<[any[], any[]]>; q: URLSearchParams; plain: Its }
const windows = async (c: Ctx, change: (q: URLSearchParams) => void, sides = c.sides, time?: Page) => {
  const out: Its = [];
  for (const q of longWalkQueries(c.q, time ?? around(stretches(c.page)[0]!, c.asked, 0), 900, 900)) for (const [a, b] of sides) { change(q); if (a.length && b.length) out.push(...((await ask(q, a, b)).itineraries ?? [])); }
  return out;
};
const cap = (max: number) => (o: any[]) => o.filter((x) => x.mode !== "WALK" || x.duration <= max * 60);
// one search that goes on until it has `k` trips, again from where it stopped
const going = (k: number) => async (c: Ctx) => {
  const time = around(stretches(c.page)[0]!, c.asked, 0);
  if (time.to - time.from <= 11 * 3600) return windows(c, () => {});
  const out: Its = [];
  for (const [a, b] of c.sides) {
    if (!a.length || !b.length) continue;
    const early = time.arriveBy ? 0 : LONG_WALK_S - 900, late = time.arriveBy ? LONG_WALK_S - 900 : 0;
    let lo = time.from - early, hi = time.to + late;
    for (let i = 0; i < 12 && lo < hi; i++) {
      const w = Math.min(hi - lo, 3600), q = longWalkQueries(c.q, time, 900, 900)[0]!;
      q.set("time", new Date((time.arriveBy ? hi : lo) * 1000).toISOString()); q.set("searchWindow", String(w)); q.set("numItineraries", String(k));
      const r = await ask(q, a, b); out.push(...(r.itineraries ?? []));
      const at = Number((time.arriveBy ? r.previousPageCursor : r.nextPageCursor)?.split("|")[1]);
      if (!at || !(r.itineraries ?? []).length) break;
      if (time.arriveBy) { if (at >= hi) break; hi = at; } else { if (at <= lo) break; lo = at; }
    }
  }
  return out;
};
const variants: Record<string, (c: Ctx) => Promise<Its>> = {
  page: (c) => windows(c, () => {}),
  going3: going(3), going8: going(8),
  changes1: (c) => { const n = Math.max(0, ...c.plain.map((i) => i.transfers)) + 1; return windows(c, (q) => q.set("maxTransfers", String(n))); },
  changes0: (c) => { const n = Math.max(0, ...c.plain.map((i) => i.transfers)); return windows(c, (q) => q.set("maxTransfers", String(n))); },
  duration: (c) => { const n = Math.max(0, ...c.plain.map((i) => i.duration)) / 60 + 90; return windows(c, (q) => q.set("maxTravelTime", String(Math.ceil(n)))); },
  walk30: (c) => windows(c, () => {}, c.sides.map(([a, b]) => [cap(45)(a), cap(45)(b)])), // 30 min count as 45
};
const rows: any[] = []; const names = Object.keys(variants); let i = 0;
for (const [id, l] of byQ) {
  if (i++ % 6 !== Number(process.env.SHARD ?? 0) || id.endsWith("+")) continue;
  const first = l.find((x) => !x.far), far = l.filter((x) => x.far);
  const q = new URLSearchParams(first?.query); const page = first && pageOf(first.res, q);
  if (!far.length || !page) continue;
  const keys = new Set<string>(); const sides: Ctx["sides"] = [];
  for (const f of far) { const k = JSON.stringify([f.from, f.to]); if (!keys.has(k)) { keys.add(k); sides.push([f.from, f.to]); } }
  if (first.res.itineraries.some(onCall) && sides.length > 1) sides.length = 2;
  const c: Ctx = { first, page, asked: new Date(q.get("time")!), sides, q, plain: first.res.itineraries };
  const row: any = { id, hours: (page.to - page.from) / 3600 };
  await variants.page!(c);
  for (const n of [...names.slice(i % names.length), ...names.slice(0, i % names.length)]) {
    const c0 = cpu(); const its = await variants[n]!(c); const ms = cpu() - c0;
    const st = around(stretches(page)[0]!, c.asked, 0);
    const long = its.map((it: any) => realWalks(it, 900, 900)).filter((x: any) => x && isOn(st, timeOn(page, x)));
    row[n] = { ms, found: worthWalking(c.plain, long as any).map((t) => `${t.startTime}|${t.endTime}|${t.transfers}`) };
  }
  rows.push(row);
}
writeFileSync("out/lab.json.gz", gzipSync(JSON.stringify(rows)));
for (const [what, some] of [["all", rows], ["pages over 11 h", rows.filter((r) => r.hours > 11)], ["shorter", rows.filter((r) => r.hours <= 11)]] as const) for (const n of names) {
  const s = (f: (r: any) => number) => some.reduce((a, r) => a + f(r), 0);
  say(`${what.padEnd(16)} ${n.padEnd(9)} n=${some.length} ${s((r) => r[n].ms).toFixed(0)} ms, ×${(s((r) => r[n].ms) / s((r) => r.page.ms)).toFixed(2)}; plans with a walk worth it ${s((r) => +!!r[n].found.length)}, page's trips missing ${s((r) => r.page.found.filter((t: string) => !r[n].found.includes(t)).length)} of ${s((r) => r.page.found.length)}, additional ${s((r) => r[n].found.filter((t: string) => !r.page.found.includes(t)).length)}`);
}
process.exit(0);

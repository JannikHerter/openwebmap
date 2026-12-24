// Server and pack on made misspellings: slips-report.mjs QUERIES.jsonl SERVER.json PACK.json [--lost N]   (reports of eval/run.ts)
import { readFileSync } from "node:fs";
const [file, a, b, , lost] = process.argv.slice(2), read = (f) => JSON.parse(readFileSync(f, "utf8"));
const qs = new Map(readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((q) => [q.id, q]));
const hit = (r) => { const e = Object.values(r.engines ?? r.results)[0]; return { at: e.at5 ? (e.rank ?? 0) + 1 : 0, top: e.top ?? [] }; };
const list = (f) => new Map((read(f).results ?? read(f).queries).map((r) => [r.id, hit(r)]));
const A = list(a), B = list(b), table = new Map(), rows = [];
for (const [id, q] of qs) {
  const x = A.get(id), y = B.get(id);
  if (!x || !y) continue;
  const fx = x.at >= 1 && x.at <= 5, fy = y.at >= 1 && y.at <= 5;
  for (const k of ["all", `kind ${q.variant}`, `slip ${q.slip}`, `country ${q.country}`]) {
    const t = table.get(k) ?? table.set(k, { n: 0, a1: 0, b1: 0, a: 0, b: 0, won: 0, lost: 0, empty: 0 }).get(k);
    t.n++; t.a1 += x.at === 1; t.b1 += y.at === 1; t.a += fx; t.b += fy; t.won += fy && !fx; t.lost += fx && !fy; t.empty += fx && !fy && !y.top.length;
  }
  if (fx && !fy) rows.push(`${q.variant} ${q.slip} '${q.params.q}' | ${q.right} | server ${x.at} | pack ${y.top.length} ${y.top[0]?.name ?? y.top[0]?.street ?? ""}`);
}
const pc = (v, n) => ((v / n) * 100).toFixed(1).padStart(5);
for (const [k, t] of [...table].sort()) console.log(`${k.padEnd(24)} n ${String(t.n).padStart(5)}  first ${pc(t.a1, t.n)} → ${pc(t.b1, t.n)}  first five ${pc(t.a, t.n)} → ${pc(t.b, t.n)}  won ${t.won} lost ${t.lost} (${t.empty} empty)`);
for (let i = 0; i < Math.min(rows.length, Number(lost ?? 0)); i++) console.log("  ", rows[Math.floor((i * rows.length) / Math.min(rows.length, Number(lost)))]);

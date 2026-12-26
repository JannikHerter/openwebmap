// exact.mjs old=<port> new=<port>: 100 or 400 changes from small roads, what the apps ask: answers, alternatives, time, CPU
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const at = Object.fromEntries(process.argv.slice(2).map((x) => x.split("="))), names = ["old", "new"];
const C = JSON.parse(readFileSync(new URL("c.txt", import.meta.url), "utf8").replace("const C = ", "").replace(";", ""));
let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const rad = Math.PI / 180;
const km = (a, b) => 12742 * Math.asin(Math.sqrt(Math.sin(((b[0]-a[0])*rad)/2)**2 + Math.cos(a[0]*rad)*Math.cos(b[0]*rad)*Math.sin(((b[1]-a[1])*rad)/2)**2));
const near = (p) => [+(p[0] + (rnd()-0.5)*0.3).toFixed(5), +(p[1] + (rnd()-0.5)*0.4).toFixed(5)];
const kinds = {};
const add = (kind, n, lo, hi, costing, alternates, time) => {
  kinds[kind] = [];
  while (kinds[kind].length < n) {
    const a = near(C[Math.floor(rnd()*C.length)]), b = near(C[Math.floor(rnd()*C.length)]), d = km(a, b);
    if (d < lo || d > hi) continue;
    kinds[kind].push({ locations: [a, b].map(([lat, lon]) => ({ lat, lon })), costing, ...(alternates ? { alternates } : {}),
      costing_options: { [costing]: { use_tolls: 0.5, use_highways: 0.5, use_ferry: 0.5, speed_types: ["freeflow","constrained","predicted","current"] } },
      directions_options: { units: "kilometers" }, ...(time ? { date_time: { type: 1, value: "2026-12-29T10:00" } } : {}) });
  }
};
add("car 500-1000 km, 2 alternatives", 240, 505, 995, "auto", 2, true);
add("car over 1000 km, 2 alternatives", 80, 1005, 2300, "auto", 2, true);
add("car below 500 km, 2 alternatives, now", 60, 20, 495, "auto", 2, true);
add("car below 500 km, 2 alternatives, no time", 60, 20, 495, "auto", 2, false);
add("car 300-1100 km, no alternatives", 200, 300, 1100, "auto", 0, true);
add("truck 300-1100 km, 2 alternatives", 131, 300, 1100, "truck", 2, true);
const ask = async (n, body) => {
  const s = performance.now(), j = await (await fetch(`http://127.0.0.1:${at[n]}/route`, { method: "POST", body: JSON.stringify(body) })).json();
  return { ms: performance.now() - s, r: j.trip ? [j.trip, ...(j.alternates ?? []).map((a) => a.trip)].map((t) => [t.summary.cost, t.summary.time, t.summary.length]) : null };
};
const cpu = (n) => +execFileSync("docker", ["exec", n, "cat", "/sys/fs/cgroup/cpu.stat"]).toString().match(/usage_usec (\d+)/)[1] / 1e6;
const q = (v, p) => [...v].sort((a, b) => a - b)[Math.floor(p * (v.length - 1))].toFixed(0);
const all = {};
for (const [kind, list] of Object.entries(kinds)) {
  const res = { old: [], new: [] }, used = { old: 1e9, new: 1e9 };
  for (let round = 0; round < 4; round++) for (const n of round % 2 ? names : [...names].reverse()) {
    const before = cpu(n);
    for (const [i, body] of list.entries()) { const a = await ask(n, body); if (round) a.ms = Math.min(a.ms, res[n][i].ms); else a.ms = 1e9; res[n][i] = a; } // (the first round only reads the files)
    if (round) used[n] = Math.min(used[n], cpu(n) - before);
  }
  all[kind] = { list, res };
  const both = list.map((_, i) => [res.old[i], res.new[i]]).filter(([a, b]) => a.r && b.r), gain = both.map(([a, b]) => b.r[0][0] / a.r[0][0] - 1), alts = (k) => both.reduce((s, x) => s + x[k].r.length - 1, 0);
  const cheaper = gain.filter((g) => g < -0.0001), dearer = gain.filter((g) => g > 0.0001);
  console.log(`\n### ${kind}: ${list.length} trips, ${both.length} with a way (lost: ${list.filter((_, i) => res.old[i].r && !res.new[i].r).length})\n\n| limit | median ms | 95 % | CPU s | alternatives |\n|---|---|---|---|---|`);
  names.forEach((n, k) => { const m = both.map((x) => x[k].ms); console.log(`| ${n === "old" ? 100 : 400} | ${q(m, .5)} | ${q(m, .95)} | ${used[n].toFixed(1)} | ${alts(k)} |`); });
  console.log(`\nFirst route cheaper: ${cheaper.length} (at most ${(100 * Math.min(0, ...cheaper)).toFixed(2)} %), by over 1 %: ${cheaper.filter((g) => g < -0.01).length}. Dearer: ${dearer.length} (at most ${(100 * Math.max(0, ...dearer)).toFixed(2)} %). Fewer alternatives: ${both.filter(([a, b]) => b.r.length < a.r.length).length}, more: ${both.filter(([a, b]) => b.r.length > a.r.length).length}`);
}
writeFileSync("runs.json", JSON.stringify(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.list.map((b, i) => ({ from: b.locations, old: v.res.old[i], new: v.res.new[i] }))]))));

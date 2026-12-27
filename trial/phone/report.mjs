// node report.mjs RESULT.json [OTHER.json …]: middle / 95 % / most
import { readFileSync } from "node:fs";
const all = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, "utf8")));
const p = (l, d = 0) => { const s = l.filter((v) => Number.isFinite(v)).sort((a, b) => a - b); return s.length ? [0.5, 0.95, 1].map((q) => s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(d)).join(" / ") : "-"; };
const row = (name, f) => { const v = all.map((r) => { try { return f(r); } catch { return "-"; } }); if (v.some((x) => x !== "-")) console.log(`| ${name} | ${v.join(" | ")} |`); };
console.log(`| | ${all.map((r) => r.where.replace(/Mozilla.*?\((.*?)\).*(Chrome\/\d+|Firefox\/\d+).*/, "$1 $2")).join(" | ")} |\n|---|${all.map(() => "---|").join("")}`);
row("compile the module, ms", (r) => p(r.start.map((x) => x.compile))); row("open the pack's root, ms", (r) => p(r.start.map((x) => x.instantiate + x.root), 1));
row("today's server over this network, ms", (r) => `${p(r.server)} (${r.network})`);
row("pasted question, CPU ms", (r) => p(r.pasted.map((x) => x.cold.cpu))); row("… over 100 ms", (r) => `${r.pasted.filter((x) => x.cold.cpu > 100).length} of ${r.pasted.length}`);
row("… the same once more, all in memory", (r) => p(r.pasted.map((x) => x.again.cpu)));
row("… longest piece without a pause", (r) => p(r.pasted.map((x) => x.cold.longest)));
row("… round trips", (r) => p(r.pasted.map((x) => x.cold.trips))); row("… kB", (r) => p(r.pasted.map((x) => x.cold.bytes / 1000)));
for (const net of ["fast", "again", "real", "slow"]) for (const k of [0, 1]) {
  const of = (r) => { if (!r[net]) throw 0; return r[net].map((x) => x[k]); }, name = `${net}, search ${k + 1}`;
  row(`${name}: last letter → list, ms`, (r) => p(of(r).map((x) => x.last))); row(`${name}: … near the map`, (r) => p(of(r).map((x) => x.near)));
  row(`${name}: each letter → list, ms`, (r) => p(of(r).flatMap((x) => x.each))); row(`${name}: … near the map`, (r) => p(of(r).flatMap((x) => x.eachNear)));
  row(`${name}: CPU a letter (4 questions), ms`, (r) => p(of(r).flatMap((x) => x.cpu)));
}
row("memory of the module after two searches, MB", (r) => p(r.fast.map((x) => x[1].memory / 1e6))); row("page hidden, seconds", (r) => `${r.hidden ?? "-"}, ${r.seconds?.toFixed(0) ?? "-"}`);
if (all.length > 1) for (const [i, r] of all.slice(1).entries()) {
  const a = [...(all[0].pasted ?? []).map((x) => x.cold.hash)], b = [...(r.pasted ?? []).map((x) => x.cold.hash)];
  console.log(`\npasted questions answered differently from the first column by column ${i + 2}: ${a.filter((h, j) => b[j] !== undefined && h !== b[j]).length} of ${Math.min(a.length, b.length)}`);
}

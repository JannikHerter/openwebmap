// Trial, not for main. cpu.mjs ask <out.json> <name=url=cgroup>… | report <in.json>: each route on every server in turns, one at a time,
// with Valhalla's own CPU time (its container's cgroup), page faults and wall time; pass 0 fills the page cache and doesn't count
import { readFileSync, writeFileSync } from "node:fs";
const [mode, file, ...servers] = process.argv.slice(2);
const PASSES = Number(process.env.PASSES ?? 5);
const src = readFileSync(new URL("./routes.mjs", import.meta.url), "utf8");
// the same places and pairs as the comparison of the routes
const cut = src.indexOf('if (mode === "record")');
const lists = new Function("process", "readFileSync", "writeFileSync", "fetch", `${src.slice(0, cut).replace(/^import .*$/gm, "")}; return { P, pairs, NEW, CAPITALS, key };`)({ argv: [] }, readFileSync, writeFileSync, fetch);
if (mode === "ask") {
  const { P, pairs, NEW, CAPITALS, key } = lists;
  const today = CAPITALS.filter(([, n]) => !["ankara", "istanbul"].includes(n[1]));
  const list = [...new Map([...pairs, ...NEW, ...today].filter(([c]) => c === "auto" || c === "bicycle").map((q) => [key(...q), q])).entries()];
  const S = servers.map((s) => { const [name, url, cg] = s.split("="); return { name, url, cg }; });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const used = ({ cg }) => { const c = readFileSync(`${cg}/cpu.stat`, "utf8"), m = readFileSync(`${cg}/memory.stat`, "utf8"); const g = (t, k) => Number(new RegExp(`^${k} (\\d+)`, "m").exec(t)[1]); return [g(c, "user_usec"), g(c, "system_usec"), g(m, "pgmajfault")]; };
  for (const s of S) { const a = used(s); await sleep(5000); const b = used(s); console.log(s.name, "idle: CPU ms in 5 s", (b[0] + b[1] - a[0] - a[1]) / 1000); }
  const got = {}; const t0 = Date.now();
  for (let pass = 0; pass < PASSES; pass++) {
    for (const [i, [name, [costing, n]]] of list.entries()) {
      for (const s of (i + pass) % 2 ? [...S].reverse() : S) {
        const a = used(s), t = performance.now();
        const r = await fetch(`${s.url}/route`, { method: "POST", signal: AbortSignal.timeout(400_000), body: JSON.stringify({ costing, locations: n.map((p) => ({ lat: P[p][0], lon: P[p][1] })) }) });
        const j = await r.json(), wall = performance.now() - t;
        await sleep(8); // (it frees the search's memory after the answer)
        const b = used(s);
        ((got[name] ??= {})[s.name] ??= []).push(j.trip ? [(b[0] - a[0]) / 1000, (b[1] - a[1]) / 1000, b[2] - a[2], wall, j.trip.summary.time] : null);
      }
    }
    console.log("pass", pass, "done after", Math.round((Date.now() - t0) / 1000), "s"); writeFileSync(file, JSON.stringify(got));
  }
} else {
  const got = JSON.parse(readFileSync(file, "utf8")); const [A, B] = Object.keys(Object.values(got)[0]);
  const q = (v, p) => { const s = [...v].sort((a, b) => a - b); const i = (s.length - 1) * p, l = Math.floor(i); return s[l] + (s[Math.min(l + 1, s.length - 1)] - s[l]) * (i - l); };
  const med = (v) => q(v, 0.5), pct = (r) => `${r >= 1 ? "+" : ""}${((r - 1) * 100).toFixed(1)} %`;
  const METRICS = { "CPU, search (user)": (x) => x[0], "CPU in all": (x) => x[0] + x[1], wall: (x) => x[3] };
  const out = []; const say = (s) => { console.log(s); out.push(s); };
  for (const c of ["auto", "bicycle"]) {
    const keys = Object.keys(got).filter((k) => k.startsWith(`${c} `) && [A, B].every((s) => got[k][s].every(Boolean)));
    const passes = got[keys[0]][A].length;
    say(`\n## ${c}: ${keys.length} routes, ${passes - 1} passes that count\n\n| | median ${A} | median ${B} | | 95 % ${A} | 95 % ${B} | | median of the routes' ratios | its 95 % range | ${A} against itself |\n|---|---|---|---|---|---|---|---|---|---|`);
    for (const [name, f] of Object.entries(METRICS)) {
      const val = (s, from = 1, step = 1) => keys.map((k) => med(got[k][s].filter((_, i) => i >= from && (i - from) % step === 0).map(f)));
      const [a, b] = [val(A), val(B)], ratio = a.map((x, i) => b[i] / x);
      const self = val(A, 1, 2), other = val(A, 2, 2);
      const boot = Array.from({ length: 1000 }, () => med(ratio.map(() => ratio[Math.floor(Math.random() * ratio.length)])));
      say(`| ${name} | ${med(a).toFixed(1)} ms | ${med(b).toFixed(1)} ms | ${pct(med(b) / med(a))} | ${q(a, 0.95).toFixed(1)} ms | ${q(b, 0.95).toFixed(1)} ms | ${pct(q(b, 0.95) / q(a, 0.95))} | ${pct(med(ratio))} | ${pct(q(boot, 0.025))} to ${pct(q(boot, 0.975))} | median ${pct(med(self) / med(other))}, 95 % ${pct(q(self, 0.95) / q(other, 0.95))}, ratios ${pct(med(self.map((x, i) => x / other[i])))} |`);
    }
    say(`\nPer pass, median CPU in all / major page faults in all / wall median:`);
    for (let i = 0; i < passes; i++) say(`- pass ${i}${i ? "" : " (doesn't count)"}: ${[A, B].map((s) => `${s} ${med(keys.map((k) => got[k][s][i][0] + got[k][s][i][1])).toFixed(1)} ms, ${keys.reduce((n, k) => n + got[k][s][i][2], 0)} faults, ${med(keys.map((k) => got[k][s][i][3])).toFixed(1)} ms`).join(" · ")}`);
    const f = METRICS["CPU in all"], r = keys.map((k) => { const v = (s) => med(got[k][s].slice(1).map(f)); return [k, v(A), v(B)]; }).sort((x, y) => y[2] - y[1] - (x[2] - x[1]));
    say(`\nMost more CPU: ${r.slice(0, 8).map(([k, x, y]) => `${k} ${x.toFixed(0)} → ${y.toFixed(0)}`).join("; ")}\nMost less: ${r.slice(-5).map(([k, x, y]) => `${k} ${x.toFixed(0)} → ${y.toFixed(0)}`).join("; ")}`);
  }
  writeFileSync("cpu.md", out.join("\n"));
}

// Which functions of the WASM module take the time: node profile.mjs FILE.cpuprofile [N]   (made by node --cpu-prof run.mjs …)
import { readFileSync } from "node:fs";
const p = JSON.parse(readFileSync(process.argv[2], "utf8")), n = Number(process.argv[3] ?? 25), byId = new Map(p.nodes.map((x) => [x.id, x])), self = new Map();
p.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + p.timeDeltas[i] / 1000));
const own = new Map(), all = new Map(), short = (s) => s.replace(/^_R\w*?owm_/, "owm_").replace(/(\d+)([a-z])/g, " $2");
const walk = (x, on) => { let t = self.get(x.id) ?? 0; const f = x.callFrame.functionName; own.set(f, (own.get(f) ?? 0) + t); const now = on.has(f) ? on : new Set([...on, f]); for (const c of x.children ?? []) t += walk(byId.get(c), now); if (!on.has(f)) all.set(f, (all.get(f) ?? 0) + t); return t; };
walk(p.nodes[0], new Set());
for (const [k, m] of [["own", own], ["with what it calls", all]]) { console.log(`== ${k}, ms`); for (const [f, t] of [...m].sort((a, b) => b[1] - a[1]).slice(0, n)) console.log(t.toFixed(0).padStart(6), short(f).slice(0, 110)); }

// Rates of both holdout sets together, by category and by country: node rates.mjs NAME [BASE]. NAME: NAME2-report.json and NAME3-report.json.
// The server's are in all2/all3-report.json. A star: worse than the server by more than chance (sign test on the queries that differ, p < 0.05).
import { readFileSync } from "node:fs"; import { dirname } from "node:path"; import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const load = (name, engine) => new Map([2, 3].flatMap((k) => JSON.parse(readFileSync(`${name}${k}-report.json`)).results.map((r) => [`${k}:${r.id}`, { ...r, r: r.engines[engine] }])));
const [name, base] = [process.argv[2], process.argv[3]], server = load(`${here}/all`, "server"), now = load(name, "pack"), before = base ? load(base, "pack") : undefined;
const p = (won, lost) => { const n = won + lost; let sum = 0, c = 1; for (let i = 0; i <= Math.min(won, lost); i++) { sum += c; c = (c * (n - i)) / (i + 1); } return Math.min(1, (2 * sum) / 2 ** n); };
const table = (key) => { const g = new Map();
  for (const [id, x] of now) { const s = server.get(id), k = key(x), e = g.get(k) ?? { n: 0, v: [0, 0, 0, 0, 0, 0], d: [0, 0, 0, 0] }; g.set(k, e); e.n++; const b = before?.get(id);
    [x.r.at1, x.r.at5, s.r.at1, s.r.at5, b?.r.at1 ?? 0, b?.r.at5 ?? 0].forEach((v, i) => { e.v[i] += v; });
    ["at1", "at5"].forEach((a, i) => { if (x.r[a] > s.r[a]) e.d[2 * i]++; if (x.r[a] < s.r[a]) e.d[2 * i + 1]++; }); }
  for (const [k, { n, v, d }] of [...g].sort()) { const f = (i) => ((100 * v[i]) / n).toFixed(1).padStart(5); const star = (w, l) => (l > w && p(w, l) < 0.05 ? "*" : " ");
    console.log(`${k.padEnd(14)}${String(n).padStart(5)} | pack ${f(0)}${star(d[0], d[1])} ${f(1)}${star(d[2], d[3])} | server ${f(2)} ${f(3)} | first five: won ${d[2]}, lost ${d[3]}${before ? ` | pack before ${f(4)} ${f(5)}` : ""}`); } };
table((x) => x.category); console.log(); table((x) => x.country ?? "?"); console.log(); table(() => "all");

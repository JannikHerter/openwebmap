// node two.mjs <n> <tool> <files> <tool> <files>: the same trips from two engines, each with its own files (QUESTIONS=<jsonl of {from,to}>)
import { spawn } from "node:child_process"; import { readFileSync } from "node:fs";
const [n, t1, f1, t2, f2] = process.argv.slice(2); const box = JSON.parse(readFileSync(`${f1}/manifest.json`)).box;
let seed = 11; const r = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const p = () => [box[0] + 0.05 + r() * (box[2] - box[0] - 0.1), box[1] + 0.05 + r() * (box[3] - box[1] - 0.1)];
const asked = process.env.QUESTIONS ? readFileSync(process.env.QUESTIONS, "utf8").trim().split("\n").map(JSON.parse).slice(0, +n)
  : Array.from({ length: +n }, (_, i) => { const from = p(); const d = [0.02, 0.1, 3][i % 3]; return { from, to: d > 1 ? p() : [from[0] + (r() - 0.5) * d, from[1] + (r() - 0.5) * d * 0.7] }; });
const ask = (t, f) => new Promise((ok) => { const c = spawn(t, [f, "--stdin"], { stdio: ["pipe", "pipe", "inherit"] }); let o = ""; c.stdout.on("data", (x) => (o += x)); c.on("close", () => ok(o.trim().split("\n").map(JSON.parse))); c.stdin.end(asked.map((q) => JSON.stringify(q)).join("\n")); });
const [a, b] = await Promise.all([ask(t1, f1), ask(t2, f2)]);
const c = { same: 0, sameCost: 0, noRoute: 0, dearer: 0, cheaper: 0, damaged: 0, onlyOne: 0 };
asked.forEach((q, i) => { const [x, y] = [a[i], b[i]]; if (!("route" in x) || !("route" in y)) return c.damaged++;
  if (!x.route || !y.route) return x.route || y.route ? (c.onlyOne++, console.log(JSON.stringify(q))) : c.noRoute++;
  if (JSON.stringify(x.route) === JSON.stringify(y.route)) return c.same++; const d = y.route.cost - x.route.cost;
  if (Math.abs(d) < 0.0005) return c.sameCost++; d > 0 ? c.dearer++ : c.cheaper++; console.log(JSON.stringify(q), x.route.cost, y.route.cost); });
console.log(JSON.stringify(c));

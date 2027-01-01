// one line for each typing-*.txt: middle and 95 % of round trips, kB, ms: sweep.mjs FILES
import { readFileSync } from "node:fs";
for (const f of process.argv.slice(2)) {
  const L = readFileSync(f, "utf8").split("\n");
  const of = (h, k) => { const i = L.findIndex((l) => l.startsWith(h)); const m = L.slice(i, i + 8).find((l) => l.trim().startsWith(k)).match(/p50\s+([\d.]+)\s+p95\s+([\d.]+)/); return `${Math.round(m[1])}/${Math.round(m[2])}`; };
  console.log(f.slice(6, -4).replaceAll("_", " ").padEnd(26), ["first letter", "each further letter (", "pasted"].map((h) => `${h.split(" ")[0]} ${["round trips", "kB", "CPU ms"].map((k) => of(h, k)).join(" ")}`).join(" | "));
}

// Sums up runs of the browser measurement: node times.mjs NAME… (log/NAME-*.jsonl; of several runs the lowest per question)
import { readdirSync, readFileSync } from "node:fs";
const dir = new URL("log/", import.meta.url).pathname;
const at = (list, p) => list.length ? list.toSorted((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] : "–";
// each letter: until the answer for its text or for a longer one was there
for (const name of process.argv.slice(2)) {
  const files = readdirSync(dir).filter((f) => new RegExp(`^${name}-\\d+\\.jsonl$`).test(f));
  const best = {}; let errors = 0, none = 0;
  for (const f of files) for (const l of readFileSync(dir + f, "utf8").trim().split("\n").map((l) => JSON.parse(l))) {
    if (l.error) { errors++; continue; }
    for (const k of ["one", "two"]) {
      const key = `${l.n}/${k}/${l.mode}`, s = l[k];
      if (s.last === null) { none++; continue; }
      const b = (best[key] ??= { last: Infinity, first: Infinity, empty: Infinity, typed: s.typed, each: [], answer: s.answer });
      b.last = Math.min(b.last, s.last); b.first = Math.min(b.first, s.first ?? Infinity); b.empty = Math.min(b.empty, s.empty);
      s.each.forEach((e, i) => { if (e && (!b.each[i] || e[0] < b.each[i][0])) b.each[i] = e; });
    }
  }
  console.log(`${name}: ${files.length} runs, ${errors} errors, ${none} without an answer`);
  let same = 0, all = 0;
  for (const [key, b] of Object.entries(best)) if (key.endsWith("device")) { const o = best[key.replace("device", "server")]; if (o) { all++; same += o.answer === b.answer; } }
  for (const mode of ["server", "device"]) for (const k of ["one", "two"]) {
    const l = Object.entries(best).filter(([key]) => key.endsWith(`/${k}/${mode}`)).map((e) => e[1]);
    const last = l.map((b) => b.last), first = l.map((b) => b.first).filter(Number.isFinite), each = l.flatMap((b) => b.each).filter(Boolean), sum = (k) => l.reduce((n, b) => n + b[k], 0);
    console.log(`  ${mode} ${k === "one" ? "first search " : "second search"} n ${l.length}: last letter ${at(last, 0.5)} / ${at(last, 0.95)} ms (max ${at(last, 1)}); first list ${at(first, 0.5)} / ${at(first, 0.95)}; each letter ${at(each.map((e) => e[0]), 0.5)} / ${at(each.map((e) => e[0]), 0.95)}, ${Math.round(each.filter((e) => e[1]).length / each.length * 100)} % before the next key; list empty ${Math.round(sum("empty") / sum("typed") * 100)} % of the typing`);
  }
  console.log(`  the same first answers: ${same} of ${all}`);
}

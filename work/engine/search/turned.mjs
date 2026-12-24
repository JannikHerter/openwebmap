// Questions that a newer report of slips.sh lost and an older one had: turned.mjs QUERIES.jsonl OLD.json NEW.json [OUT.jsonl]
import { readFileSync, writeFileSync } from "node:fs";
const [q, a, b, out] = process.argv.slice(2), list = (f) => { const r = JSON.parse(readFileSync(f, "utf8")); return new Map((r.results ?? r.queries).map((x) => [x.id, Object.values(x.engines ?? x.results)[0]])); };
const A = list(a), B = list(b), five = (e) => e?.at5, lost = [], won = [];
for (const l of readFileSync(q, "utf8").trim().split("\n")) { const x = JSON.parse(l); if (five(A.get(x.id)) && !five(B.get(x.id))) lost.push(l); if (!five(A.get(x.id)) && five(B.get(x.id))) won.push(l); }
for (const [n, k] of [["lost", lost], ["won", won]]) { console.log(n, k.length); for (const l of k) { const x = JSON.parse(l); console.log("  ", x.variant, `'${x.params.q}'`, "|", x.right, x.country); } }
if (out) writeFileSync(out, `${lost.join("\n")}\n`);

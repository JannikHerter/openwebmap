// Streets that don't exist: one word of a street's name of two words or more is replaced by an invented one.
// invented.mjs URL_BASE URL_NEW [N]: how often a house of another street comes first where the base finds no house.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const S = dirname(fileURLToPath(import.meta.url)), [, , base, now, N = "300"] = process.argv;
const qs = readFileSync(`${S}/holdout23.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.category === "address");
const ask = async (url, params) => (await (await fetch(`${url}/api?${new URLSearchParams(params)}`)).json()).features.map((f) => f.properties);
const show = (p) => p ? [p.name ?? p.street, p.housenumber, p.city].filter(Boolean).join(" ") : "-";
for (const order of ["as typed", "number first"]) {
  let n = 0, wrong = 0, any = 0;
  for (const x of qs) {
    if (n >= +N) break;
    const hit = x.params.q.match(/^(.*?)[\s,]+(\d+\p{L}?)\b(.*)$/u);
    if (!hit) continue;
    const words = hit[1].split(/([\s-]+)/), long = words.map((w, i) => [w, i]).filter(([w]) => /^\p{L}{4,}$/u.test(w));
    if (long.length < 1 || words.length < 3) continue;
    const at = (long.length > 1 && /^(rue|stra|oude|avenue|chem|route|place)/i.test(long[0][0]) ? long[1] : long[0])[1];
    words[at] = "Quoxelbrink";
    const q = order === "as typed" ? `${words.join("")} ${hit[2]}${hit[3]}` : `${hit[2]} ${words.join("")}${hit[3]}`;
    const a = await ask(base, { ...x.params, q });
    if (a.some((p) => p.housenumber)) continue;
    const b = await ask(now, { ...x.params, q });
    n++;
    if (b.some((p) => p.housenumber)) any++;
    if (b[0]?.housenumber) { if (wrong++ < 6) console.log(`   ${q}: ${show(a[0])} -> ${show(b[0])}`); }
  }
  console.log(`invented street, ${order}: n ${n}, a house first ${wrong}, a house anywhere ${any}`);
}

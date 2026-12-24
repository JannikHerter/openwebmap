// Correctly typed addresses whose number OSM lacks: the typo search must not put a house of another street first.
// raised.mjs URL_BASE URL_NEW [N]. The number of a holdout address goes up until the base finds no house.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const S = dirname(fileURLToPath(import.meta.url)), [, , base, now, N = "400"] = process.argv;
const qs = readFileSync(`${S}/holdout23.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.category === "address");
const ask = async (url, params) => (await (await fetch(`${url}/api?${new URLSearchParams(params)}`)).json()).features.map((f) => f.properties);
const show = (p) => p ? [p.name ?? p.street, p.housenumber, p.city].filter(Boolean).join(" ") : "-";
let n = 0, house = 0, moved = 0;
const step = Math.max(1, Math.floor(qs.length / +N));
for (let i = 0; i < qs.length; i += step) {
  const { q, ...rest } = qs[i].params, num = q.match(/(?<![\d\p{L}])\d{1,3}(?![\d\p{L}])/u);
  if (!num) continue;
  for (let k = 1; k <= 6; k++) {
    const params = { ...rest, q: q.replace(num[0], String(+num[0] + 20 * k + k)) };
    const a = await ask(base, params);
    if (a.some((p) => p.housenumber)) continue;
    const b = await ask(now, params);
    n++;
    if (b.some((p) => p.housenumber)) house++;
    if (show(a[0]) !== show(b[0])) { moved++; console.log(`${params.q}: ${show(a[0])} -> ${show(b[0])}`); }
    break;
  }
}
console.log(`n ${n}, a house somewhere in the answer ${house}, first answer changed ${moved}`);
for (const q of ["Neue Straße 22 Querfurt", "Spaaklaan 35 Vlijmen", "Goldkoppel 9 Hamburg", "Brucknerstraße 53 Duisburg", "Strase des 17. Juni Berln", "Terminal 2 Münchn", "Pier 7 Hambrg", "B 96 Berln", "A 7 Hambrg", "U 2 Berln", "Q7 24 Manheim", "Hautpstraße 12 Berlin", "Pfarrtsraße 19 Mariapfarr", "Violierstraat 80 Bruggge"]) {
  const [a, b] = [await ask(base, { q }), await ask(now, { q })];
  console.log(`${q}\n   before: ${a.slice(0, 4).map(show).join(" | ")}\n   after:  ${b.slice(0, 4).map(show).join(" | ")}`);
}

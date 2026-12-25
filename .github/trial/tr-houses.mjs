// node run.mjs <queries> <out> name=url …: right = same house number in the same street (its number) within 300 m of the truth; "text" = same number, street and city anywhere
import { readFileSync, writeFileSync } from "node:fs";
const [q, out, ...servers] = process.argv.slice(2);
const qs = readFileSync(q, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const dist = (a, b) => 111195 * Math.hypot(a[1] - b[1], (a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180));
const nn = (s) => (s ?? "").toLowerCase().replace(/\s/g, ""); const num = (s) => (/^\d+([-/]\w+)?/.exec(s ?? "")?.[0] ?? nn(s)).toLowerCase();
const all = {};
for (const s of servers) { const [name, url] = s.split("="); const res = (all[name] = []); let i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (i < qs.length) { const k = i++, x = qs[k];
    const u = new URL("/api", url); u.searchParams.set("q", x.text); u.searchParams.set("limit", "5"); u.searchParams.set("lang", "default");
    if (x.near) { u.searchParams.set("lon", x.near[0]); u.searchParams.set("lat", x.near[1]); u.searchParams.set("zoom", "14"); }
    const f = (await (await fetch(u)).json()).features ?? [];
    const p = (y) => y.properties, st = (y) => p(y).street ?? p(y).name;
    const right = (y) => (x.hn ? nn(p(y).housenumber) === nn(x.hn) && dist(y.geometry.coordinates, x.at) < 300 : num(st(y)) === num(x.street) && dist(y.geometry.coordinates, x.at) < 1500);
    const text = (y) => num(st(y)) === num(x.street) && (!x.hn || nn(p(y).housenumber) === nn(x.hn)) && (p(y).city === x.city || p(y).county === x.city);
    res[k] = { rank: f.findIndex(right) + 1, text: f.findIndex((y) => right(y) || text(y)) + 1, first: f[0] && [p(f[0]).name, p(f[0]).street, p(f[0]).housenumber, p(f[0]).district, p(f[0]).city].filter(Boolean).join(" | ") }; } })); }
const t = {}; for (const name in all) all[name].forEach((r, i) => { const k = `${qs[i].kind}, ${qs[i].way}`; const c = ((t[k] ??= { n: 0 })[name] ??= [0, 0, 0]); t[k].n += name === Object.keys(all)[0]; c[0] += r.rank === 1; c[1] += r.text === 1; c[2] += r.text > 0; });
console.log("query kind".padEnd(26), "n".padStart(4), ...Object.keys(all).map((n) => `${n}: house/address first, in five`.padStart(42)));
for (const k in t) console.log(k.padEnd(26), String(t[k].n).padStart(4), ...Object.keys(all).map((n) => t[k][n].map((v) => ((100 * v) / t[k].n).toFixed(1).padStart(7)).join("").padStart(42)));
writeFileSync(out, JSON.stringify(qs.map((x, i) => ({ ...x, r: Object.fromEntries(Object.keys(all).map((n) => [n, all[n][i]])) }))));

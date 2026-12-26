// The pack against today's server on the same data: fair.mjs SERVER PACK SEED SPOTS
// Real places at random spots of Europe are searched for as people do, in the country's language and in another one.
// The right answer is the very place the question was made from: its OSM id, or what `same` calls the same thing (counted
// apart). Lost: the server has it first (or in its first five) and the pack doesn't. Won: the other way round.
import { writeFileSync } from "node:fs";
const [server, pack, seed0, spots] = process.argv.slice(2);
const [W, S, E, N] = [-24, 34.5, 45, 70];
let seed = +seed0;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ask = async (base, path) => { for (let i = 0; i < 3; i++) try { const r = await fetch(base + path); if (r.ok) return (await r.json()).features ?? []; if (r.status < 500) return null; } catch {} return null; };
const url = (path, p) => `${path}?${new URLSearchParams(p)}`;
const pool = async (n, items, f) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await f(items[k], k); } })); };
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.3 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 111.3);
const low = (s) => `${s ?? ""}`.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
const id = (f) => (f.properties.osm_id ? `${f.properties.osm_type}${f.properties.osm_id}` : "");
const isTown = (p) => p.osm_key === "place" && p.type !== "house" || p.osm_key === "boundary";
/** "id": the very same object. "alike": drawn twice in OSM (a node and an area), or the same address or street. */
export const same = (f, w) => {
  if (id(f) && id(f) === id(w)) return "id";
  const [a, b, d] = [f.properties, w.properties, km(f.geometry.coordinates, w.geometry.coordinates)];
  if (w.as === "address") return a.housenumber && a.street && b.housenumber && b.street && low(a.housenumber) === low(b.housenumber) && low(a.street) === low(b.street) && d < 0.15 ? "alike" : "";
  if (!a.name || low(a.name) !== low(b.name)) return "";
  if (w.as === "street") return a.type === "street" && d < 2 ? "alike" : "";
  if (w.as === "town") return isTown(a) && d < 5 ? "alike" : "";
  return a.osm_key === b.osm_key && a.osm_value === b.osm_value && d < 0.1 ? "alike" : "";
};
/** What an answer is, to compare two answers with each other. */
const whatIs = ({ properties: p }) => (p.type === "street" ? "street" : isTown(p) ? "town" : p.name ? "place" : "address");
const own = { de: "de", at: "de", ch: "de", li: "de", lu: "fr", fr: "fr", mc: "fr", be: "nl", nl: "nl", gb: "en", ie: "en", mt: "en", gi: "en", im: "en", je: "en", gg: "en", es: "es", ad: "ca", pt: "pt", it: "it", sm: "it", va: "it", pl: "pl", cz: "cs", sk: "sk", si: "sl", hr: "hr", ba: "bs", rs: "sr", me: "sr", mk: "mk", al: "sq", xk: "sq", gr: "el", cy: "el", bg: "bg", ro: "ro", md: "ro", hu: "hu", dk: "da", fo: "fo", se: "sv", ax: "sv", no: "nb", fi: "fi", ee: "et", lv: "lv", lt: "lt", ua: "uk", by: "be", is: "is" };
const others = ["en", "de", "fr", "nl"];
// (two letters that differ, as near to the middle as possible)
const swap = (w) => {
  const c = [...w], m = Math.floor(c.length / 2) - 1, pairs = c.slice(1).map((_, i) => i).filter((i) => low(c[i]) !== low(c[i + 1]));
  if (!pairs.length) return c.slice(1).join("");
  const k = pairs.reduce((a, b) => (Math.abs(b - m) < Math.abs(a - m) ? b : a));
  [c[k], c[k + 1]] = [c[k + 1], c[k]]; return c.join("");
};
const drop = (w) => { const c = [...w]; c.splice(Math.ceil(c.length / 3), 1); return c.join(""); };

const most = Math.ceil(+spots / 48) * 3, per = {}, seen = new Set(), questions = [];
const drawn = Array.from({ length: +spots * 6 }, () => [(W + rnd() * (E - W)).toFixed(4), (S + rnd() * (N - S)).toFixed(4), rnd()]);
const around = [];
await pool(4, drawn, async ([lon, lat], i) => {
  const cc = (await ask(server, url("/reverse", { lon, lat, radius: 5, limit: 1 })))?.[0]?.properties.countrycode?.toLowerCase();
  around[i] = cc && { cc };
});
const taken = [];
for (const [i, a] of around.entries()) if (a && (per[a.cc] ?? 0) < most) { per[a.cc] = (per[a.cc] ?? 0) + 1; taken.push([i, a.cc]); }
const of = [];
await pool(4, taken, async ([i, cc], n) => {
  const [lon, lat, r] = drawn[i], home = own[cc] ?? "en", rest = others.filter((l) => l !== home);
  of[n] = [];
  for (const [k, lang] of [home, rest[Math.floor(r * rest.length)]].entries()) {
    const near = (p) => ask(server, url("/reverse", { lon, lat, lang, ...p }));
    const [all, towns] = [(await near({ radius: 5, limit: 50 })) ?? [], (await near({ radius: 20, limit: 1, layer: "city" })) ?? []];
    // (the other language: another place)
    of[n].push({ cc, lang, lon: +lon, lat: +lat, all: k ? all.reverse() : all, town: towns[0] });
  }
});
for (const { cc, lang, lon, lat, all, town } of of.flat()) {
  const here = { lon: (lon + 0.05).toFixed(3), lat: (lat + 0.03).toFixed(3), zoom: 12 };
  const add = (kind, q, want, as, o) => questions.push({ cc, lang, kind, q, want: { ...want, as }, path: url("/api", { q, lang, limit: 8, ...o }) });
  const pick = (f) => { const w = all.find((x) => id(x) && !seen.has(id(x)) && f(x.properties)); if (w) seen.add(id(w)); return w; };
  const place = pick((p) => p.name && p.type !== "street" && !isTown(p) && (p.city ?? p.locality));
  if (place) {
    const p = place.properties, t = p.city ?? p.locality;
    add("name near the map", p.name, place, "place", here); add("name + town", `${p.name}, ${t}`, place, "place");
    if ([...p.name].length > 4) { add("name + town, typo", `${swap(p.name)} ${t}`, place, "place"); add("name near the map, typo", drop(p.name), place, "place", here); add("half a name near the map", [...p.name].slice(0, Math.ceil([...p.name].length * 0.6)).join(""), place, "place", here); }
  }
  const house = pick((p) => p.housenumber && p.street && (p.city ?? p.postcode));
  if (house) {
    const p = house.properties, t = p.city ?? p.postcode;
    add("address", `${p.street} ${p.housenumber}, ${t}`, house, "address"); add("number first", `${p.housenumber} ${p.street} ${t}`, house, "address"); add("address, typo", `${swap(p.street)} ${p.housenumber} ${t}`, house, "address");
    if (p.postcode && p.city) add("address with postcode", `${p.street} ${p.housenumber}, ${p.postcode} ${p.city}`, house, "address");
    add("address near the map", `${p.street} ${p.housenumber}`, house, "address", here);
  }
  const street = pick((p) => p.type === "street" && p.name && p.city);
  if (street) { const p = street.properties; add("street + town", `${p.name} ${p.city}`, street, "street"); add("street near the map", p.name, street, "street", here); }
  if (town?.properties.name && id(town) && !seen.has(id(town) + lang)) { seen.add(id(town) + lang); const n = town.properties.name; add("a town from far away", n, town, "town", { lon: 10, lat: 50, zoom: 5 }); if ([...n].length > 5) add("a town, typo", swap(n), town, "town", { lon: 10, lat: 50, zoom: 5 }); }
}
// (every kind of place around a spot: is the answer the same?)
const tags = ["amenity:pharmacy", "shop:supermarket", "emergency:defibrillator", "office:lawyer", "landuse:cemetery", "waterway:waterfall", "man_made:lighthouse", "healthcare:doctor", "tourism:hotel", "railway:station", "natural:peak", "historic:castle"];
const nearby = of.filter(Boolean).flatMap(([a], n) => [0, 1].map((k) => { const tag = tags[(n * 2 + k) % tags.length]; return { cc: a.cc, tag, path: url("/reverse", { lon: a.lon, lat: a.lat, radius: 25, limit: 10, osm_tag: tag, lang: "en" }) }; }));

const at = (list, w) => { const i = (list ?? []).slice(0, 5).findIndex((f) => same(f, w)); return i < 0 ? 9 : i; };
const failed = [];
await pool(4, questions, async (q) => {
  const [a, b] = await Promise.all([ask(server, q.path), ask(pack, q.path)]);
  if (!a || !b) { failed.push({ q: q.path, by: a ? "pack" : "server" }); }
  q.s = at(a, q.want); q.p = at(b, q.want);
  q.by = q.p < 9 ? same(b[q.p], q.want) : "";
  const five = (a ?? []).slice(0, 5), theirs = (b ?? []).slice(0, 5);
  const like = (g, f) => !!same(g, { ...f, as: whatIs(f) });
  q.empty = !five.length; q.more = q.empty && theirs.length > 0;
  q.first = !q.empty && theirs.length > 0 && like(theirs[0], five[0]);
  q.of5 = q.empty ? 0 : five.filter((f) => theirs.some((g) => like(g, f))).length / five.length;
  const say = (l) => (l ?? []).slice(0, 5).map((f) => `${id(f)} ${f.properties.name ?? `${f.properties.street} ${f.properties.housenumber}`}, ${f.properties.city ?? ""}`);
  if (q.s < 9 && q.p > q.s) q.said = [say(a), say(b)];
});
await pool(4, nearby, async (q) => {
  const [a, b] = await Promise.all([ask(server, q.path), ask(pack, q.path)]);
  if (!a || !b) { failed.push({ q: q.path, by: a ? "pack" : "server" }); return; }
  const ids = (l) => l.map((f) => id(f) || f.properties.extra?.["overture:id"]);
  q.n = a.length; const mine = new Set(ids(b)); q.found = ids(a).filter((i) => mine.has(i)).length;
});
const pct = (a, n) => (n ? ((a * 100) / n).toFixed(1) : "–");
const table = (title, key, list = questions) => {
  const groups = new Map(); for (const q of list) groups.set(key(q), [...(groups.get(key(q)) ?? []), q]);
  console.log(`\n### ${title}\n\n| | questions | right first: server | pack | won / lost | in the first five: server | pack | won / lost | the server's first is the pack's first | of the server's first five |\n|---|---|---|---|---|---|---|---|---|---|`);
  for (const [k, l] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    const c = (f) => l.filter(f).length, full = l.length - c((q) => q.empty);
    console.log(`| ${k} | ${l.length} | ${pct(c((q) => q.s === 0), l.length)} | ${pct(c((q) => q.p === 0), l.length)} | ${c((q) => q.p === 0 && q.s > 0)} / ${c((q) => q.s === 0 && q.p > 0)} | ${pct(c((q) => q.s < 9), l.length)} | ${pct(c((q) => q.p < 9), l.length)} | ${c((q) => q.p < 9 && q.s === 9)} / ${c((q) => q.s < 9 && q.p === 9)} | ${pct(c((q) => q.first), full)} | ${pct(l.reduce((s, q) => s + q.of5, 0), full)} |`);
  }
};
const home = (q) => q.lang === (own[q.cc] ?? "en"), typo = (q) => q.kind.includes("typo");
console.log(`seed ${seed0}, ${questions.length} questions, ${taken.length} spots, ${Object.keys(per).length} countries, failed: ${failed.length}`);
console.log(`the server has no answer: ${questions.filter((q) => q.empty).length} (left out where both answers are compared), the pack has one for ${questions.filter((q) => q.more).length} of them`);
console.log(`the pack's right answers: ${questions.filter((q) => q.by === "id").length} by id, ${questions.filter((q) => q.by === "alike").length} alike`);
table("All", () => "all"); table("With and without typos", (q) => (typo(q) ? "with a typo" : "typed right")); table("Kind of question", (q) => q.kind);
table("Language", (q) => (home(q) ? "the country's own" : q.lang)); table("Country", (q) => q.cc); table("Country, typed right", (q) => q.cc, questions.filter((q) => !typo(q)));
console.log("\n### Kinds of places around a spot (25 km, the nearest 10)\n\n| | asked | the server's places | of them in the pack's answer |\n|---|---|---|---|");
for (const t of tags) { const l = nearby.filter((q) => q.tag === t && q.n >= 0), n = l.reduce((s, q) => s + q.n, 0); console.log(`| ${t} | ${l.length} | ${n} | ${pct(l.reduce((s, q) => s + q.found, 0), n)} % |`); }
writeFileSync("fair.json", JSON.stringify({ failed, nearby, questions }));

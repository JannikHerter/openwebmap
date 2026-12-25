// Trial, not for main. check-search.mjs <url>: towns, addresses, postcodes of 48 countries, border peaks, duplicates on borders
import { writeFileSync } from "node:fs";
import { countryAt } from "../../packages/shared/src/countries.ts";
const url = process.argv[2];
const out = []; const say = (s) => { console.log(s); out.push(s); };
const rad = Math.PI / 180;
const dist = (a, b) => 12742e3 * Math.asin(Math.sqrt(Math.sin((b[1] - a[1]) * rad / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin((b[0] - a[0]) * rad / 2) ** 2));
let calls = 0; const times = [];
async function get(path, params) {
  const t = performance.now(); calls++;
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${url}${path}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(30_000) });
      const j = await r.json(); times.push(performance.now() - t);
      return j.features ?? [];
    } catch (e) { if (i === 2) throw e; }
  }
}
const c = (f) => f.geometry.coordinates, p = (f) => f.properties;
const pool = async (items, fn, n = 6) => { const res = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; res[k] = await fn(items[k], k); } })); return res; };
const CAPITALS = { de: ["Berlin", 13.405, 52.52], nl: ["Amsterdam", 4.9, 52.37], be: ["Bruxelles", 4.35, 50.85], lu: ["Luxembourg", 6.13, 49.61], at: ["Wien", 16.37, 48.21], ch: ["Bern", 7.45, 46.95], li: ["Vaduz", 9.52, 47.14], fr: ["Paris", 2.35, 48.86], mc: ["Monaco", 7.42, 43.735], dk: ["København", 12.57, 55.68], cz: ["Praha", 14.42, 50.08], si: ["Ljubljana", 14.51, 46.05], ad: ["Andorra la Vella", 1.52, 42.507], al: ["Tiranë", 19.82, 41.33], ba: ["Sarajevo", 18.41, 43.86], bg: ["Sofia", 23.32, 42.7], cy: ["Nicosia", 33.36, 35.17], ee: ["Tallinn", 24.75, 59.44], es: ["Madrid", -3.7, 40.42], fi: ["Helsinki", 24.94, 60.17], fo: ["Tórshavn", -6.77, 62.01], gb: ["London", -0.13, 51.51], gg: ["Saint Peter Port", -2.54, 49.46], gi: ["Gibraltar", -5.35, 36.14], gr: ["Αθήνα", 23.73, 37.98], hr: ["Zagreb", 15.98, 45.81], hu: ["Budapest", 19.04, 47.5], ie: ["Dublin", -6.26, 53.35], im: ["Douglas", -4.48, 54.15], is: ["Reykjavík", -21.94, 64.15], it: ["Roma", 12.48, 41.89], je: ["Saint Helier", -2.1, 49.185], lt: ["Vilnius", 25.28, 54.69], lv: ["Rīga", 24.11, 56.95], md: ["Chișinău", 28.86, 47.01], me: ["Podgorica", 19.26, 42.44], mk: ["Скопје", 21.43, 42], mt: ["Valletta", 14.51, 35.9], no: ["Oslo", 10.75, 59.91], pl: ["Warszawa", 21.01, 52.23], pt: ["Lisboa", -9.14, 38.71], ro: ["București", 26.1, 44.43], rs: ["Београд", 20.46, 44.82], se: ["Stockholm", 18.07, 59.33], sk: ["Bratislava", 17.11, 48.14], sm: ["San Marino", 12.45, 43.936], va: ["Città del Vaticano", 12.453, 41.903], xk: ["Prishtinë", 21.17, 42.66], tr: ["Ankara", 32.86, 39.93] };
const FAR = { lon: 9, lat: 50, zoom: 5, location_bias_scale: 0.3, lang: "de", limit: 8 };

say("## Capitals, typed with the map on Germany (first hit within 25 km)\n");
let ok = 0; const missed = [];
for (const [cc, [q, lon, lat]] of Object.entries(CAPITALS)) {
  const r = await get("/api", { q, ...FAR });
  const rank = r.findIndex((f) => dist(c(f), [lon, lat]) < 25_000) + 1;
  if (rank === 1) ok++; else missed.push(`${cc} ${q}: ${rank || "not found"}${r[0] ? `, first: ${p(r[0]).name} (${p(r[0]).countrycode})` : ""}`);
}
say(`${ok} of ${Object.keys(CAPITALS).length} first. ${missed.map((m) => `\n- ${m}`).join("")}`);

say("\n## Türkiye: towns and places, typed with the map on Germany (first hit within 25 km)\n");
for (const [q, lon, lat] of [["İstanbul", 28.96, 41.01], ["Istanbul", 28.96, 41.01], ["izmir", 27.14, 38.42], ["Antalya", 30.7, 36.89], ["Şanlıurfa", 38.79, 37.16], ["Sanliurfa", 38.79, 37.16], ["Diyarbakır", 40.23, 37.91], ["Eskişehir", 30.52, 39.78], ["Trabzon", 39.72, 41], ["Çeşme", 26.3, 38.32], ["Cesme", 26.3, 38.32], ["Bodrum", 27.43, 37.03], ["Göreme", 34.83, 38.64], ["Pamukkale", 29.12, 37.92], ["Ayasofya", 28.98, 41.008], ["Hagia Sophia", 28.98, 41.008], ["Topkapı Sarayı", 28.984, 41.012], ["Taksim Meydanı", 28.985, 41.037], ["Anıtkabir", 32.837, 39.925], ["İstanbul Havalimanı", 28.74, 41.26], ["Van", 43.38, 38.49], ["34000 İstanbul", 28.96, 41.01], ["Ağrı Dağı", 44.3, 39.7]]) {
  const r = await get("/api", { q, ...FAR }); const rank = r.findIndex((f) => dist(c(f), [lon, lat]) < 25_000) + 1;
  say(`- ${q}: ${rank || "**not found**"}${r[0] ? `, first: ${p(r[0]).name} (${p(r[0]).countrycode}, ${p(r[0]).osm_value})` : ""}`);
}

// addresses there are, by /reverse around random points, asked again as somebody types them
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
say("\n## Addresses and postcodes, 25 random ones a country (first hit within 200 m; postcode + town within 15 km)\n\n| | addresses found by a random point | address first | in the first 5 | postcode + town first |\n|---|---|---|---|---|");
const sum = [0, 0, 0, 0, 0], misses = [];
for (const [cc, [, lon, lat]] of Object.entries(CAPITALS)) {
  const small = ["li", "mc", "ad", "gg", "je", "gi", "im", "sm", "va", "mt", "lu"].includes(cc);
  const want = cc === "tr" ? 8 : 1, pts = [];
  for (let i = 0; i < 4000 * want && pts.length < 40 * want; i++) { const s = small ? 0.15 : cc === "tr" ? 4 : 2.5, q = [lon + (rnd() * 2 - 1) * s * 1.5, lat + (rnd() * 2 - 1) * s]; if (countryAt(q) === cc) pts.push(q); }
  if (!pts.length) pts.push([lon, lat]);
  const found = (await pool(pts, (q) => get("/reverse", { lon: q[0], lat: q[1], radius: 10, limit: 40, lang: "default" }))).map((r) => r.find((f) => p(f).housenumber && p(f).street && p(f).countrycode?.toLowerCase() === cc)).filter(Boolean).slice(0, 25 * want);
  const res = await pool(found, async (f) => {
    const a = p(f), town = a.city ?? a.name ?? "", q = `${a.street} ${a.housenumber}, ${a.postcode ?? ""} ${town}`.replace(/\s+/g, " ").trim();
    const r = await get("/api", { q, ...FAR });
    const rank = r.findIndex((x) => dist(c(x), c(f)) < 200) + 1;
    if (rank !== 1) misses.push(`${cc} "${q}": ${rank || "not found"}${r[0] ? `, first: ${[p(r[0]).name, p(r[0]).street, p(r[0]).housenumber, p(r[0]).city, p(r[0]).countrycode].filter(Boolean).join(" ")}` : ""}`);
    let post; if (a.postcode && town) { const s = await get("/api", { q: `${a.postcode} ${town}`, ...FAR }); post = !!s[0] && dist(c(s[0]), c(f)) < 15_000; }
    return [rank === 1, rank > 0 && rank <= 5, post];
  });
  const n = found.length, a1 = res.filter((r) => r[0]).length, a5 = res.filter((r) => r[1]).length, ph = res.filter((r) => r[2] !== undefined), pok = ph.filter((r) => r[2]).length;
  [n, a1, a5, ph.length, pok].forEach((v, i) => { sum[i] += v; });
  say(`| ${cc} | ${n} of ${pts.length} | ${a1} | ${a5} | ${pok} of ${ph.length} |`);
}
say(`| **all** | ${sum[0]} | ${(100 * sum[1] / sum[0]).toFixed(1)} % | ${(100 * sum[2] / sum[0]).toFixed(1)} % | ${(100 * sum[4] / sum[3]).toFixed(1)} % |`);
say(`\nNot first, 60 of ${misses.length}:`); misses.sort(() => rnd() - 0.5).slice(0, 60).forEach((m) => say(`- ${m}`));

say("\n## Peaks on borders: found, and once\n\n| | rank | how often | |\n|---|---|---|---|");
const PEAKS = [["Matterhorn", 7.6585, 45.9766], ["Cervino", 7.6585, 45.9766], ["Dent d'Hérens", 7.605, 45.97], ["Mont Blanc", 6.865, 45.8327], ["Monte Bianco", 6.865, 45.8327], ["Mont Blanc de Courmayeur", 6.8697, 45.829], ["Weißkugel", 10.7267, 46.7978], ["Palla Bianca", 10.7267, 46.7978], ["Similaun", 10.8807, 46.7637], ["Zugspitze", 10.9853, 47.4211], ["Triglav", 13.8367, 46.3783], ["Mangart", 13.6542, 46.4397], ["Dufourspitze", 7.8668, 45.9369], ["Piz Buin", 10.1188, 46.8441], ["Śnieżka", 15.7397, 50.736], ["Sněžka", 15.7397, 50.736], ["Rysy", 20.088, 49.1795], ["Pic de Coma Pedrosa", 1.4442, 42.5917], ["Pico Aneto", 0.6567, 42.6311], ["Halti", 21.271, 69.308], ["Корab Golem", 20.5469, 41.7903], ["Musala", 23.5853, 42.1792]];
for (const [q, lon, lat] of PEAKS) {
  const r = await get("/api", { q, ...FAR, limit: 20 });
  const at = r.map((f, i) => [f, i + 1]).filter(([f]) => p(f).osm_key === "natural" && dist(c(f), [lon, lat]) < 1500);
  say(`| ${q} | ${at[0]?.[1] ?? "**not found**"} | ${at.length} | ${at.map(([f]) => `${p(f).name} ${p(f).osm_type}${p(f).osm_id} ${p(f).countrycode}`).join("; ")} |`);
}

// every place within 1.5 km of points about 2.5 km apart along all land borders of the 48
const edges = []; const D = 0.03; const mine = new Set(Object.keys(CAPITALS));
for (let y = 34.6; y < 71.2; y += D) {
  let left; for (let x = -24.6; x < 45; x += D * 1.4) {
    const here = countryAt([x, y]);
    if (left && here && left !== here && mine.has(left) && mine.has(here)) {
      let [a, b] = [x - D * 1.4, x]; for (let i = 0; i < 6; i++) { const m = (a + b) / 2; if (countryAt([m, y]) === left) a = m; else b = m; }
      edges.push([(a + b) / 2, y, [left, here].sort().join("-")]);
    }
    left = here;
  }
}
const byId = new Map(), all = new Map();
await pool(edges, async ([lon, lat, pair]) => {
  for (const f of await get("/reverse", { lon, lat, radius: 1.5, limit: 50, lang: "default" })) {
    const a = p(f), k = `${a.osm_type}${a.osm_id} ${a.housenumber ?? ""} ${a.osm_key}=${a.osm_value} ${a.name ?? ""}`, spot = `${c(f).join()} ${a.countrycode}`;
    if (!byId.has(k)) byId.set(k, new Map()); byId.get(k).set(spot, pair);
    all.set(`${k} ${spot}`, { f, pair });
  }
});
say(`\n## Twice on a border?\n\n${edges.length} points on ${new Set(edges.map((e) => e[2])).size} borders, ${byId.size} different things within 1.5 km (the 50 nearest a point).`);
const twice = [...byId].filter(([k, s]) => s.size > 1 && !/^(undefined|null)/.test(k));
const cross = twice.filter(([, s]) => new Set([...s.keys()].map((x) => x.split(" ").pop())).size > 1);
say(`\n- the same OSM object at two places or in two countries: ${twice.length}, of them in two countries: ${cross.length}`);
[...cross, ...twice.filter((t) => !cross.includes(t))].slice(0, 25).forEach(([k, s]) => say(`  - ${k}: ${[...s.keys()].join(" | ")} (${[...s.values()][0]})`));
const names = new Map();
for (const { f, pair } of all.values()) { const a = p(f); if (!a.name) continue; const k = `${a.name}|${a.osm_key}`; if (!names.has(k)) names.set(k, []); names.get(k).push({ f, pair }); }
const near = [];
for (const [k, l] of names) for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) { const [a, b] = [l[i].f, l[j].f]; if (p(a).countrycode !== p(b).countrycode && dist(c(a), c(b)) < 150) near.push(`${k} ${p(a).osm_type}${p(a).osm_id} ${p(a).countrycode} / ${p(b).osm_type}${p(b).osm_id} ${p(b).countrycode}, ${Math.round(dist(c(a), c(b)))} m`); }
const roads = near.filter((n) => /\|(highway|waterway|railway)/.test(n.split(" ").slice(0, 12).join(" ")));
say(`- same name and kind, other country, within 150 m: ${near.length}, of them roads, rivers and rails (each side has its own piece): ${roads.length}`);
near.filter((n) => !roads.includes(n)).slice(0, 40).forEach((n) => say(`  - ${n}`));
const nums = new Map(); let doubled = 0; const dn = [];
for (const { f } of all.values()) { const a = p(f); if (!a.housenumber || !a.street || a.name) continue; const k = `${a.street} ${a.housenumber}`.toLowerCase(); for (const g of nums.get(k) ?? []) if (dist(c(f), c(g)) < 60 && p(g).countrycode !== a.countrycode) { doubled++; dn.push(`${k}: ${a.countrycode} ${p(g).countrycode} ${c(f).join()}`); } nums.set(k, [...(nums.get(k) ?? []), f]); }
say(`- same street and number, other country, within 60 m: ${doubled}`); dn.slice(0, 20).forEach((n) => say(`  - ${n}`));
times.sort((a, b) => a - b);
say(`\n${calls} requests, 6 at a time: median ${times[times.length >> 1].toFixed(0)} ms, 95th percentile ${times[Math.floor(times.length * 0.95)].toFixed(0)} ms`);
writeFileSync("search49.md", out.join("\n"));

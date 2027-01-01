// The same questions to three geocoders on the 48 countries' index: compare.mjs TABLE OLD MOVED TYPOS
// OLD (main) and MOVED (#803) must answer byte for byte the same. TYPOS (#840) may differ, by kind of question.
import { readFileSync } from "node:fs";
const [, , table, old, moved, typos] = process.argv;
const countries = readFileSync(table, "utf8").split("\n").map((l) => l.trim().split(/\s+/)).filter((c) => /^[a-z]{2}$/.test(c[0]) && c.length === 5 && /^-?\d/.test(c[4])).filter((c) => !process.env.ONLY || process.env.ONLY.split(" ").includes(c[0]));
let seed = 42;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const get = async (base, path) => { const r = await fetch(base + path); return `${r.status} ${await r.text()}`; };
const props = async (path) => { const t = await get(old, path); return t.startsWith("200") ? JSON.parse(t.slice(4)).features : []; };
const url = (p) => `/api?${new URLSearchParams(p)}`;
const swap = (w) => { const c = [...w], k = Math.floor(c.length / 2); [c[k - 1], c[k]] = [c[k], c[k - 1]]; return c.join(""); };
const letters = [..."abdeghklmnoprstv"];
const PLACES = 40;
// (tags, a tab, the words with | between them: until 29 December this took whole lines as words)
const kindWords = readFileSync("src-OLD/engine/crates/owm-search/src/kinds.txt", "utf8").trim().split("\n").flatMap((l) => l.split("\t")[1].split("|"));
if (!kindWords.includes("kino") || kindWords.some((w) => /[=|\t]/.test(w))) throw new Error("these aren't the words for kinds of places");
if (countries.some((c) => c[4].split(";")[0].split(",").some((x) => !Number.isFinite(Number(x))))) throw new Error("a country's box isn't four numbers");
const requests = [], per = {};
const pool = async (n, items, f) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await f(items[i++]); })); };
const draws = countries.map(([cc, , , , box]) => ({ cc, box: box.split(";")[0].split(",").map(Number), at: Array.from({ length: 160 }, () => [rnd(), rnd(), letters[Math.floor(rnd() * letters.length)]]), words: Array.from({ length: 60 }, () => kindWords[Math.floor(rnd() * kindWords.length)]) }));
await pool(6, draws, async ({ cc, box: [w, s, e, n], at, words }) => {
  const named = new Map(), houses = new Map(), streets = new Map();
  for (const [x, y, l] of at) {
    if (named.size >= PLACES && houses.size >= PLACES) break;
    const lon = (w + x * (e - w)).toFixed(4), lat = (s + y * (n - s)).toFixed(4);
    for (const f of (await props(url({ q: l, lon, lat, zoom: 11, limit: 10 }))).filter((f) => f.properties.countrycode === cc.toUpperCase()).slice(0, 3)) {
      const [flon, flat] = f.geometry.coordinates, id = `${f.properties.osm_type}${f.properties.osm_id}`;
      if (named.size < PLACES && f.properties.name) named.set(id, f);
      for (const h of await props(`/reverse?lon=${flon}&lat=${flat}&limit=5`)) if (houses.size < PLACES && h.properties.housenumber && h.properties.street) houses.set(`${h.properties.street} ${h.properties.city}`, h);
      // (many of them have no house number in the index: main's rule of 27 December)
      if (streets.size < PLACES) for (const h of await props(`/reverse?lon=${flon}&lat=${flat}&limit=3&radius=5&layer=street`)) if (h.properties.name && h.properties.city) streets.set(`${h.properties.name} ${h.properties.city}`, h);
    }
  }
  per[cc] = [named.size, houses.size];
  const add = (kind, path) => requests.push({ cc, kind, path });
  for (const f of named.values()) {
    const p = f.properties, [lon, lat] = f.geometry.coordinates, near = { lon: (lon + 0.05).toFixed(3), lat: (lat + 0.03).toFixed(3), zoom: 12 };
    add("name", url({ q: p.name }));
    for (const lang of ["de", "en", "fr"]) add("name near", url({ q: p.name, lang, ...near }));
    if (p.city) add("name + town", url({ q: `${p.name} ${p.city}`, lang: "de" }));
    for (let k = 1; k < Math.min(p.name.length, 12); k += 2) add("typing", url({ q: p.name.slice(0, k), lang: "de", ...near }));
    if (p.name.length > 4) add("name, typo", url({ q: swap(p.name), lang: "de", ...near }));
    add("reverse", `/reverse?lon=${near.lon}&lat=${near.lat}&lang=de&limit=3`);
  }
  // main's rules of 28 December: the word for a kind of place, streets by their English names, facilities around
  const spots = [...named.values()].map((f) => f.geometry.coordinates);
  if (spots.length) for (const [i, q] of words.entries()) {
    const [lon, lat] = spots[i % spots.length], near = { lon: (lon + 0.03).toFixed(3), lat: (lat + 0.02).toFixed(3), zoom: 13 };
    add("kind of place", url({ q, lang: "de", ...near })); add("kind of place", url({ q, lang: "en" }));
    add("kind of place, typing", url({ q: q.slice(0, Math.ceil(q.length * 0.6)), lang: "de", ...near }));
    if (i < 12) for (const tag of ["amenity:toilets", "amenity:atm", "amenity:drinking_water", "leisure:playground"]) add("facilities around", `/reverse?lon=${near.lon}&lat=${near.lat}&radius=3&limit=10&osm_tag=${tag}`);
  }
  // main's rules of 29 and 30 December: the next one of a kind on any map, a sight with its town, a town before its county
  if (spots.length) for (const [i, q] of words.slice(0, 20).entries()) {
    const [lon, lat] = spots[i % spots.length];
    for (const zoom of [3, 6, 9, 16]) add("kind of place, other zooms", url({ q, lang: "en", lon: lon.toFixed(3), lat: lat.toFixed(3), zoom }));
  }
  const towns = new Set(), counties = new Set();
  for (const f of named.values()) {
    const p = f.properties, [lon, lat] = f.geometry.coordinates, near = { lon: (lon + 0.3).toFixed(3), lat: (lat - 0.2).toFixed(3), zoom: 8 };
    if (p.city && !towns.has(p.city)) {
      towns.add(p.city);
      for (const q of [`castle of ${p.city}`, `${p.city} castle`, `${p.city} tv tower`, `church of ${p.city}`, `museum of ${p.city}`]) add("sight with its town", url({ q, lang: "en", ...near }));
      add("town", url({ q: p.city, lang: "de" })); add("town", url({ q: p.city, lang: "en", ...near }));
    }
    if (p.city && /^(historic|tourism|man_made)$/.test(p.osm_key)) add("sight with its town", url({ q: `${p.name} of ${p.city}`, lang: "en" }));
    for (const q of [p.county, p.state]) if (q && !counties.has(q)) {
      counties.add(q);
      add("county or state", url({ q, lang: "de" })); add("county or state", url({ q, lang: "en", ...near }));
      if (q.length > 4) add("county or state", url({ q: swap(q), lang: "de", ...near }));
    }
  }
  // main's rule of 28 December, night: up to 100 places of a kind around
  for (const [lon, lat] of spots.slice(0, 15)) for (const [tag, radius, limit] of [["shop", 3, 100], ["amenity:restaurant", 5, 101], ["leisure:playground", 5, 100], ["amenity:pharmacy", 10, 51]])
    add("up to 100 around", `/reverse?lon=${lon}&lat=${lat}&radius=${radius}&limit=${limit}&osm_tag=${tag}`);
  for (const [lon, lat] of spots.slice(0, 15)) add("up to 100 around", `/reverse?lon=${lon}&lat=${lat}&limit=101`);
  for (const f of streets.values()) {
    const p = f.properties, [lon, lat] = f.geometry.coordinates, near = { lon: (lon + 0.02).toFixed(3), lat: (lat + 0.01).toFixed(3), zoom: 14 };
    const [en] = await props(`/reverse?lon=${lon}&lat=${lat}&limit=1&radius=1&layer=street&lang=en`), called = en?.properties.name ?? p.name;
    for (const word of ["Street", "St", "Avenue"]) add("street in English", url({ q: `${called} ${word}`, lang: "en", ...near }));
    add("street in English", url({ q: `${called.split(" ").at(-1)} Street`, lang: "en", ...near })); add("street in English", url({ q: `${called} Street, ${p.city}`, lang: "en" }));
    add("any street with a number", url({ q: `${p.name} 3, ${p.city}`, lang: "de" })); add("any street with a number", url({ q: `7 ${p.name} ${p.city}`, lang: "en" }));
    if (/^(CH|LI)$/.test(p.countrycode) && p.state) for (const l of ["AG", "ZH", "BE", "VS", "FL"]) add("town and letters", url({ q: `${p.name} 3 ${p.city} ${l}`, lang: "de" }));
  }
  for (const f of houses.values()) {
    const p = f.properties, [lon, lat] = f.geometry.coordinates, near = { lon: (lon + 0.04).toFixed(3), lat: (lat + 0.02).toFixed(3), zoom: 13 };
    const town = p.city ?? p.district ?? "", a = `${p.street} ${p.housenumber}`;
    add("address", url({ q: `${a}, ${town}`, lang: "de" }));
    add("address", url({ q: `${p.housenumber} ${p.street} ${town}`, lang: "en" }));
    add("address near", url({ q: a, lang: "de", ...near }));
    add("address, houses only", url({ q: `${a}, ${town}`, lang: "de", layer: "house" })); add("address, typo, houses only", url({ q: `${swap(p.street)} ${p.housenumber} ${town}`, lang: "de", layer: "house", ...near }));
    add("address, no such number", url({ q: `${p.street} ${900 + Math.floor(rnd() * 90)} ${town}`, lang: "de" }));
    // main's rules of 28 December, evening: a house near a village that isn't in its address, numbers with an addition
    for (const v of (await props(`/reverse?lon=${near.lon}&lat=${near.lat}&radius=6&limit=2&osm_tag=place:village`)).filter((v) => v.properties.name && v.properties.name !== town)) {
      add("address with a village near", url({ q: `${a}, ${v.properties.name}`, lang: "de" })); add("address with a village near", url({ q: `${a} ${v.properties.name}`, lang: "en", ...near }));
      add("address with a village near", url({ q: `${v.properties.name} ${a}`, lang: "de" }));
    }
    for (const more of ["-ZW", "-bis", " a", `-${town}`, "-AE", "AE", " oe", "-OE2", "/UE", "/A", `-${town.replace(/[äöü]/g, (c) => ({ ä: "ae", ö: "oe", ü: "ue" })[c])}`]) add("number with an addition", url({ q: `${a}${more}${more.includes(town) ? "" : `, ${town}`}`, lang: "de" }));
    for (let k = 3; k < a.length; k += 3) add("typing an address", url({ q: a.slice(0, k), lang: "de", ...near }));
    if (p.street.length > 4) add("address, typo", url({ q: `${swap(p.street)} ${p.housenumber} ${town}`, lang: "de" }));
  }
});
const kinds = {}, wrong = [], other = [];
let again = 0;
const place = (t) => { try { return JSON.parse(t.slice(4)).features.slice(0, 2).map((f) => [f.properties.name ?? f.properties.street, f.properties.housenumber, f.properties.city, f.properties.countrycode].filter(Boolean).join(" ")).join(" | "); } catch { return t.slice(0, 80); } };
await pool(4, requests, async (r) => {
  let [a, b, c] = await Promise.all([get(old, r.path), get(moved, r.path), get(typos, r.path)]);
  // a slow disk can cut a search short: only what differs every time is a difference
  for (let k = 0; k < 4 && a !== b; k++) { again++; [a, b] = await Promise.all([get(old, r.path), get(moved, r.path)]); }
  // (`b` stays what it was compared with: another answer to it, not cut short, made two differences of none)
  let b2 = b;
  for (let k = 0; k < 2 && b2 !== c; k++) [b2, c] = await Promise.all([get(moved, r.path), get(typos, r.path)]);
  const n = (kinds[r.kind] ??= { asked: 0, "main and #803 differ": 0, "#840 differs": 0, "#840: other first": 0 });
  n.asked++;
  if (a !== b) { n["main and #803 differ"]++; wrong.push(r); }
  if (b2 !== c) {
    n["#840 differs"]++;
    if (place(b2).split(" | ")[0] !== place(c).split(" | ")[0]) n["#840: other first"]++;
    other.push({ ...r, b: place(b2), c: place(c) });
  }
});
console.log(`${requests.length} requests in ${countries.length} countries; asked again because of a difference: ${again}`);
console.log("places and houses found by country:", Object.entries(per).map(([c, [a, b]]) => `${c} ${a}/${b}`).join(", "));
console.table(kinds);
// how long each needs for the same questions, one at a time and in turns (each asked once before)
{
  const some = Array.from({ length: 1500 }, () => requests[Math.floor(rnd() * requests.length)]), took = { OLD: [], MOVED: [], TYPOS: [] };
  const all = Object.entries({ OLD: old, MOVED: moved, TYPOS: typos });
  for (const [i, r] of some.entries()) for (let k = 0; k < 3; k++) {
    const [name, server] = all[(i + k) % 3];
    await get(server, r.path);
    const t = performance.now(); await get(server, r.path); took[name].push(performance.now() - t);
  }
  for (const [name, ms] of Object.entries(took)) { const sum = ms.reduce((a, b) => a + b, 0); ms.sort((a, b) => a - b); console.log(`TIME ${name}: middle ${ms[750].toFixed(2)} ms, 95 % ${ms[1425].toFixed(1)} ms, all ${Math.round(sum)} ms`); }
}
// (each alone, so that nothing else slows a server down)
wrong.push({ cc: "ge", kind: "differed on 28 December", path: "/api?q=" + encodeURIComponent("ეკლესია") + "+Street&lang=en&lon=44.071&lat=42.364&zoom=14" });
for (const r of wrong.slice(0, 12)) {
  console.log("DIFFERS", r.cc, r.kind, decodeURIComponent(r.path));
  for (const [name, server] of Object.entries({ OLD: old, MOVED: moved, TYPOS: typos })) {
    const said = new Map(), ms = [];
    for (let k = 0; k < 12; k++) { const t = performance.now(), a = await get(server, r.path); ms.push(Math.round(performance.now() - t)); said.set(a, (said.get(a) ?? 0) + 1); }
    console.log(`  ${name}: ${said.size} different answers of 12 (${[...said.values()].join(", ")}), ms ${ms.join(" ")}`);
    const debug = await get(server, `${r.path}&debug=1`);
    try { for (const f of JSON.parse(debug.slice(4)).features) console.log(`    ${f.properties.osm_type}${f.properties.osm_id} ${f.properties.name ?? f.properties.street} ${f.geometry.coordinates} | ${f.properties._debug}`); } catch { console.log(`    ${debug.slice(0, 300)}`); }
  }
}
wrong.pop();
const right = other.filter((o) => !/typo/.test(o.kind));
console.log(`#840 changes ${right.length} answers of questions without a made typo:`);
for (const o of right.slice(0, 60)) console.log(`${o.cc} ${o.kind}: ${new URL(`http://x${o.path}`).searchParams.get("q")}\n     ${o.b || "nothing"}\n  -> ${o.c || "nothing"}`);
process.exit(wrong.length ? 1 : 0);

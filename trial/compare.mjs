// The new reader and writer against the server and against those before: compare.mjs SERVER NEW NEW_READER OLD LESS
// LESS: the reader of "less than half the computing" (#915), new pack: byte for byte the answers of NEW.
// SERVER: today's geocoder on the 48 countries. NEW: new reader, new pack. NEW_READER: new reader, old pack. OLD: old reader, old pack.
// Questions are real places in the packs' box, from the server's own answers.
const [server, fresh, reader, old, less] = process.argv.slice(2);
const unlike = []; let compared = 0;
const also = async (path, t) => { compared++; const l = await get(less, path); if (l !== t) unlike.push({ path, new: t, less: l }); };
const [W, S, E, N] = [2.9, 49.7, 9.1, 53.2]; // (0.3 to 0.4 degrees inside the packs' box)
let seed = 42;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const get = async (base, path) => { const r = await fetch(base + path); return `${r.status} ${await r.text()}`; };
const list = (t) => { try { return JSON.parse(t.slice(4)).features ?? []; } catch { return []; } };
const url = (p, path = "/api") => `${path}?${new URLSearchParams(p)}`;
const swap = (w) => { const c = [...w], k = Math.floor(c.length / 2); [c[k - 1], c[k]] = [c[k], c[k - 1]]; return c.join(""); };
const pool = async (n, items, f) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await f(items[i++]); })); };
// two numbers may differ by 0.000002: one of them may be written with fewer digits
const number = /-?\d+\.\d+/g;
const same = (x, y) => { if (x === y) return true; if (x.replace(number, "#") !== y.replace(number, "#")) return false; const b = y.match(number) ?? []; return (x.match(number) ?? []).every((n, i) => Math.abs(n - b[i]) < 2e-6); };
const id = (f) => f && `${f.properties.osm_type}${f.properties.osm_id} ${f.properties.housenumber ?? ""}`;
const say = (t) => list(t).slice(0, 3).map((f) => [f.properties.name, f.properties.street, f.properties.housenumber, f.properties.city].filter(Boolean).join(" ")).join(" | ") || t.slice(0, 60);

const spots = Array.from({ length: 350 }, () => [(W + rnd() * (E - W)).toFixed(5), (S + rnd() * (N - S)).toFixed(5)]);
const reverse = [], search = [], seen = new Set();
await pool(4, spots, async ([lon, lat]) => {
  const near = list(await get(server, url({ lon, lat, radius: 4, limit: 40 }, "/reverse")));
  const named = near.filter((f) => f.properties.name && !seen.has(f.properties.name)), house = near.find((f) => f.properties.housenumber && f.properties.street && f.properties.city);
  const both = named.find((f) => f.properties.street && f.properties.type !== "street");
  const add = (kind, q, o) => search.push({ kind, q, path: url({ q, lang: "de", limit: 8, ...o }) });
  const about = { lon: (+lon + 0.03).toFixed(3), lat: (+lat + 0.02).toFixed(3), zoom: 12 };
  for (const f of named.slice(0, 1)) {
    const p = f.properties; seen.add(p.name);
    add("name", p.name); add("name near", p.name, about);
    if (p.city) add("name + town", `${p.name} ${p.city}`, about);
    if (p.country) add("name + country", `${p.name} ${p.country}`);
    if (p.name.length > 4) add("name, typo", swap(p.name), about);
    for (let k = 2; k < Math.min(p.name.length, 14); k += 3) add("typing", p.name.slice(0, k), about);
  }
  if (both) { const p = both.properties; add("name + street", `${p.name} ${p.street}`); add("name + street near", `${p.name} ${p.street}`, about); }
  if (house) { const p = house.properties, a = `${p.street} ${p.housenumber}`; add("address", `${a}, ${p.city}`); add("address near", a, about); add("number first", `${p.housenumber} ${p.street} ${p.city}`, about); add("address, typo", `${swap(p.street)} ${p.housenumber} ${p.city}`); }
  // in a town, where houses with a name are
  const [x, y] = house?.geometry.coordinates ?? [lon, lat], at = { lon: (+x + 0.0004).toFixed(5), lat: (+y + 0.0003).toFixed(5), lang: "de" };
  for (const [kind, o] of Object.entries({ "limit 1": { limit: 1 }, "limit 5": { limit: 5 }, "limit 10, radius 1": { limit: 10, radius: 1 }, "radius 5": { radius: 5 }, "layer house": { layer: "house", limit: 5, radius: 1 }, "layer street": { layer: "street", limit: 5, radius: 1 }, "layer city": { layer: "city", radius: 5 }, "a shop": { osm_tag: "shop", limit: 5, radius: 2 } })) reverse.push({ kind, path: url({ ...at, ...o }, "/reverse") });
});
console.log(`${reverse.length} reverse, ${search.length} searches`);

const out = [], rows = {};
await pool(3, reverse, async (r) => {
  const [a, b, c] = await Promise.all([server, fresh, old].map((h) => get(h, r.path)));
  await also(r.path, b);
  const n = (rows[r.kind] ??= [0, 0, 0, 0]); n[0]++;
  if (list(a).length) n[1]++;
  if (!same(a, b)) { n[2]++; out.push({ kind: r.kind, path: r.path, server: say(a), new: say(b), serverFull: a, newFull: b }); }
  if (!same(a, c)) n[3]++;
});
console.log("\n| /reverse | asked | server found some | new differs from the server | old differed |\n|---|---|---|---|---|");
for (const [k, n] of Object.entries(rows)) console.log(`| ${k} | ${n.join(" | ")} |`);
for (const k of Object.keys(rows)) for (const o of out.filter((o) => o.kind === k).slice(0, 4)) console.log(`- ${k}: ${o.path}\n  - server: ${o.server}\n  - new: ${o.new}`);

const kinds = {}, changed = [];
await pool(3, search, async (r) => {
  const t = await Promise.all([server, fresh, reader, old].map((h) => get(h, r.path)));
  await also(r.path, t[1]);
  const first = list(t[0])[0], n = (kinds[r.kind] ??= { asked: 0, reader: 0, writer: 0, first: [0, 0], none: [0, 0], n: 0 });
  n.asked++;
  if (!same(t[2], t[3])) { n.reader++; changed.push({ what: "reader", ...r, server: say(t[0]), before: say(t[3]), after: say(t[2]) }); }
  if (!same(t[1], t[2])) { n.writer++; changed.push({ what: "writer", ...r, server: say(t[0]), before: say(t[2]), after: say(t[1]) }); }
  // the server's first one, where it lies in the packs' box
  const [x, y] = first?.geometry.coordinates ?? [0, 0];
  if (x > W && x < E && y > S && y < N) { n.n++; [t[1], t[3]].forEach((a, i) => { const l = list(a); if (l.slice(0, 5).some((f) => id(f) === id(first))) n.first[i]++; if (!l.length) n.none[i]++; }); }
});
console.log("\n| search | asked | changed by the reader | by the writer | server's first one there | in the first five: new | old | nothing found: new | old |\n|---|---|---|---|---|---|---|---|---|");
for (const [k, n] of Object.entries(kinds)) console.log(`| ${k} | ${n.asked} | ${n.reader} | ${n.writer} | ${n.n} | ${n.first.join(" | ")} | ${n.none.join(" | ")} |`);
for (const w of ["reader", "writer"]) for (const c of changed.filter((c) => c.what === w).slice(0, 25)) console.log(`- ${w}, ${c.kind}: "${c.q}"\n  - server: ${c.server}\n  - before: ${c.before}\n  - after: ${c.after}`);
(await import("node:fs")).writeFileSync("differ.json", JSON.stringify({ reverse: out, search: changed, unlike }, null, 1));
console.log(`\n### Less computing: ${compared} different questions, ${unlike.length} other answers`);
for (const u of unlike.slice(0, 10)) console.log(`- ${u.path}\n  - ${say(u.new)}\n  - ${say(u.less)}`);

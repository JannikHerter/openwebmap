// /reverse of a reader next to the server's: reverse.mjs SERVER_URL PACK_URL… (points on a grid over seven countries, many in woods and on lakes)
const [server, ...packs] = process.argv.slice(2);
const kinds = ["radius=3&limit=1", "limit=1", "radius=3&layer=city&limit=1", "radius=1&layer=street&limit=1", "radius=2&osm_tag=!shop&layer=district&limit=1"];
const get = async (u) => { const r = await fetch(u); const t = await r.text(); if (r.status !== 200) return `status ${r.status}`; const p = JSON.parse(t).features[0]?.properties; return p ? `${p.osm_type}${p.osm_id} ${p.name ?? p.street}` : "none"; };
const points = []; let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < 120; i++) points.push([(6 + rnd() * 9).toFixed(5), (46.5 + rnd() * 6.5).toFixed(5)]);
for (const k of kinds) {
  const out = packs.map(() => ({ same: 0, none: 0, other: 0, ex: [] })); let some = 0;
  let at = 0; await Promise.all([0, 1].map(async () => { while (at < points.length) { const [lon, lat] = points[at++], u = `/reverse?lon=${lon}&lat=${lat}&lang=de&${k}`; const s = await get(server + u); some += s !== "none"; for (const [i, p] of packs.entries()) { const a = await get(p + u); if (a === s) out[i].same++; else { out[i][a === "none" ? "none" : "other"]++; if (out[i].ex.length < 2) out[i].ex.push([u, s, a].join(" | ")); } } } }));
  console.log(k, `server found ${some}/${points.length};`, out.map((o) => `same ${o.same}, nothing ${o.none}, other ${o.other}`).join("  //  ")); for (const e of out.at(-1).ex) console.log("   ", e);
}

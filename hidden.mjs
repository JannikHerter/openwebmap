// hidden.mjs truth <all.geojsonseq> <truth.tsv>            the addresses of the whole extract as a register
// hidden.mjs ask <changed.tsv> <all.geojsonseq> <out>      asks a geocoder on :8080 for what was hidden, as a dump: <out>-one.jsonl, <out>-street.jsonl
import { createReadStream, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [mode, a, b, out] = process.argv.slice(2);
const flat = (c) => (typeof c[0] === "number" ? [c] : c.flatMap(flat));
const middle = (g) => { const p = flat(g.coordinates); const n = p.length; return [0, 1].map((i) => p.reduce((s, c) => s + c[i], 0) / n); };
const features = async function* (file) { for await (const l of createInterface({ input: createReadStream(file) })) { const f = JSON.parse(l.replace(/^\x1e/, "")); const id = String(f.id); // a12 = area: way 6, relation 6
  const osm = id[0] === "a" ? (Number(id.slice(1)) % 2 ? `r${(Number(id.slice(1)) - 1) / 2}` : `w${Number(id.slice(1)) / 2}`) : id; yield [osm, middle(f.geometry), f.properties]; } };
if (mode === "truth") { let t = ""; for await (const [, at, p] of features(a)) { const s = p["addr:street"] ?? p["addr:place"]; if (!s || !p["addr:housenumber"]) continue;
    t += [...at, p["addr:housenumber"].replaceAll(/[;,]/g, "|"), s, "", "", p["addr:postcode"] ?? ""].join("\t") + "\n"; } writeFileSync(b, t); }
else { const at = new Map(); for await (const [id, p] of features(b)) at.set(id, p);
  const rows = readFileSync(a, "utf8").trim().split("\n").map((l) => l.split("\t")).filter((r) => at.has(r[0]) && /addr:(street|place)=/.test(r[2]));
  console.log(rows.length, "hidden"); const why = new Map(rows.map((r) => [r[0].toUpperCase(), r[1]])); for (const w of ["one", "street"]) writeFileSync(`${out}-${w}.jsonl`, "");
  const ids = [...why.keys()]; let missing = 0;
  for (let i = 0; i < ids.length; i += 50) { const some = ids.slice(i, i + 50);
    const r = await fetch(`http://localhost:8080/lookup?osm_ids=${some.join(",")}&format=jsonv2&addressdetails=1`); if (!r.ok) throw new Error(await r.text());
    const got = new Map((await r.json()).map((x) => [x.osm_type[0].toUpperCase() + x.osm_id, x]));
    for (const id of some) { const x = got.get(id); if (!x) missing++; const d = x?.address ?? {};
      const row = { object_type: id[0], object_id: Number(id.slice(1)), address_type: "house", housenumber: d.house_number, centroid: at.get(id.toLowerCase()), country_code: "lu", postcode: d.postcode, address: { street: d.road, city: d.city ?? d.town ?? d.village } };
      appendFileSync(`${out}-${why.get(id)}.jsonl`, JSON.stringify({ type: "Place", content: row }) + "\n"); } }
  console.log(missing, "not found"); }

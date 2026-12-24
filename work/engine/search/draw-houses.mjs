// Fresh houses in LU and BE, from the server's reverse search at random points: draw-houses.mjs URL SEED N OUT_COUNTRY.jsonl OUT_CITIES.jsonl
// Country: 1 to 8 km from a place of holdout 2 and 3. Cities: within 5 km of the middle of five large ones. One house per street.
import { readFileSync, writeFileSync } from "node:fs";
const S = new URL(".", import.meta.url).pathname, [url, seed, n, ...outs] = process.argv.slice(2);
let state = Number(seed) >>> 0;
const random = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const from = readFileSync(`${S}/holdout23.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => ["lu", "be"].includes(x.country) && x.expect?.place).map((x) => [x.expect.place.lon, x.expect.place.lat]);
const cities = [[4.352, 50.847], [4.402, 51.218], [3.722, 51.054], [5.573, 50.64], [6.13, 49.611]];
const draw = async (list, near, far, out) => {
  const seen = new Set(), lines = [];
  for (let k = 0; lines.length < Number(n) && k < Number(n) * 20; k++) {
    const [x, y] = list[Math.floor(random() * list.length)], km = near + random() * (far - near), turn = random() * 2 * Math.PI, lat = y + (km * Math.sin(turn)) / 111.2, lon = x + (km * Math.cos(turn)) / (111.2 * Math.cos((y * Math.PI) / 180));
    const { features } = await (await fetch(`${url}/reverse?${new URLSearchParams({ lon: lon.toFixed(5), lat: lat.toFixed(5), limit: "5", radius: "0.3" })}`)).json();
    const f = features.find((f) => f.properties.housenumber && f.properties.street && !f.properties.name);
    if (!f || !["LU", "BE"].includes(f.properties.countrycode)) continue;
    const p = f.properties, key = `${p.street} ${p.city}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const place = { lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], osm_type: p.osm_type, osm_id: p.osm_id, osm_key: p.osm_key, osm_value: p.osm_value, street: p.street, housenumber: p.housenumber, postcode: p.postcode, city: p.city };
    lines.push(JSON.stringify({ country: p.countrycode.toLowerCase(), params: { lang: p.countrycode === "LU" ? "fr" : lat > 50.75 ? "nl" : "fr" }, expect: { place } }));
  }
  writeFileSync(out, `${lines.join("\n")}\n`); console.log(out, lines.length);
};
await draw(from, 1, 8, outs[0]); await draw(cities, 0, 5, outs[1]);

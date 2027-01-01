/**
 * A sample of Dutch BAG addresses (CC0) from PDOK's OGC API, for coverage.ts, without the
 * 3.7 GB national extract: random ~700 m cells in the Netherlands, one random address of each
 * cell that has any (so the sample is by inhabited area, not by address: rural addresses
 * count more than in a sample of all addresses). Slow on purpose (one request per 400 ms).
 *
 *   node addresses/sample-bag.ts --n 300 [--seed 1] > data/addr/jsonl/nl-sample.jsonl
 */
import { parseArgs } from "../eval/common.ts";
import type { Address } from "./registers.ts";

const args = parseArgs(process.argv.slice(2));
const n = Number(args.get("n")?.[0]);
const seed = args.get("seed")?.[0]?.trim() ?? "1";
let s = Number(seed);
if (!Number.isSafeInteger(n) || n < 1 || !seed || !Number.isSafeInteger(s) || s < 0) {
  console.error(
    "usage: sample-bag.ts --n COUNT [--seed SEED] (positive count, non-negative integer seed)",
  );
  process.exit(1);
}
const rand = () => {
  s = (s * 1103515245 + 12345) % 2147483648;
  return s / 2147483648;
};
const API = "https://api.pdok.nl/kadaster/bag/ogc/v2/collections/adres/items";

interface BagFeature {
  geometry: { coordinates: [number, number] } | null;
  properties: {
    openbare_ruimte_naam: string;
    huisnummer: string | number;
    huisletter: string | null;
    toevoeging: string | null;
    postcode: string | null;
    woonplaats_naam: string;
    bronhouder_naam: string;
  };
}

let got = 0;
let tries = 0;
while (got < n && tries < n * 20) {
  tries++;
  const lon = 3.36 + rand() * (7.23 - 3.36);
  const lat = 50.75 + rand() * (53.55 - 50.75);
  const bbox = [lon, lat, lon + 0.01, lat + 0.006].map((v) => v.toFixed(5)).join(",");
  const r = await fetch(`${API}?f=json&limit=50&bbox=${bbox}`, {
    headers: { accept: "application/geo+json" },
  });
  await new Promise((res) => setTimeout(res, 400));
  if (!r.ok) continue;
  const feats = ((await r.json()) as { features: BagFeature[] }).features.filter((f) => f.geometry);
  const f = feats[Math.floor(rand() * feats.length)];
  if (!f?.geometry) continue;
  const p = f.properties;
  const hn = `${p.huisnummer}${p.huisletter ?? ""}${p.toevoeging ? `-${p.toevoeging}` : ""}`;
  const a: Address = {
    c: "nl",
    s: { default: p.openbare_ruimte_naam },
    n: hn,
    city: { default: p.woonplaats_naam },
    lon: f.geometry.coordinates[0],
    lat: f.geometry.coordinates[1],
    src: "nl",
  };
  if (p.postcode) a.pc = p.postcode;
  if (p.bronhouder_naam !== p.woonplaats_naam) a.loc = p.bronhouder_naam;
  console.log(JSON.stringify(a));
  got++;
}
console.error(`${got} addresses from ${tries} cells`);

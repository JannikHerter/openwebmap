// Dev check: reverse-tree times (to a point) vs Valhalla /route, for points around it.
// Usage: node scripts/check-reverse.ts lat,lon [costing]   (Valhalla from $VALHALLA)
import { distanceM } from "../src/geo.ts";
import { type Costing, Valhalla } from "../src/valhalla.ts";

const [lat, lon] = (process.argv[2] ?? "52.5219,13.4132").split(",").map(Number) as [
  number,
  number,
];
const costing = (process.argv[3] ?? "pedestrian") as Costing;
const v = new Valhalla({
  baseUrl: process.env.VALHALLA ?? "http://127.0.0.1:8002",
  walkSpeed: 1.2,
  bikeSpeed: 4.2,
});
const o = { lat, lon };
const max = 900;
const tree = await v.expansion(o, costing, max, true);
if (!tree) throw new Error("no tree");
const diffs: number[] = [];
let pathRatio = 0;
let n = 0;
for (let i = 0; i < 40; i++) {
  const a = (i * 2.399) % (2 * Math.PI);
  const r = 150 + ((i * 97) % 700);
  const p = {
    lat: lat + (r * Math.cos(a)) / 111_000,
    lon: lon + (r * Math.sin(a)) / (111_000 * Math.cos((lat * Math.PI) / 180)),
  };
  const re = tree.snap(p.lat, p.lon);
  const ro = await v.route(p, o, costing);
  if (!re || !ro) continue;
  diffs.push(re.timeS - ro.timeS);
  const pts = tree.path(re, p);
  let len = 0;
  for (let k = 1; k < pts.length; k++)
    len += distanceM(
      { lat: pts[k - 1]?.[0] as number, lon: pts[k - 1]?.[1] as number },
      { lat: pts[k]?.[0] as number, lon: pts[k]?.[1] as number },
    );
  pathRatio += len / re.distM;
  n++;
}
diffs.sort((a, b) => a - b);
console.log(
  `${costing}: tree − route (s): median ${diffs[Math.floor(diffs.length / 2)]?.toFixed(0)} mean ${(diffs.reduce((s, x) => s + x, 0) / diffs.length).toFixed(0)}; path length / distance ${(pathRatio / n).toFixed(2)} (n ${n})`,
);

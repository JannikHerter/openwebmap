// Dev check: times from an expansion tree vs Valhalla's matrix for the stops around a point.
// Usage: node scripts/check-tree.ts lat,lon  (MOTIS from $MOTIS, Valhalla from $VALHALLA)
import { boxAround, distanceM } from "../src/geo.ts";
import { Valhalla } from "../src/valhalla.ts";

const [lat, lon] = (process.argv[2] ?? "52.5219,13.4132").split(",").map(Number) as [
  number,
  number,
];
const MOTIS = process.env.MOTIS ?? "http://127.0.0.1:18102";
const V = process.env.VALHALLA ?? "http://127.0.0.1:8002";
const v = new Valhalla({ baseUrl: V, walkSpeed: 1.2, bikeSpeed: 4.2 });
const o = { lat, lon };
const max = 900;
const b = boxAround(o, max * 1.2);
const stops = (
  (await (
    await fetch(`${MOTIS}/api/v6/map/stops?min=${b[0]},${b[1]}&max=${b[2]},${b[3]}`)
  ).json()) as Array<{ stopId: string; lat: number; lon: number; modes?: string[] }>
).filter((s) => s.modes?.length && distanceM(o, s) <= max * 1.2);
let t = performance.now();
const tree = await v.expansion(o, "pedestrian", max);
const tExp = performance.now() - t;
if (!tree) throw new Error("no tree");
t = performance.now();
const reach = stops.map((s) => tree.snap(s.lat, s.lon));
const tSnap = performance.now() - t;
const diffs: number[] = [];
for (let i = 0; i < stops.length; i += 100) {
  const batch = stops.slice(i, i + 100);
  const r = (await (
    await fetch(`${V}/sources_to_targets`, {
      method: "POST",
      body: JSON.stringify({
        sources: [o],
        targets: batch.map((s) => ({ lat: s.lat, lon: s.lon })),
        costing: "pedestrian",
        costing_options: v.costingOptions("pedestrian"),
      }),
    })
  ).json()) as { sources_to_targets: Array<Array<{ time: number | null }>> };
  r.sources_to_targets[0]?.forEach((x, j) => {
    const re = reach[i + j];
    if (x.time != null && x.time <= max && re) diffs.push(re.timeS - x.time);
    else if (x.time != null && x.time <= max) console.log("tree misses", batch[j]?.stopId, x.time);
    else if (re && re.timeS <= max) console.log("matrix misses", batch[j]?.stopId, re.timeS);
  });
}
diffs.sort((a, b) => a - b);
const q = (p: number) => diffs[Math.floor(p * (diffs.length - 1))]?.toFixed(0);
console.log(
  `stops ${stops.length}, edges ${tree.n}, expansion ${tExp.toFixed(0)} ms, snap ${tSnap.toFixed(1)} ms`,
);
console.log(
  `tree - matrix (s): p5 ${q(0.05)} p50 ${q(0.5)} p95 ${q(0.95)} min ${q(0)} max ${q(1)}`,
);

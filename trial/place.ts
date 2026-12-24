// node trial/place.ts <source> <out.json>: places every distinct stretch, with the reason if not.
import { writeFileSync } from "node:fs";
import { directionsOf, type StretchItem } from "../apps/traffic/src/sources/stretches.ts";
import { placeStretch, stretchKey, type Stretch } from "../apps/traffic/src/stretch.ts";
import { lineLengthM } from "../apps/traffic/src/polyline.ts";
import { ValhallaClient } from "../apps/traffic/src/valhalla.ts";
const [source, out] = process.argv.slice(2) as [string, string];
const { items } = (await import(`./${source}-items.ts`)) as { items: StretchItem[] };
const v = new ValhallaClient("http://localhost:8002", "trial");
const use = (i: StretchItem) => (i.closure || i.closesLater ? "closure" : i.jamKph ? "queue" : "shown");
const seen = new Map<string, { s: Stretch; uses: Record<string, number>; text: string }>();
for (const i of items) {
  if (!i.stretch) continue;
  for (const s of directionsOf(i.stretch)) {
    const k = stretchKey(s);
    const e = seen.get(k) ?? { s, uses: {}, text: `${i.event.title}: ${i.event.description.join(" / ")}` };
    e.uses[use(i)] = (e.uses[use(i)] ?? 0) + 1;
    seen.set(k, e);
  }
}
const rows = [];
const reasons: Record<string, Record<string, number>> = {};
for (const { s, uses, text } of seen.values()) {
  const p = await placeStretch(v, s);
  const why = "match" in p ? "placed" : p.rejected;
  for (const [u, n] of Object.entries(uses)) {
    reasons[u] ??= {};
    reasons[u][why] = (reasons[u][why] ?? 0) + n;
    reasons[`${u} (distinct)`] ??= {};
    const d = reasons[`${u} (distinct)`] as Record<string, number>;
    d[why] = (d[why] ?? 0) + 1;
  }
  rows.push({ ...s, uses, text, why, ...("match" in p ? { foundM: Math.round(p.match.lengthM), shape: p.match.shape, edges: p.match.edges.map((e) => [e.id, e.roadClass, e.speedKph, Math.round(e.lengthM)]) } : { traceM: Math.round(lineLengthM((await v.trace([s.from, s.to], { searchRadiusM: 50, breakageDistanceM: 80000 }))?.shape ?? [])) }) });
}
writeFileSync(out, JSON.stringify(rows));
console.log(items.length, "reports,", seen.size, "distinct directed stretches");
console.table(reasons);

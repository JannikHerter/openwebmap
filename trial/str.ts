// Matches every segment as drawn and turned round; how far the match is from the line, and on which side.
import { readFileSync, writeFileSync } from "node:fs";
import { Matcher } from "../apps/traffic/src/matcher.ts";
import { distanceToLineM, lineLengthM } from "../apps/traffic/src/polyline.ts";
import { ValhallaClient } from "../apps/traffic/src/valhalla.ts";
type P = [number, number];
const F = JSON.parse(readFileSync(new URL("./str.geojson", import.meta.url), "utf8")).features;
const m = new Matcher(new ValhallaClient("http://localhost:8002", "trial"), `/tmp/str-${Date.now()}.sqlite`);
const run = (line: P[]) => m.match({ coords: line, options: { searchRadiusM: 25, breakageDistanceM: 3000 }, expectedLengthM: lineLengthM(line) });
const off = (line: P[], shape?: P[]) => shape && line.reduce((s, p) => s + distanceToLineM(p, shape), 0) / line.length;
const rows = [];
const count: Record<string, number> = {};
for (const f of F) {
  const line = f.geometry?.coordinates as P[] | undefined;
  const p = f.properties;
  if (!line || /^cycl/i.test(p.name ?? "")) continue;
  const [a, b] = [await run(line), await run(line.toReversed() as P[])];
  const [x, y] = [off(line, a?.shape as P[]), off(line, b?.shape as P[])];
  const main = (a ?? b)?.edges.some((e) => ["motorway", "trunk", "primary"].includes(e.roadClass ?? "")) ? "main road" : "street";
  const k = `${main}: ${a ? (b ? "both ways" : "only as drawn") : b ? "only turned round" : "neither"}`;
  count[k] = (count[k] ?? 0) + 1;
  rows.push({ id: p.ident, name: p.name, k, off: x, offTurned: y, line, shape: a?.shape, turned: b?.shape, edges: (a ?? b)?.edges.map((e) => [e.id, e.roadClass, e.speedKph, e.speedLimitKph]) });
}
writeFileSync("out/str.json", JSON.stringify(rows));
console.table(count);
const o = rows.flatMap((r) => (r.off === undefined ? [] : [r.off])).sort((a, b) => a - b);
console.log("mean distance m: median", o[o.length >> 1], "p95", o[Math.floor(o.length * 0.95)], "max", o.at(-1));

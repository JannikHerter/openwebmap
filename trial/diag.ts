// node trial/diag.ts <source>: for the stretches with a closure or queue that aren't placed, the roads of the trace, with and without the points in between.
import { directionsOf, type StretchItem } from "../apps/traffic/src/sources/stretches.ts";
import { placeStretch, stretchKey, roadKey } from "../apps/traffic/src/stretch.ts";
import { distanceToLineM } from "../apps/traffic/src/polyline.ts";
import { ValhallaClient } from "../apps/traffic/src/valhalla.ts";
const { items } = (await import(`./${process.argv[2]}-items.ts`)) as { items: StretchItem[] };
const v = new ValhallaClient("http://localhost:8002", "trial");
const seen = new Set<string>();
for (const i of items) {
  if (!i.stretch) continue;
  for (const s of directionsOf(i.stretch)) {
    const k = stretchKey(s);
    if (seen.has(k)) continue;
    seen.add(k);
    const p = await placeStretch(v, s);
    if (!("rejected" in p) || p.rejected === "too long" || (p.rejected === "no match" && s.from[1] < 45.4)) continue;
    console.log(`\n## ${p.rejected} | ${i.event.description[0]?.slice(0, 110)} | L ${s.lengthM} | ${s.from} > ${s.to}`);
    for (const [what, pts] of [["via", [s.from, ...(s.via ?? []), s.to]], ["ends", [s.from, s.to]]] as const) {
      const t = await v.trace(pts, { searchRadiusM: 50, breakageDistanceM: 60000 });
      if (!t) { console.log(what, "nothing"); continue; }
      const parts: { n: string; m: number; c: number }[] = [];
      let prev: number | undefined;
      for (const e of t.edges) {
        const n = e.names.some((x) => roadKey(x) === roadKey(s.road ?? "")) ? "=" : `${e.roadClass}:${e.names.join("/") || "-"}`;
        const jump = prev !== undefined && e.beginShapeIndex > prev ? "JUMP " : "";
        prev = e.endShapeIndex;
        const last = parts.at(-1);
        if (last && last.n === jump + n) { last.m += e.lengthM; last.c++; } else parts.push({ n: jump + n, m: e.lengthM, c: 1 });
      }
      console.log(what, Math.round(t.lengthM), parts.map((x) => `${x.n} ${Math.round(x.m)}`).join(" > "));
      console.log("  off", pts.map((x) => Math.round(distanceToLineM(x, t.shape))).join(" "));
    }
  }
}

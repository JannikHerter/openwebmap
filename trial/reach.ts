// What main's travel-time area by public transport costs around Paris, against other cities, and what others' plans notice.
// node reach.ts <checkout of main> <motis url>
const [root, base] = process.argv.slice(2) as [string, string];
const { Motis } = await import(`${root}/apps/transit/src/motis.ts`);
const { reachedStops } = await import(`${root}/apps/transit/src/reach.ts`);
const { reachAreas } = await import(`${root}/apps/transit/src/reach-area.ts`);
const { distanceM } = await import(`${root}/apps/transit/src/geo.ts`);
const motis = new Motis(base);
const walkSpeed = 1.4;
// (no router here: the straight line and 30 %)
const valhalla = {
  walkSpeed,
  matrix: async (from: any[], to: any[]) => from.map((f) => to.map((t) => ({ timeS: (distanceM(f, t) * 1.3) / walkSpeed, distanceM: 0 }))),
};
const time = Date.parse("2026-12-29T08:00:00Z");
const places: Record<string, [number, number]> = {
  "Paris Châtelet": [48.8586, 2.3472], "Paris Gare du Nord": [48.8803, 2.3553], "La Défense": [48.8918, 2.238],
  Versailles: [48.8, 2.129], "Berlin Hbf": [52.5251, 13.3694], "Frankfurt Hbf": [50.1072, 8.6638], "Zürich HB": [47.3782, 8.5402],
  "Amsterdam C": [52.3789, 4.9003], Toulouse: [43.6113, 1.4537],
};
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] as number;
const q90 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.9)] as number;
async function area(from: { lat: number; lon: number }, contours: number[]) {
  const t0 = performance.now();
  const asks: number[] = [];
  const turn = async (ask: () => Promise<any>) => { const t = performance.now(); try { return await ask(); } finally { asks.push(performance.now() - t); } };
  const stops = await reachedStops({ motis, valhalla, turn }, { from, time, maxS: Math.max(...contours) * 60 });
  if (typeof stops === "string") return { ms: performance.now() - t0, asks, stops: 0, none: stops, kB: 0 };
  const areas = await reachAreas(from, stops, contours, walkSpeed);
  return { ms: performance.now() - t0, asks, stops: stops.length, kB: Math.round(JSON.stringify(areas).length / 1024) };
}
console.log("place | contours | s (3 runs) | searches | ms per search, median / longest | stops | kB");
for (const contours of [[10, 20, 30], [20, 40, 60], [30, 60, 90]])
  for (const [name, [lat, lon]] of Object.entries(places)) {
    const runs = [];
    for (let i = 0; i < 3; i++) runs.push(await area({ lat, lon }, contours));
    const last = runs.at(-1) as any;
    console.log([name, contours.join(","), runs.map((r) => (r.ms / 1000).toFixed(1)).join(" "), last.asks.length,
      `${Math.round(med(last.asks))} / ${Math.round(Math.max(...last.asks))}`, last.stops, last.kB, last.none ?? ""].join(" | "));
  }
// Others' plans, from stop to stop, while areas are asked one after the other
const ids: string[] = [];
for (const [lat, lon] of Object.values(places)) { const s = await motis.stopsNear({ lat, lon }, 400); ids.push(...s.slice(0, 3).map((x: any) => x.stopId)); }
const pairs = ids.flatMap((a, i) => [ids[(i + 1) % ids.length], ids[(i + 7) % ids.length]].map((b) => [a, b] as const));
async function plans() {
  const ms: number[] = [];
  for (const [a, b] of [...pairs, ...pairs]) {
    const t = performance.now();
    const r = await fetch(`${base}/api/v6/plan?${new URLSearchParams({ fromPlace: a as string, toPlace: b as string, time: new Date(time).toISOString() })}`);
    await r.text();
    if (r.ok) ms.push(performance.now() - t);
  }
  return ms;
}
await plans();
const say = (what: string, ms: number[]) => console.log(`${what}: ${ms.length} plans, median ${Math.round(med(ms))} ms, 90 % ${Math.round(q90(ms))} ms`);
say("alone", await plans());
for (const name of ["Berlin Hbf", "Paris Châtelet"]) for (const contours of [[20, 40, 60], [30, 60, 90]]) {
  let on = true, n = 0;
  const [lat, lon] = places[name] as [number, number];
  const loop = (async () => { while (on) { await area({ lat, lon }, contours); n++; } })();
  const ms = await plans(); on = false; await loop;
  say(`next to areas of ${name}, ${contours.at(-1)} min (${n} of them)`, ms);
}
say("alone again", await plans());

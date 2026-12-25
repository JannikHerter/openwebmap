// boardsfar.ts PORT zone.json OUT DAY…: boards with the old and the new rule for long-distance trains that two files have at different times.
// What goes, and is its train still there? Whole days, and pages of 40 rows as the apps get them.
import { readFileSync, writeFileSync } from "node:fs";
import { departures } from "../apps/transit/src/departures.ts";
import { departures as before } from "../apps/transit/src/departures-old.ts";
import { nameTrains } from "../apps/transit/src/names.ts";
const [port = "", zone = "", out = "", ...days] = process.argv.slice(2);
const FAR = new Set(["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL"]);
const at = (r: any) => Date.parse(r.place.scheduledDeparture), feed = (r: any) => r.tripId.split("_")[2], no = (r: any) => r.tripShortName?.match(/(?:^|\D)0*([1-9]\d*)$/)?.[1];
async function part(c: string, from: number, sec: number): Promise<any[]> {
  const q = new URLSearchParams({ center: c, radius: "150", time: new Date(from).toISOString(), arriveBy: "false", direction: "LATER", n: "1", window: `${sec}` });
  const r = await fetch(`http://127.0.0.1:${port}/api/v6/stoptimes?${q}`);
  if (r.status === 422 && sec > 240) return [...(await part(c, from, sec / 2)), ...(await part(c, from + sec * 500, sec / 2))];
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return ((await r.json()) as any).stopTimes.filter((x: any) => x.place.scheduledDeparture && at(x) >= from && at(x) < from + sec * 1000);
}
const p = (r: any) => `${feed(r)} ${r.displayName ?? r.routeShortName}[${no(r) ?? ""}] ${r.tripFrom?.name} > ${r.tripTo?.name} "${r.headsign}" ${r.place.scheduledDeparture.slice(0, 16)} tr ${r.place.scheduledTrack ?? "-"}`;
const T = { boards: 0, rows: 0, gone: 0, lost: 0, otherRowsChanged: 0, pairsLeft: 0, pageGone: 0, pageLost: 0, pageOtherTime: 0, shown: {} as Record<string, number> }, list: any[] = [];
const count = (l: any[]) => { const m = new Map<string, number>(); for (const r of l) m.set(p(r), (m.get(p(r)) ?? 0) + 1); return m; };
function look(rows: any[], page: boolean) {
  const A = before(rows) as any[], B = departures(rows) as any[], ids = new Set(B.map((r) => r.tripId + r.place.stopId)), gone = A.filter((r) => !ids.has(r.tripId + r.place.stopId));
  const near = (r: any) => B.filter((o) => FAR.has(o.mode) && no(o) === no(r) && Math.abs(at(o) - at(r)) <= 2400000);
  const lost = gone.filter((r) => !near(r).length);
  return { A, B, gone, near, lost };
}
const jobs = days.flatMap((d) => (JSON.parse(readFileSync(zone, "utf8")) as number[][]).map((z) => [z, d] as const));
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let j = jobs.pop(); j; j = jobs.pop()) {
    const [z, day] = j, rows = await part(z.join(","), Date.parse(`${day}T00:00:00Z`), 86400); nameTrains(rows); rows.sort((x, y) => at(x) - at(y));
    const { A, B, gone, near, lost } = look(rows, false); T.boards++; T.rows += A.length; T.gone += gone.length; T.lost += lost.length;
    const a = count(A.filter((r) => !FAR.has(r.mode))), b = count(B.filter((r) => !FAR.has(r.mode))); for (const [k, v] of a) if (b.get(k) !== v) T.otherRowsChanged++;
    const times = new Map<string, number>();
    for (const r of gone) { const s = near(r)[0]; if (s) { times.set(`${no(r)}`, at(s)); const k = `${feed(s)} instead of ${feed(r)}`; T.shown[k] = (T.shown[k] ?? 0) + 1; } list.push({ at: rows[0].place.name, day, gone: p(r), shown: s && p(s), min: s && (at(s) - at(r)) / 60000 }); }
    // the destination a train had in one of the listings, and now
    const end = (r: any) => (r.tripTo ? [r.tripTo.lat, r.tripTo.lon] : [0, 0]), km = (x: number[], y: number[]) => Math.hypot((x[0]! - y[0]!) * 111.2, (x[1]! - y[1]!) * 111.2 * Math.cos((x[0]! * Math.PI) / 180));
    const now = new Map(B.map((r) => [r.tripId + r.place.stopId, r]));
    for (const r of rows) if (FAR.has(r.mode) && no(r)) { const s = near(r)[0]; if (s && km(end(r), end(s)) > 1 && !B.some((o) => o.tripId === r.tripId)) list.push({ ends: true, day, at: r.place.name, was: p(r), now: near(r).map(p) }); }
    for (const r of A) { const s = now.get(r.tripId + r.place.stopId); if (s && s.headsign !== r.headsign) list.push({ sign: true, day, was: p(r), now: p(s) }); }
    const F = B.filter((r) => FAR.has(r.mode) && no(r)); F.forEach((r, i) => { for (const o of F.slice(i + 1)) if (no(o) === no(r) && feed(o) !== feed(r) && Math.abs(at(o) - at(r)) <= 2400000) { T.pairsLeft++; list.push({ left: true, day, a: p(r), b: p(o) }); } });
    for (let i = 0; i < rows.length; i += 40) { const g = look(rows.slice(i, i + 40), true); T.pageGone += g.gone.length; T.pageLost += g.lost.length; for (const r of g.gone) { const s = g.near(r)[0], w = times.get(`${no(r)}`); if (s && w !== undefined && w !== at(s)) { T.pageOtherTime++; list.push({ page: true, day, at: rows[0].place.name, gone: p(r), shown: p(s) }); } } }
  }
}));
console.log(T); for (const l of list) console.log(JSON.stringify(l));
writeFileSync(out, JSON.stringify({ T, list }));

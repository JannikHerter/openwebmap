// parts.ts PORT OUT DAY…: whole-day boards with the rule for a train that one file has in parts and another whole, and without it.
// Every row that goes: are all its stops in the row that stays, at the same minutes?
import { readFileSync, writeFileSync } from "node:fs";
import { departures } from "../apps/transit/src/departures.ts";
import { departures as before } from "../apps/transit/src/departures-old.ts";
import { nameTrains } from "../apps/transit/src/names.ts";
const [port = "", out = "", ...days] = process.argv.slice(2);
const get = async (path: string, q: Record<string, string>) => fetch(`http://127.0.0.1:${port}/api/${path}?${new URLSearchParams(q)}`);
const zone = (f: string) => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8")) as [number, number][];
const km = (a: any, b: any) => Math.hypot((a.lat - b.lat) * 111.2, (a.lon - b.lon) * 111.2 * Math.cos((a.lat * Math.PI) / 180));
const places: [number, number][] = [];
for (const z of [...zone("zone-far.json"), ...zone("zone-g.json")]) if (!places.some((p) => km({ lat: p[0], lon: p[1] }, { lat: z[0], lon: z[1] }) < 0.1)) places.push(z);
const at = (r: any) => Date.parse(r.place.scheduledDeparture ?? r.place.scheduledArrival), feed = (r: any) => r.tripId.split("_")[2], no = (r: any) => r.tripShortName?.match(/(?:^|\D)0*([1-9]\d*)$/)?.[1];
const key = (r: any) => `${r.tripId} ${r.place.stopId} ${at(r)}`;
const p = (r: any) => `${feed(r)} ${r.mode} ${r.displayName ?? r.routeShortName}[${no(r) ?? ""}] ${r.tripFrom?.name} > ${r.tripTo?.name} "${r.headsign}"`;
async function part(c: string, arrive: boolean, from: number, sec: number): Promise<any[]> {
  const r = await get("v6/stoptimes", { center: c, radius: "150", time: new Date(from).toISOString(), arriveBy: `${arrive}`, direction: "LATER", n: "1", window: `${sec}` });
  if (r.status === 422 && sec > 240) return [...(await part(c, arrive, from, sec / 2)), ...(await part(c, arrive, from + sec * 500, sec / 2))];
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return ((await r.json()) as any).stopTimes.filter((x: any) => at(x) >= from && at(x) < from + sec * 1000);
}
const trips = new Map<string, Promise<any[] | undefined>>();
const calls = (id: string) => {
  if (!trips.has(id)) trips.set(id, get("v6/trip", { tripId: id }).then(async (r) => {
    if (!r.ok) return;
    const legs = ((await r.json()) as any).legs as any[];
    return legs.flatMap((l) => [l.from, ...(l.intermediateStops ?? []), l.to]);
  }));
  return trips.get(id)!;
};
/** The calls of a that b doesn't have: within 1 km (two files' stations), a minute apart at most. */
const close = (x?: string, y?: string) => x && y && Math.abs(Date.parse(x) - Date.parse(y)) <= 60000;
const lacks = (a: any[], b: any[]) => a.filter((s) => !b.some((o) => km(s, o) < 1 && (close(s.scheduledDeparture, o.scheduledDeparture) || close(s.scheduledArrival, o.scheduledArrival) || close(s.scheduledArrival, o.scheduledDeparture) || close(s.scheduledDeparture, o.scheduledArrival))));
/** The calls that matter to people here: those after it on a board of departures, those before it on one of arrivals. */
const side = (c: any[], r: any, arrive: boolean) => {
  const i = c.findIndex((s) => km(s, r.place) < 1 && (close(s.scheduledDeparture, r.place.scheduledDeparture) || close(s.scheduledArrival, r.place.scheduledArrival)));
  return i < 0 ? c : arrive ? c.slice(0, i + 1) : c.slice(i);
};
const meet = (a: any, b: any) => close(a.place.scheduledDeparture, b.place.scheduledDeparture) || close(a.place.scheduledArrival, b.place.scheduledArrival);
const T = { places: places.length, boards: 0, rows: 0, rowsNew: 0, gone: 0, noRowLeft: 0, changedOthers: 0, sameFileTwiceLeft: 0 }, pairs = new Map<string, any>();
const jobs = days.flatMap((d) => places.flatMap((z) => [false, true].map((arrive) => [z, d, arrive] as const)));
const left = new Map<string, number>();
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let j = jobs.pop(); j; j = jobs.pop()) {
    const [z, day, arrive] = j, rows = await part(z.join(","), arrive, Date.parse(`${day}T00:00:00Z`), 86400);
    if (!rows.length) continue;
    nameTrains(rows); rows.sort((x, y) => at(x) - at(y));
    const A = before(rows) as any[], B = departures(rows, arrive) as any[], kept = new Map(B.map((r) => [key(r), r]));
    T.boards++; T.rows += A.length; T.rowsNew += B.length;
    const gone = A.filter((r) => !kept.has(key(r)));
    T.gone += gone.length;
    const touched = new Set<string>();
    for (const g of gone) {
      const inFile = rows.filter((r) => r !== g && r.tripId !== g.tripId && no(r) === no(g) && feed(r) === feed(g) && meet(r, g));
      const s = B.find((r) => no(r) === no(g) && meet(r, g));
      if (!s) { T.noRowLeft++; console.log("NO ROW LEFT", day, z.join(","), p(g)); continue; }
      touched.add(key(s));
      const k = `${p(g)}  =>  ${p(s)}`, e = pairs.get(k) ?? { n: 0, days: new Set(), where: new Set(), g: g.tripId, s: s.tripId, lack: [] };
      pairs.set(k, e); // (before the first await: four workers share the map)
      e.n++; e.days.add(day); e.where.add(g.place.name);
      const [a, b] = await Promise.all([calls(g.tripId), calls(s.tripId)]);
      if (!a || !b) e.lack.push("no trip page");
      else for (const x of lacks(side(a, g, arrive), b)) e.lack.push(`${x.name} ${x.scheduledArrival ?? x.scheduledDeparture}`);
      const own = await Promise.all(inFile.map((r) => calls(r.tripId)));
      if (a && inFile.length && !own.some((c) => c && !lacks(side(a, g, arrive), c).length)) e.file = true;
      if (!inFile.length) e.joined = true;
    }
    for (const r of A) { const n = kept.get(key(r)); if (n && !touched.has(key(r)) && JSON.stringify(n) !== JSON.stringify(r)) T.changedOthers++; }
    for (const [i, r] of B.entries()) if (no(r) && !['BUS','COACH','TRAM','SUBWAY','FERRY'].includes(r.mode)) for (const o of B.slice(i + 1)) { if (at(o) - at(r) > 60000) break; if (o.mode === "BUS") continue; if (no(o) === no(r) && B.some((x) => x !== r && x !== o && no(x) === no(r) && Math.abs(at(x) - at(r)) <= 60000)) { T.sameFileTwiceLeft++; const k = [r, o].map(p).join("  ||  "); left.set(k, (left.get(k) ?? 0) + 1); } }
  }
}));
const list = [...pairs].map(([k, e]) => ({ k, n: e.n, days: [...e.days], where: [...e.where], lack: [...new Set(e.lack)], file: e.file, joined: e.joined })).sort((a, b) => b.lack.length - a.lack.length || b.n - a.n);
console.log(T, "pairs", list.length, "with a stop the other lacks", list.filter((e) => e.lack.length).length, "| not whole in its own file:", list.filter((e) => e.file).length, "| gone though its file has it once:", list.filter((e) => e.joined).length);
for (const e of list) console.log(`${e.file ? "NOT IN ITS FILE " : ""}${e.joined ? "JOINED " : ""}${e.lack.length ? "LACKS " + e.lack.slice(0, 6).join("; ") + " | " : ""}${e.n} rows, ${e.days.length} days, ${e.where.slice(0, 5).join(", ")}${e.where.length > 5 ? " …" : ""}: ${e.k}`);
console.log("\nstill three or more:"); for (const [k, n] of [...left].sort((a, b) => b[1] - a[1]).slice(0, 80)) console.log(n, k);
writeFileSync(out, JSON.stringify({ T, list, left: [...left] }));

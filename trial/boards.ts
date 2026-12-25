// boards.ts TODAY NEW zone.json OUT DAY…: whole-day boards at places near the border as the apps ask for them (150 m), put through
// our own board code (apps/transit/src/departures.ts): is every departure of today's boards there, and none twice?
import { readFileSync, writeFileSync } from "node:fs";
import { departures } from "../apps/transit/src/departures.ts";
import { nameTrains } from "../apps/transit/src/names.ts";
const [today = "", neu = "", zone = "", out = "", ...days] = process.argv.slice(2);
const RAIL = new Set(["REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN", "HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL"]);
const n = (s?: string) => (s ?? "").replace(/^\D*0*(?=\d)/, "").toLowerCase();
const at = (r: any) => Date.parse(r.place.scheduledDeparture), feed = (r: any) => r.tripId.split("_")[2];
const kind = (r: any) => (RAIL.has(r.mode) ? "rail" : r.mode === "COACH" ? "BUS" : r.mode);
const starts = (r: any) => { const m = r.tripId.match(/^(\d{4})(\d\d)(\d\d)_(\d\d):(\d\d)/).slice(1).map(Number); return Date.UTC(m[0], m[1] - 1, m[2], m[3], m[4]); };
const no = (r: any) => (r.tripShortName ? n(r.tripShortName) : "");
const same = (a: any, b: any) => kind(a) === kind(b) && (n(a.routeShortName) === n(b.routeShortName) || (no(a).length > 2 && no(a) === no(b)));
async function part(port: string, at0: string, from: number, sec: number): Promise<any[]> {
  const q = new URLSearchParams({ center: at0, radius: "150", time: new Date(from).toISOString(), arriveBy: "false", direction: "LATER", n: "1", window: `${sec}` });
  const r = await fetch(`http://127.0.0.1:${port}/api/v6/stoptimes?${q}`);
  // (at most 200 departures at once)
  if (r.status === 422 && sec > 240) return [...(await part(port, at0, from, sec / 2)), ...(await part(port, at0, from + sec * 500, sec / 2))];
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return ((await r.json()) as any).stopTimes.filter((x: any) => x.place.scheduledDeparture && at(x) >= from && at(x) < from + sec * 1000); // (n=1 brings the next one, however late, when there is none)
}
async function board(port: string, [la, lo]: number[], day: string) {
  const rows = await part(port, `${la},${lo}`, Date.parse(`${day}T03:00:00Z`), 76800); nameTrains(rows);
  return rows;
}
function twice(rows: any[]) {
  const o: [any, any][] = [], by = new Map<number, any[]>();
  for (const r of rows) { const m = at(r) / 60000; for (const d of [-1, 0, 1]) for (const p of by.get(m + d) ?? []) if (feed(p) !== feed(r) && same(p, r) && Math.abs(starts(p) - starts(r)) <= 60000) o.push([p, r]); by.set(m, [...(by.get(m) ?? []), r]); }
  return o;
}
const T = { boards: 0, today: 0, missing: 0, "a minute or two off": 0, twiceBefore: 0, twiceRaw: 0, twiceShown: 0 }, miss: Record<string, any> = {}, dup: Record<string, any> = {};
const jobs = days.flatMap((d) => (JSON.parse(readFileSync(zone, "utf8")) as number[][]).map((z) => [z, d] as const));
const p = (r: any) => `${feed(r)} ${r.mode} ${r.routeShortName}[${r.tripShortName ?? ""}] to ${r.headsign} ${r.place.scheduledDeparture} ${r.place.name} (from ${r.tripId.slice(9, 14)})`;
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let j = jobs.pop(); j; j = jobs.pop()) {
    const [z, day] = j, [a, b] = [await board(today, z, day), await board(neu, z, day)], A = departures(a) as any[], B = departures(b) as any[];
    T.boards++; T.today += A.length;
    for (const r of A) {
      const off = Math.min(...B.filter((o) => same(o, r)).map((o) => Math.abs(at(o) - at(r)) / 60000), 99);
      if (off > 2) { T.missing++; const k = `${feed(r)} ${r.agencyName} ${r.routeShortName}`; miss[k] ??= { n: 0, eg: p(r), near: B.filter((o) => kind(o) === kind(r) && Math.abs(at(o) - at(r)) <= 900000).slice(0, 5).map(p), raw: b.filter((o: any) => same(o, r) && Math.abs(at(o) - at(r)) <= 900000).slice(0, 4).map(p) }; miss[k].n++; } else if (off > 0) T["a minute or two off"]++;
    }
    T.twiceBefore += twice(A).length; T.twiceRaw += twice(b).length;
    for (const [x, y] of twice(B)) { T.twiceShown++; const k = `${feed(x)}/${feed(y)} ${x.routeShortName}/${y.routeShortName}`; dup[k] ??= { n: 0, eg: [p(x), p(y)], from: [x, y].map((r) => [r.place.stopId, r.place.lat, r.place.lon, r.tripFrom, r.tripTo].map((v: any) => (v?.stopId ? [v.name, v.lat, v.lon] : v))) }; dup[k].n++; }
  }
}));
console.log(T);
for (const [t, o] of [["missing", miss], ["twice", dup]] as const) { console.log(`\n${t}:`); for (const [k, v] of Object.entries(o).sort((x, y) => y[1].n - x[1].n).slice(0, 40)) console.log("  ", v.n, k, JSON.stringify(v)); }
writeFileSync(out, JSON.stringify({ T, miss, dup }));

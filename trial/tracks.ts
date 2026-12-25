// tracks.ts TODAY NEW zone.json OUT DAY…: do today's departures keep their platform, feed, headsign and stop?
// Copied from boards.ts:: whole-day boards at places near the border as the apps ask for them (150 m), put through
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
// strictly: the same number of departures with the same time, line, number, direction, feed, stop, platform, wheelchair and bicycle flag
const T: Record<string, number> = { boards: 0, today: 0, withTrack: 0, gone: 0 }, eg: Record<string, string[]> = {};
const F: Record<string, (r: any) => any> = { time: (r) => r.place.scheduledDeparture, line: (r) => `${r.mode} ${r.routeShortName} ${r.tripShortName ?? ""} ${r.agencyName}`, headsign: (r) => r.headsign, stop: (r) => r.place.stopId, track: (r) => r.place.scheduledTrack ?? r.place.track ?? "", flags: (r) => `${r.wheelchairAccessible} ${r.bikesAllowed} ${r.pickupDropoffType} ${r.routeColor}` };
const show = (r: any) => `${r.tripId.slice(0, 90)} | ${Object.values(F).map((f) => f(r)).join(" | ")}`;
const jobs = days.flatMap((d) => (JSON.parse(readFileSync(zone, "utf8")) as number[][]).map((z) => [z, d] as const));
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let j = jobs.pop(); j; j = jobs.pop()) {
    const [z, day] = j, [a, b] = [await board(today, z, day), await board(neu, z, day)]; T.boards++; T.today += a.length; T.new = (T.new ?? 0) + b.length;
    const left = new Map<string, any[]>(), key = (r: any) => JSON.stringify(Object.values(F).map((f) => f(r))); for (const r of b) left.set(key(r), [...(left.get(key(r)) ?? []), r]);
    const rest = a.filter((r: any) => { if (F.track!(r)) T.withTrack!++; const l = left.get(key(r)); return !l?.pop(); }), more = [...left.values()].flat();
    for (const r of rest) { // the closest of those that are left over: what is another?
      const o = more.filter((x) => F.time!(x) === F.time!(r) && x.mode === r.mode).map((x) => [Object.values(F).filter((f) => f(x) === f(r)).length, x] as const).sort((x, y) => y[0] - x[0])[0];
      if (!o) { T.gone!++; (eg.gone ??= []).length < 25 && eg.gone.push(show(r)); continue; }
      more.splice(more.indexOf(o[1]), 1); const k = `other ${Object.keys(F).filter((n) => F[n]!(o[1]) !== F[n]!(r)).join(", ")}`; T[k] = (T[k] ?? 0) + 1; (eg[k] ??= []).length < 25 && eg[k].push(`${show(r)}\n      -> ${show(o[1])}`);
    }
    for (const r of more) { T.added = (T.added ?? 0) + 1; (eg.added ??= []).length < 25 && eg.added.push(show(r)); }
  }
}));
console.log(T); for (const [k, v] of Object.entries(eg)) console.log(`\n${k}: ${T[k]}\n   ${v.join("\n   ")}`);
writeFileSync(out, JSON.stringify({ T, eg }));

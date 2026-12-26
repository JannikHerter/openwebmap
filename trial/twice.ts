// twice.ts PORT OUT DAY…: what a passenger sees twice at the stations SNCB shares with its neighbours. Whole-day boards as the apps ask for
// them (150 m), put through our own board code (names, then the rule for trains that two files have), and trips across the borders.
import { writeFileSync } from "node:fs";
import { departures } from "../apps/transit/src/departures.ts";
import { nameTrains } from "../apps/transit/src/names.ts";
const [port = "", out = "", ...days] = process.argv.slice(2);
const P: Record<string, [number, number]> = { "Brussels-Midi": [50.8358, 4.3364], "Antwerpen-Centraal": [51.2172, 4.4211], "Liège-Guillemins": [50.6243, 5.5668], "Gent-Sint-Pieters": [51.0362, 3.7108],
  Luxembourg: [49.5999, 6.1342], Roosendaal: [51.5405, 4.4586], Maastricht: [50.85, 5.7054], "Aachen Hbf": [50.7678, 6.0912], "Lille-Flandres": [50.6369, 3.0706], "Lille-Europe": [50.639, 3.0756], Mouscron: [50.7409, 3.2282], Tournai: [50.6133, 3.3969], Arlon: [49.6796, 5.8095], Namur: [50.4687, 4.8622], Kortrijk: [50.8245, 3.2645], "Köln Hbf": [50.943, 6.9589], "Amsterdam C": [52.3791, 4.9003] };
const BOARDS = Object.keys(P).slice(0, 11);
const TRIPS = [["Brussels-Midi", "Antwerpen-Centraal"], ["Namur", "Lille-Flandres"], ["Luxembourg", "Arlon"], ["Luxembourg", "Brussels-Midi"], ["Aachen Hbf", "Liège-Guillemins"], ["Maastricht", "Liège-Guillemins"], ["Roosendaal", "Antwerpen-Centraal"], ["Kortrijk", "Lille-Flandres"], ["Tournai", "Lille-Flandres"], ["Gent-Sint-Pieters", "Lille-Flandres"], ["Brussels-Midi", "Amsterdam C"], ["Brussels-Midi", "Köln Hbf"]] as const;
const RAIL = new Set(["REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN", "HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL"]);
const get = async (path: string, body?: unknown): Promise<any> => {
  const r = await fetch(`http://127.0.0.1:${port}/api${path}`, body ? { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {});
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${await r.text()}`), { status: r.status });
  return r.json();
};
const feed = (r: any) => r.tripId.split("_")[2], num = (r: any) => (r.tripShortName ?? "").match(/0*([1-9]\d*)$/)?.[1] ?? "";
const m = (a?: any, b?: any) => (a?.lat === undefined || b?.lat === undefined ? 1e9 : Math.hypot((a.lat - b.lat) * 111195, (a.lon - b.lon) * 111195 * Math.cos((a.lat * Math.PI) / 180)));
const show = (r: any) => `${feed(r)} ${r.mode} ${r.displayName ?? r.routeShortName}[${r.tripShortName ?? ""}] ${r.tripFrom?.name} > ${r.tripTo?.name} "${r.headsign}" ${(r.place.scheduledDeparture ?? r.place.scheduledArrival).slice(11, 16)} pl.${r.place.scheduledTrack ?? "-"}`;
async function part(c: string, from: number, sec: number, arr: boolean): Promise<any[]> {
  const q = new URLSearchParams({ center: c, radius: "150", time: new Date(from).toISOString(), arriveBy: `${arr}`, direction: "LATER", n: "1", window: `${sec}`, language: "fr" });
  const t = (x: any) => Date.parse((arr ? x.place.scheduledArrival : x.place.scheduledDeparture) ?? "");
  try { return (await get(`/v6/stoptimes?${q}`)).stopTimes.filter((x: any) => t(x) >= from && t(x) < from + sec * 1000); }
  catch (e: any) { if (e.status !== 422 || sec <= 240) throw e; return [...(await part(c, from, sec / 2, arr)), ...(await part(c, from + sec * 500, sec / 2, arr))]; }
}
/** Pairs of rows that a passenger takes for one train (or bus): why they look the same. */
function pairs(rows: any[], arr: boolean) {
  const t = (x: any) => Date.parse(arr ? x.place.scheduledArrival : x.place.scheduledDeparture) / 60000, o: [string, any, any][] = [];
  const s = rows.map((r) => ({ r, t: t(r), rail: RAIL.has(r.mode) })).sort((a, b) => a.t - b.t);
  for (const [i, a] of s.entries()) for (const b of s.slice(i + 1)) {
    const gap = b.t - a.t; if (gap > 40) break;
    const own = feed(a.r) === feed(b.r); if (![a, b].some((x) => feed(x.r) === "be-sncb") && own) continue;
    const ends = m(a.r.tripTo, b.r.tripTo) < 1500 && m(a.r.tripFrom, b.r.tripFrom) < 1500, end = m(a.r.tripTo, b.r.tripTo) < 1500 || m(a.r.tripFrom, b.r.tripFrom) < 1500;
    const same = num(a.r).length > 2 && num(a.r) === num(b.r);
    if (own) { if (gap === 0 && ends) o.push([same ? "own file, same number" : "own file, two numbers", a.r, b.r]); continue; }
    if (a.rail && b.rail) { if (same) o.push([`two files, same number, ${gap <= 1 ? "same minute" : `${gap <= 5 ? "2-5" : "6-40"} min apart`}`, a.r, b.r]); else if (gap <= 1 && end) o.push(["two files, other number, same minute and an end", a.r, b.r]); }
    else if (!a.rail && !b.rail && gap <= 1 && ends) o.push(["two files, buses, same minute and ends", a.r, b.r]);
  }
  return o;
}
const res: any = { boards: {}, trips: [] }, ex: Record<string, Set<string>> = {}, lines: string[] = [];
const jobs = BOARDS.flatMap((b) => days.flatMap((d) => [false, true].map((arr) => [b, d, arr] as const)));
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let j = jobs.pop(); j; j = jobs.pop()) {
    const [b, day, arr] = j, rows = await part(P[b]!.join(","), Date.parse(`${day}T03:00:00Z`), 76800, arr);
    // (our code changes the rows: what MOTIS says is counted on a copy)
    const raw = structuredClone(rows); nameTrains(rows); const shown = departures(rows as any, arr) as any[];
    const per: Record<string, number> = {}; for (const r of shown) if (RAIL.has(r.mode)) per[feed(r)] = (per[feed(r)] ?? 0) + 1;
    const c = (l: [string, any, any][]) => { const n: Record<string, number> = {}; for (const [k] of l) n[k] = (n[k] ?? 0) + 1; return n; };
    const left = pairs(shown, arr);
    for (const [k, x, y] of left) (ex[`${k} | ${feed(x)} ${x.mode} ${x.routeShortName} / ${feed(y)} ${y.mode} ${y.routeShortName}`] ??= new Set()).add(`${b} ${day} ${arr ? "arr" : "dep"}: ${show(x)} || ${show(y)}`);
    lines.push(`${b} | ${day} | ${arr ? "arrivals" : "departures"} | ${rows.length} rows, ${shown.length} shown, trains ${JSON.stringify(per)} | MOTIS: ${JSON.stringify(c(pairs(raw, arr)))} | shown: ${JSON.stringify(c(left))}`);
    res.boards[`${b} ${day} ${arr}`] = { raw: c(pairs(raw, arr)), shown: c(left) };
  }
}));
for (const l of lines.sort()) console.log(l);
console.log("\nleft on the boards:"); for (const [k, v] of Object.entries(ex).sort((a, b) => b[1].size - a[1].size)) { console.log(`  ${v.size} ${k}`); for (const e of [...v].slice(0, 3)) console.log(`      ${e}`); }
const around = async ([la, lo]: [number, number]) => { const s = await get(`/v6/map/stops?min=${la - 0.004},${lo - 0.006}&max=${la + 0.004},${lo + 0.006}&grouped=false`); return s.map((x: any) => ({ stopId: x.stopId, duration: 120, mode: "WALK" })); };
console.log("\ntrips:");
for (const [a, b] of TRIPS) for (const day of days) {
  const [from, to] = [await around(P[a]!), await around(P[b]!)]; let n = 0, twice = 0; const eg: string[] = [];
  for (const h of ["05", "07", "11", "15", "17"]) {
    const q = new URLSearchParams({ fromPlace: P[a]!.join(","), toPlace: P[b]!.join(","), time: `${day}T${h}:00:00Z`, numItineraries: "8", searchWindow: "7200", detailedTransfers: "false", joinInterlinedLegs: "false", directModes: "", maxPreTransitTime: "1200", maxPostTransitTime: "1200" });
    const seen = new Map<string, any>();
    for (const it of (await get(`/v6/plan?${q}`, { fromOffsets: from, toOffsets: to })).itineraries) {
      const legs = it.legs.filter((l: any) => l.tripId), k = legs.map((l: any) => `${l.startTime.slice(11, 16)}-${l.endTime.slice(11, 16)}`).join(" "); n++;
      const say = `${k} ${legs.map((l: any) => `${feed(l)} ${l.displayName ?? l.routeShortName}[${l.tripShortName ?? ""}]`).join(" + ")}`;
      if (seen.has(k)) { twice++; eg.push(`${seen.get(k)} || ${say}`); } else seen.set(k, say);
    }
  }
  console.log(`  ${a} > ${b} ${day}: ${n} trips, ${twice} a second time`); for (const e of eg.slice(0, 2)) console.log(`      ${e}`);
}
writeFileSync(out, JSON.stringify(res));

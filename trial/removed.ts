// removed.ts PORT OUT.json CENSUS_DIR DAY…: every row that the new board rule takes away, with the row that stays and both trains' whole way.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { departures } from "../apps/transit/src/departures.ts";
import { departures as old } from "../apps/transit/src/departures-old.ts";
import { nameTrains } from "../apps/transit/src/names.ts";
const [port = "", out = "", census = "", ...days] = process.argv.slice(2);
const P: [string, number, number][] = [["Hamm", 51.6784, 7.8088], ["Köln Hbf", 50.943, 6.9589], ["Köln Messe/Deutz", 50.9409, 6.9747], ["Düsseldorf", 51.2199, 6.7943], ["Dortmund", 51.5178, 7.4593], ["Berlin Ostkreuz", 52.5031, 13.4693], ["Berlin Friedrichstr", 52.5203, 13.387], ["München Hackerbrücke", 48.1421, 11.5485], ["Frankfurt Hbf", 50.107, 8.6632], ["Stuttgart Hbf", 48.784, 9.1817], ["Hannover", 52.3768, 9.741], ["Hamburg Hbf", 53.553, 10.0067], ["Buchloe", 48.034, 10.717], ["Aachen", 50.7678, 6.0912],
  ["Utrecht", 52.0893, 5.1101], ["Amersfoort", 52.1537, 5.374], ["Zwolle", 52.5048, 6.0915], ["Rotterdam", 51.9249, 4.469], ["Amsterdam C", 52.3791, 4.9003], ["Roosendaal", 51.5405, 4.4586], ["Luxembourg", 49.5999, 6.1342], ["Ettelbruck", 49.8474, 6.1042], ["Lille-Flandres", 50.6369, 3.0706], ["Strasbourg", 48.585, 7.7345], ["Metz", 49.1098, 6.1772], ["Wien Hbf", 48.1851, 16.3761], ["Linz", 48.2903, 14.2919],
  ["Brussels-Midi", 50.8358, 4.3364], ["Antwerpen-Centraal", 51.2172, 4.4211], ["Liège", 50.6243, 5.5668], ["Gent", 51.0362, 3.7108], ["Namur", 50.4687, 4.8622], ["Tournai", 50.6133, 3.3969], ["Lille-Flandres (SNCB's position)", 50.633333, 3.066667]];
// (and where the files' own count says that the rule has most to do)
for (const f of ["de", "nl", "lu", "at-oebb", "fr-sncf-tgv-intercites-ter", "be-sncb"]) if (readdirSync(census).includes(`${f}.json`)) for (const [n, a, b] of JSON.parse(readFileSync(`${census}/${f}.json`, "utf8")).places.slice(0, 12)) P.push([`${f}: ${n}`, a, b]);
const RAIL = new Set(["REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN"]);
const get = async (path: string): Promise<any> => { const r = await fetch(`http://127.0.0.1:${port}/api${path}`); if (!r.ok) throw Object.assign(new Error(`${r.status} ${(await r.text()).slice(0, 200)}`), { status: r.status }); return r.json(); };
async function part(c: string, from: number, sec: number, arr: boolean): Promise<any[]> {
  const q = new URLSearchParams({ center: c, radius: "150", time: new Date(from).toISOString(), arriveBy: `${arr}`, direction: "LATER", n: "1", window: `${sec}`, language: "de" }), t = (x: any) => Date.parse((arr ? x.place.scheduledArrival : x.place.scheduledDeparture) ?? "");
  try { return (await get(`/v6/stoptimes?${q}`)).stopTimes.filter((x: any) => t(x) >= from && t(x) < from + sec * 1000); }
  catch (e: any) { if (e.status !== 422 || sec <= 240) throw e; return [...(await part(c, from, sec / 2, arr)), ...(await part(c, from + sec * 500, sec / 2, arr))]; }
}
const id = (r: any) => `${r.tripId}|${r.place.stopId}|${r.place.scheduledDeparture ?? ""}|${r.place.scheduledArrival ?? ""}`;
const key = (r: any) => JSON.stringify([r.mode, r.routeShortName, r.tripId.slice(0, 15), r.tripFrom?.stopId, r.tripTo?.stopId, r.place.stopId, r.place.scheduledTrack, r.place.scheduledArrival, r.place.scheduledDeparture]);
const ways = new Map<string, Promise<string>>();
/** The whole way, with what people stay seated to: stop, platform, minutes. */
const way = (trip: string) => { let w = ways.get(trip); if (!w) { w = get(`/v6/trip?${new URLSearchParams({ tripId: trip, detailedLegs: "false" })}`).then((t) => t.legs.flatMap((l: any) => [l.from, ...(l.intermediateStops ?? []), l.to]).map((s: any) => `${s.name}|${s.scheduledTrack ?? "-"}|${(s.scheduledArrival ?? "").slice(11, 16)}|${(s.scheduledDeparture ?? "").slice(11, 16)}`).join(";"), (e) => `ERROR ${e.message}`); ways.set(trip, w); } return w; };
const removed: any[] = [], lines: string[] = [], jobs = P.flatMap((p) => days.flatMap((d) => [false, true].map((arr) => [p, d, arr] as const)));
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let j = jobs.pop(); j; j = jobs.pop()) {
    const [[name, la, lo], day, arr] = j, rows = await part(`${la},${lo}`, Date.parse(`${day}T03:00:00Z`), 76800, arr); nameTrains(rows);
    const a = old(structuredClone(rows), arr) as any[], b = departures(rows as any, arr) as any[], left = new Set(b.map(id)), gone = a.filter((r) => !left.has(id(r)));
    lines.push(`${name} ${day} ${arr ? "arr" : "dep"}: ${rows.filter((r) => RAIL.has(r.mode)).length} regional trains, ${a.length} rows before, ${b.length} now, ${gone.length} gone`);
    if (a.length - b.length !== gone.length) lines.push("   !! the numbers don't fit");
    for (const r of gone) { const k = b.filter((x) => key(x) === key(r)); const [w, v] = [await way(r.tripId), k[0] ? await way(k[0].tripId) : "NOTHING STAYS"]; removed.push({ board: `${name} ${day} ${arr ? "arr" : "dep"}`, feed: r.tripId.split("_")[2], line: r.routeShortName, gone: `${r.tripShortName} "${r.headsign}" ${r.tripId}`, stays: k.map((x) => `${x.tripShortName} "${x.headsign}" ${x.tripId}`), at: `${r.place.name} pl.${r.place.scheduledTrack} ${(r.place.scheduledDeparture ?? r.place.scheduledArrival).slice(11, 16)}`, way: `${r.tripFrom?.name} > ${r.tripTo?.name}`, same: w === v, headsign: k[0]?.headsign === r.headsign, ...(w === v ? {} : { w, v }) }); }
  }
}));
for (const l of lines.sort()) console.log(l);
const sum: Record<string, any> = {};
for (const r of removed) { const k = `${r.feed} ${r.line} | whole way ${r.same ? "the same" : "NOT the same"} | headsign ${r.headsign ? "the same" : "OTHER"}`; (sum[k] ??= { n: 0, trips: new Set(), eg: [] }).n++; sum[k].trips.add(r.gone); if (sum[k].eg.length < 2) sum[k].eg.push(r); }
console.log("\nremoved rows:", removed.length); for (const [k, v] of Object.entries(sum).sort()) { console.log(`  ${v.n} rows, ${v.trips.size} trains: ${k}`); for (const e of v.eg) console.log(`      ${e.board}, ${e.at}: ${e.way}, gone ${e.gone}, stays ${e.stays.join(" + ")}`); }
console.log("\nnot the same all the way:"); for (const r of removed.filter((r) => !r.same)) console.log("  ", JSON.stringify(r).slice(0, 1500));
writeFileSync(out, JSON.stringify(removed));

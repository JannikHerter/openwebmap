// gboards.ts BASE NEW OUT DAY…: the trains on whole-day boards as the apps show them: each once, with the right class, for its whole run?
import { writeFileSync } from "node:fs";
import { departures } from "../apps/transit/src/departures.ts";
import { nameTrains } from "../apps/transit/src/names.ts";
const [base = "", neu = "", out = "", ...days] = process.argv.slice(2);
const S: Record<string, [number, number]> = { "Břeclav": [48.7547, 16.893], "Wien Hbf": [48.1853, 16.378], "Bratislava hl.st.": [48.1598, 17.1064], "Bratislava-Petržalka": [48.1224, 17.0991], "Praha hl.n.": [50.0833, 14.4353], "Žilina": [49.2279, 18.7466], "Košice": [48.7235, 21.2686], "Brno hl.n.": [49.1914, 16.6128], "Kúty": [48.6629, 17.0474], "Hodonín": [48.8563, 17.1201], "Děčín hl.n.": [50.7744, 14.2013], "Štúrovo": [47.8006, 18.6786], "Nové Zámky": [47.9958, 18.1746], "Budapest-Nyugati": [47.5125, 19.0589], "Budapest-Keleti": [47.5005, 19.084], "Pardubice": [50.0326, 15.7564], "Ostrava hl.n.": [49.8509, 18.264], "Poprad-Tatry": [49.061, 20.2954], "Dresden Hbf": [51.0405, 13.732], "Berlin Hbf": [52.525, 13.3694], "București Nord": [44.44637, 26.07421], "Lisboa Sete Rios": [38.7402, -9.1669] };
const FAR = new Set(["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL"]), RAIL = new Set([...FAR, "REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN"]);
const at = (r: any) => Date.parse(r.place.scheduledDeparture), feed = (r: any) => r.tripId.split("_")[2], no = (r: any) => (r.tripShortName ?? r.displayName ?? "").match(/0*([1-9]\d*)$/)?.[1];
const km = (a: any, b: any) => a?.lat === undefined || b?.lat === undefined ? 0 : Math.hypot((a.lat - b.lat) * 111.2, (a.lon - b.lon) * 111.2 * Math.cos((a.lat * Math.PI) / 180));
const hm = (r: any) => new Date(at(r)).toLocaleTimeString("de", { timeZone: "Europe/Vienna", hour: "2-digit", minute: "2-digit" });
const p = (r: any) => `${hm(r)} ${feed(r)} ${r.mode} "${r.displayName}" [${r.tripShortName ?? ""}] to ${r.headsign} | ${r.tripFrom?.name} > ${r.tripTo?.name}`;
async function part(port: string, c: string, from: number, sec: number): Promise<any[]> {
  const q = new URLSearchParams({ center: c, radius: "150", time: new Date(from).toISOString(), arriveBy: "false", direction: "LATER", n: "1", window: `${sec}` });
  const r = await fetch(`http://127.0.0.1:${port}/api/v6/stoptimes?${q}`);
  if (r.status === 422 && sec > 240) return [...(await part(port, c, from, sec / 2)), ...(await part(port, c, from + sec * 500, sec / 2))];
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return ((await r.json()) as any).stopTimes.filter((x: any) => x.place.scheduledDeparture && at(x) >= from && at(x) < from + sec * 1000);
}
const board = async (port: string, c: [number, number], day: string) => { const rows = await part(port, c.join(), Date.parse(`${day}T03:00:00Z`), 76800); nameTrains(rows); return rows; };
const all: any = {};
for (const day of days) for (const [name, c] of Object.entries(S)) {
  const [a, b] = await Promise.all([board(base, c, day), board(neu, c, day)]);
  const A = (departures(a) as any[]).filter((r) => RAIL.has(r.mode)), B = (departures(b) as any[]).filter((r) => RAIL.has(r.mode)).sort((x, y) => at(x) - at(y));
  const twice: string[] = [], cls: string[] = [], cut: string[] = [];
  for (const [i, x] of B.entries()) for (const y of B.slice(i + 1)) {
    if (at(y) - at(x) > 120000) break;
    const one = no(x) && no(y) ? no(x) === no(y) : km(x.tripTo, y.tripTo) < 1.5 || km(x.tripFrom, y.tripFrom) < 1.5;
    if (one) twice.push(`${p(x)}  ||  ${p(y)}`);
  }
  for (const r of B) {
    const k = `${r.displayName}`.match(/^(EC|ECE|IC|ICE|RJ|RJX|EN|NJ|SC|LE|Ex|CNL|ES)\b/i), l = `${r.displayName}`.match(/^(Os|REX|Sp|S|R|Zr|RE|RB)\s?\d/);
    if ((k && !FAR.has(r.mode)) || (l && FAR.has(r.mode))) cls.push(p(r));
    for (const o of b) if (no(o) && no(o) === no(r) && Math.abs(at(o) - at(r)) <= 60000 && RAIL.has(o.mode) && (km(r.place, o.tripFrom) - km(r.place, r.tripFrom) > 10 || km(r.place, o.tripTo) - km(r.place, r.tripTo) > 10)) { cut.push(`${p(r)}  <-  ${p(o)}`); break; }
  }
  const lost = A.filter((r) => !B.some((o) => Math.abs(at(o) - at(r)) <= 120000 && ((no(o) && no(o) === no(r)) || o.displayName === r.displayName || km(o.tripTo, r.tripTo) < 1.5)));
  const moved = A.flatMap((r) => { const o = B.find((o) => Math.abs(at(o) - at(r)) <= 60000 && no(o) && no(o) === no(r)); return o && (o.mode !== r.mode || o.displayName !== r.displayName) ? [`${r.mode} "${r.displayName}" > ${o.mode} "${o.displayName}"`] : []; });
  all[`${name} ${day}`] = { raw: b.filter((r) => RAIL.has(r.mode)).length, shown: B.map(p), before: A.length, twice, cls, cut, lost: lost.map(p), moved: [...new Set(moved)] };
  console.log(`\n== ${name} ${day}: ${A.length} trains before, ${B.length} now (${b.filter((r) => RAIL.has(r.mode)).length} before joining); twice ${twice.length}, class ${cls.length}, cut ${cut.length}, lost ${lost.length}`);
  for (const [k, v] of Object.entries({ twice, class: cls, cut, lost: lost.map(p) })) for (const x of v.slice(0, 12)) console.log(`   ${k}: ${x}`);
}
writeFileSync(out, JSON.stringify(all, null, 1));

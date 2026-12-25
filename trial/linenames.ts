// linenames.ts PORT DAY…: Slovenia's boards with and without the number read from the line's name ("EC 115").
import { departures } from "../apps/transit/src/departures.ts";
import { nameTrains } from "../apps/transit/src/names.ts";
import { nameTrains as before } from "../apps/transit/src/names-old.ts";
const [port = "", ...days] = process.argv.slice(2);
const AT = { Ljubljana: "46.0581,14.5116", Jesenice: "46.4362,14.0540", Dobova: "45.8975,15.6595", Maribor: "46.5617,15.6571", Zidani: "46.0860,15.1722", Lesce: "46.3610,14.1580", Celje: "46.2289,15.2680", Villach: "46.6186,13.8481", Zagreb: "45.8045,15.9785", Spielfeld: "46.7060,15.6330", Sezana: "45.7030,13.8640", Koper: "45.5395,13.7380" };
const FAR = new Set(["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL"]);
const at = (r: any) => Date.parse(r.place.scheduledDeparture);
async function part(c: string, from: number, sec: number): Promise<any[]> {
  const q = new URLSearchParams({ center: c, radius: "300", time: new Date(from).toISOString(), arriveBy: "false", direction: "LATER", n: "1", window: `${sec}` });
  const r = await fetch(`http://127.0.0.1:${port}/api/v6/stoptimes?${q}`);
  if (r.status === 422 && sec > 240) return [...(await part(c, from, sec / 2)), ...(await part(c, from + sec * 500, sec / 2))];
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return ((await r.json()) as any).stopTimes.filter((x: any) => x.place.scheduledDeparture && at(x) >= from && at(x) < from + sec * 1000);
}
const p = (r: any) => `${r.place.scheduledDeparture.slice(11, 16)} ${r.tripId.split("_")[2]} ${r.displayName} [${r.tripShortName ?? ""}] ${r.tripFrom?.name} > ${r.tripTo?.name} "${r.headsign}"`;
for (const day of days) for (const [name, c] of Object.entries(AT)) {
  const rows = (await part(c, Date.parse(`${day}T00:00:00Z`), 86400)).sort((x, y) => at(x) - at(y)), copy = structuredClone(rows);
  before(copy); nameTrains(rows);
  const A = departures(copy) as any[], B = departures(rows) as any[], key = (r: any) => r.tripId + r.place.stopId;
  const inB = new Set(B.map(key)), inA = new Set(A.map(key));
  console.log(`== ${name} ${day}: ${A.length} -> ${B.length} rows, long-distance ${A.filter((r) => FAR.has(r.mode)).length} -> ${B.filter((r) => FAR.has(r.mode)).length}`);
  for (const r of A) if (!inB.has(key(r))) console.log("  gone", p(r));
  for (const r of B) if (!inA.has(key(r))) console.log("  new ", p(r));
  for (const r of B) if (FAR.has(r.mode)) console.log("      ", p(r));
}

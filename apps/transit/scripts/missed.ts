// Dev check: what `missedChanges` does to the plans of long and short trips, with what it costs.
// Usage: TRANSIT_MOTIS_URL=… TRANSIT_VALHALLA_URL=… node scripts/missed.ts <ISO time>
//   [<arriveBy: true|false> [regional]]

import type { IfMissed } from "../src/changes.ts";
import { config } from "../src/config.ts";
import { httpFetch, Motis, type MotisItinerary } from "../src/motis.ts";
import { type PlanDeps, plan } from "../src/plan.ts";
import { Valhalla } from "../src/valhalla.ts";

const TRIPS: Array<[string, string, string]> = [
  ["Bonn–Dresden", "50.7320,7.0971", "51.0404,13.7320"],
  ["Marburg–Konstanz", "50.8194,8.7741", "47.6585,9.1772"],
  ["Köln–Berlin", "50.9430,6.9589", "52.5250,13.3694"],
  ["Leipzig–Bonn", "51.3455,12.3821", "50.7320,7.0971"],
  ["Flensburg–Tübingen", "54.7741,9.4368", "48.5157,9.0560"],
  ["Hamburg–Garmisch", "53.5528,10.0067", "47.4914,11.0967"],
  ["Rostock–Freiburg", "54.0783,12.1310", "47.9977,7.8421"],
  ["Kassel–Zürich", "51.3127,9.4470", "47.3779,8.5403"],
  ["Aachen–Görlitz", "50.7678,6.0915", "51.1475,14.9723"],
  ["Trier–Greifswald", "49.7570,6.6520", "54.0896,13.3686"],
  ["Oldenburg–Passau", "53.1437,8.2225", "48.5740,13.4506"],
  ["Münster–Ulm", "51.9566,7.6350", "48.3991,9.9830"],
  ["Siegen–Cottbus", "50.8760,8.0164", "51.7506,14.3260"],
  ["Husum–Köln", "54.4725,9.0553", "50.9430,6.9589"],
  ["Amsterdam–Leipzig", "52.3789,4.9003", "51.3455,12.3821"],
  ["Luxemburg–Hamburg", "49.6000,6.1342", "53.5528,10.0067"],
  ["Bamberg–Lindau", "49.9003,10.8992", "47.5442,9.6813"],
  ["Köln-Sülz–Düsseldorf", "50.9205,6.9220", "51.2199,6.7942"],
  ["Berlin-Pankow–Potsdam", "52.5670,13.4110", "52.3914,13.0671"],
  ["München-Pasing–Ostbahnhof", "48.1500,11.4615", "48.1272,11.6050"],
  ["Hattingen–Essen", "51.3990,7.1860", "51.4508,7.0131"],
  ["Tübingen–Stuttgart", "48.5200,9.0520", "48.7758,9.1829"],
];
const [time = new Date().toISOString(), arriveBy = "false", regional] = process.argv.slice(2);
// (as the apps' "Local and regional transport only": REGIONAL_MODES in apps/web's motis.ts)
const REGIONAL =
  "TRAM,SUBWAY,METRO,FERRY,BUS,REGIONAL_FAST_RAIL,REGIONAL_RAIL,SUBURBAN,FUNICULAR,AERIAL_LIFT,CABLE_CAR,OTHER";
let searches = 0;
let cpu = 0;
const motis = new Motis(config.motisUrl, async (...a) => {
  const res = await httpFetch(...a);
  const plan = (await res.clone().json()) as {
    debugOutput?: { n_departures?: number; execute_time?: number; lb_time?: number };
  };
  searches += plan.debugOutput?.n_departures ?? 1;
  // (the bounds are part of it for several departures, and on their own for one)
  cpu += (plan.debugOutput?.execute_time ?? 0) + (plan.debugOutput?.lb_time ?? 0);
  return res;
});
const deps: PlanDeps = {
  motis,
  valhalla: new Valhalla({ baseUrl: config.valhallaUrl, walkSpeed: 1.2, bikeSpeed: 4.2 }),
  maxPrePostS: 1800,
  maxDirectS: 7200,
};
const clock = (iso: string) => iso.slice(11, 16);
const name = (l: { displayName?: unknown; mode: string }) => String(l.displayName ?? l.mode);
const mins = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 60_000);
function show(it: MotisItinerary) {
  const rides = it.legs.filter((l) => l.tripId);
  const parts = rides.map((l, i) => {
    const before = rides[i - 1];
    const m = l.ifMissed as IfMissed | undefined;
    const change =
      before && l.interlineWithPreviousLeg !== true ? `(${mins(before.endTime, l.startTime)}m` : "";
    const missed = m
      ? ` +${m.itinerary ? mins(it.endTime, m.itinerary.endTime) : "∞"}${m.risky ? "!" : ""})`
      : ")";
    return `${change}${change ? missed : ""} ${name(l)}`;
  });
  return `${clock(it.startTime)}–${clock(it.endTime)} ${Math.round(it.duration / 60)}m x${it.transfers}${it.recommended ? " ★" : ""} ${parts.join(" ")}`;
}
const query = (from: string, to: string) => ({
  fromPlace: from,
  toPlace: to,
  time,
  arriveBy,
  maxPreTransitTime: "900",
  maxPostTransitTime: "900",
  numItineraries: "5",
  searchWindow: "3600",
  detailedTransfers: "false",
  joinInterlinedLegs: "false",
  language: "de",
  ...(regional ? { transitModes: REGIONAL } : {}),
});
const totals = { before: 0, after: 0, slowest: 0, searches: 0, cpuBefore: 0, cpuAfter: 0 };
for (const [label, from, to] of TRIPS) {
  const q = query(from, to);
  // (the walks are cached for a minute: neither plan gets them for free)
  await plan(deps, new URLSearchParams({ ...q, numItineraries: "1" }));
  cpu = 0;
  const t0 = performance.now();
  const before = await plan(deps, new URLSearchParams(q));
  const t1 = performance.now();
  totals.cpuBefore += cpu;
  searches = 0;
  cpu = 0;
  const after = await plan(deps, new URLSearchParams({ ...q, missedChanges: "true" }));
  const t2 = performance.now();
  const spent = cpu;
  totals.cpuAfter += cpu;
  cpu = 0;
  const id = (it: MotisItinerary) => it.startTime + it.legs.map((l) => l.tripId ?? "").join();
  const old = new Set(before.itineraries.map(id));
  const now = new Set(after.itineraries.map(id));
  console.log(
    `\n${label}: ${Math.round(t1 - t0)} → ${Math.round(t2 - t1)} ms, ${searches} searches, MOTIS ${spent} ms`,
  );
  for (const it of after.itineraries) console.log(`  ${old.has(id(it)) ? " " : "+"} ${show(it)}`);
  for (const it of before.itineraries) if (!now.has(id(it))) console.log(`  - ${show(it)}`);
  totals.before += t1 - t0;
  totals.after += t2 - t1;
  totals.slowest = Math.max(totals.slowest, t2 - t1);
  totals.searches += searches;
}
console.log(
  `\nmean ${Math.round(totals.before / TRIPS.length)} → ${Math.round(totals.after / TRIPS.length)} ms, slowest ${Math.round(totals.slowest)} ms, ${(totals.searches / TRIPS.length).toFixed(1)} searches a plan, MOTIS ${Math.round(totals.cpuBefore / TRIPS.length)} → ${Math.round(totals.cpuAfter / TRIPS.length)} ms`,
);

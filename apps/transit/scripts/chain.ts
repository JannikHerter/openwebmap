// Dev check: trips with stops on the way (src/chain.ts), next to the same trip without them: what
// comes out, how many requests MOTIS and Valhalla get, and how long MOTIS computes.
// Usage: TRANSIT_MOTIS_URL=… TRANSIT_VALHALLA_URL=… node scripts/chain.ts <ISO time>
//   [<arriveBy: true|false> [<part of a trip's name> [json]]]

import type { ChainSection } from "../src/chain.ts";
import { MAX_CHAIN_MS, planChain, tripOf } from "../src/chain.ts";
import type { IfMissed } from "../src/changes.ts";
import { config } from "../src/config.ts";
import { httpFetch, Motis, type MotisItinerary } from "../src/motis.ts";
import { type PlanDeps, plan } from "../src/plan.ts";
import { Valhalla } from "../src/valhalla.ts";

interface Example {
  from: string;
  to: string;
  stops: string;
  stay?: string;
}
const TRIPS: Record<string, Example> = {
  "Bonn errands (doctor, shop)": {
    from: "50.7146,7.1187",
    stops: "50.7205,7.0868;50.7374,7.0982",
    stay: "1-60,2-20",
    to: "50.7146,7.1187",
  },
  "Berlin, 4 stops": {
    from: "52.5670,13.4110",
    stops: "52.5200,13.4050;52.4986,13.3918;52.5063,13.3325;52.5250,13.3694",
    stay: "1-30,2-60,3-45,4-15",
    to: "52.3914,13.0671",
  },
  "Köln–Aachen–Maastricht, a day out": {
    from: "50.9430,6.9589",
    stops: "50.7753,6.0839",
    stay: "1-180",
    to: "50.8503,5.6910",
  },
  "Bonn–Kassel–Dresden": {
    from: "50.7320,7.0971",
    stops: "51.3127,9.4797",
    stay: "1-120",
    to: "51.0404,13.7320",
  },
  "Hamburg–Berlin–Leipzig–München–Zürich–Basel": {
    from: "53.5528,10.0067",
    stops: "52.5250,13.3694;51.3455,12.3821;48.1402,11.5600;47.3779,8.5403",
    stay: "1-60,2-60,3-60,4-60",
    to: "47.5476,7.5896",
  },
  "Eifel villages": {
    from: "50.4730,6.8790",
    stops: "50.5560,6.7620;50.5580,6.5880",
    stay: "1-45,2-45",
    to: "50.6610,6.7870",
  },
};

const [time = new Date().toISOString(), arriveBy = "false", only = "", json] =
  process.argv.slice(2);
let asked = { plans: 0, motis: 0, valhalla: 0, motisMs: 0 };
const motis = new Motis(config.motisUrl, async (...a) => {
  asked.motis++;
  const res = await httpFetch(...a);
  if (String(a[0]).includes("/plan")) {
    const { debugOutput: d } = (await res.clone().json()) as {
      debugOutput?: { execute_time?: number; lb_time?: number };
    };
    asked.motisMs += (d?.execute_time ?? 0) + (d?.lb_time ?? 0);
  }
  return res;
});
const valhalla = new Valhalla({
  baseUrl: config.valhallaUrl,
  walkSpeed: 1.2,
  bikeSpeed: 4.2,
  fetch: (...a) => {
    asked.valhalla++;
    return fetch(...a);
  },
});
const deps: PlanDeps = { motis, valhalla, maxPrePostS: 1800, maxDirectS: 7200 };
const clock = (iso: string) => iso.slice(11, 16);
const mins = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 60_000);
const legs = (it: MotisItinerary, from: number, n: number) =>
  it.legs
    .slice(from, from + n)
    .map((l) => {
      const m = l.ifMissed as IfMissed | undefined;
      const later = m?.endTime ? `+${mins(it.endTime, m.endTime)}` : m?.itinerary ? "+?" : "∞";
      const name = l.tripId ? `${l.displayName}` : `${Math.round(l.duration / 60)}'`;
      return `${m ? `(${later}${m.risky ? "!" : ""}) ` : ""}${name}`;
    })
    .join(" ");
function show(it: MotisItinerary) {
  let at = 0;
  const sections = (it.sections as ChainSection[] | undefined) ?? [
    { legs: it.legs.length, startTime: it.startTime, endTime: it.endTime },
  ];
  const text = sections.map((s) => {
    const part = legs(it, at, s.legs);
    at += s.legs;
    return `${clock(s.startTime)}–${clock(s.endTime)} ${s.missing ? "NONE" : part}`;
  });
  return `${it.recommended ? "★" : " "} ${text.join("  |  ")}`;
}

for (const [name, { from, to, stops, stay }] of Object.entries(TRIPS)) {
  if (!name.includes(only)) continue;
  console.log(`\n== ${name}`);
  for (const withStops of [false, true]) {
    asked = { plans: 0, motis: 0, valhalla: 0, motisMs: 0 };
    const params = new URLSearchParams({
      fromPlace: from,
      toPlace: to,
      time,
      arriveBy,
      maxPreTransitTime: "900",
      maxPostTransitTime: "900",
      directModes: "WALK",
      maxDirectTime: "3600",
      numItineraries: "5",
      searchWindow: "3600",
      missedChanges: "true",
      ...(withStops ? { stops, ...(stay ? { stay } : {}) } : {}),
    });
    const trip = tripOf(params);
    const began = Date.now();
    const res = trip
      ? await planChain(
          {
            plan: (q, signal) => {
              asked.plans++;
              return plan(deps, q, signal);
            },
            driveS: async (a, b, signal) => (await valhalla.route(a, b, "auto", signal))?.timeS,
          },
          params,
          trip,
          AbortSignal.timeout(MAX_CHAIN_MS),
        )
      : await plan(deps, params);
    const ms = Date.now() - began;
    console.log(
      `${withStops ? "with stops" : "without"}: ${ms} ms, ${asked.plans || 1} plans, MOTIS ${asked.motis} requests ${asked.motisMs} ms, Valhalla ${asked.valhalla}, answer ${Math.round(JSON.stringify(res).length / 1024)} kB`,
    );
    if (json) console.log(JSON.stringify(res, null, 1));
    else if (withStops) for (const it of res.itineraries) console.log(show(it));
  }
}
process.exit(0);

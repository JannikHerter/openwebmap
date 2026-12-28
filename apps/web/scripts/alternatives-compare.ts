/**
 * Compares Valhalla's alternatives with ours (src/directions/alternatives.ts) on a few routes:
 *   node apps/web/scripts/alternatives-compare.ts [--gateway=http://localhost:8080] [--all]
 *   node apps/web/scripts/alternatives-compare.ts 9.40,48.23 9.21,48.49   # one route
 *   node apps/web/scripts/alternatives-compare.ts --mode=bicycle   # or pedestrian: their trips
 * Same requests as the app (auto: live traffic, leave now; bike: city bike). `--all` prints
 * every candidate with the reason it was dropped.
 */

import { decodePolyline } from "@openwebmap/shared/polyline";
import {
  type AlternativeMode,
  compare,
  type ExcludedSpot,
  exclusionSpots,
  MAX_ROUTES,
  prepare,
  type RouteGeometry,
  rejection,
  reweighed,
} from "../src/directions/alternatives.ts";
import type { LngLat } from "../src/lib/geo.ts";

const args = process.argv.slice(2);
const gateway = args.find((a) => a.startsWith("--gateway="))?.slice(10) ?? "http://localhost:8080";
const all = args.includes("--all");
const coords = args.filter((a) => !a.startsWith("--"));
const mode = (args.find((a) => a.startsWith("--mode="))?.slice(7) ?? "auto") as AlternativeMode;

type Trip0 = { name: string; from: LngLat; to: LngLat };
const BIKE_ROUTES: Trip0[] = [
  { name: "Berlin Hbf → Potsdam Hbf", from: [13.369402, 52.525084], to: [13.066882, 52.392109] },
  { name: "Köln Dom → Bonn Hbf", from: [6.9583, 50.9413], to: [7.0982, 50.7323] },
  { name: "Amsterdam C → Haarlem", from: [4.9003, 52.3789], to: [4.6365, 52.3874] },
  { name: "Utrecht → Amersfoort", from: [5.1214, 52.0907], to: [5.3878, 52.1561] },
  { name: "München Marienplatz → Starnberg", from: [11.5755, 48.1374], to: [11.3426, 47.999] },
  { name: "Köln Sülz → Nippes", from: [6.9214, 50.9216], to: [6.9547, 50.9658] },
  { name: "Freiburg → Titisee", from: [7.8421, 47.9959], to: [8.1543, 47.9036] },
  { name: "Gent → Brugge", from: [3.7174, 51.0543], to: [3.2247, 51.2093] },
  { name: "Luxembourg → Esch", from: [6.1296, 49.6116], to: [5.9806, 49.4958] },
  { name: "Hamburg Hbf → Blankenese", from: [10.0069, 53.5528], to: [9.815, 53.56] },
  { name: "Leipzig Hbf → Markkleeberg", from: [12.3833, 51.3455], to: [12.37, 51.278] },
  { name: "Antwerpen C → Mechelen", from: [4.4211, 51.2172], to: [4.4826, 51.0177] },
  { name: "Münster Hbf → Uni (Schloss)", from: [7.6352, 51.9566], to: [7.613, 51.9636] },
  { name: "Stuttgart Hbf → Esslingen", from: [9.1816, 48.7841], to: [9.3055, 48.7397] },
  { name: "Dresden Hbf → Pillnitz", from: [13.732, 51.0404], to: [13.8696, 51.0089] },
  { name: "Nürnberg Hbf → Fürth", from: [11.0826, 49.4458], to: [10.9898, 49.4697] },
  { name: "Rotterdam C → Delft", from: [4.4686, 51.9244], to: [4.3571, 52.0116] },
  { name: "Den Haag C → Leiden", from: [4.3245, 52.0809], to: [4.4817, 52.1663] },
  { name: "Bruxelles Central → Leuven", from: [4.357, 50.8456], to: [4.7157, 50.8812] },
  { name: "Aachen → Maastricht", from: [6.0912, 50.7678], to: [5.7058, 50.8496] },
  { name: "Hannover Hbf → Herrenhausen", from: [9.7412, 52.3767], to: [9.6993, 52.3936] },
  { name: "Heidelberg → Mannheim", from: [8.6758, 49.4037], to: [8.4693, 49.4796] },
  { name: "Kassel Wilhelmshöhe → Königsplatz", from: [9.4471, 51.3127], to: [9.4977, 51.3155] },
  { name: "Bonn Hbf → Königswinter", from: [7.0982, 50.7323], to: [7.1924, 50.6837] },
  { name: "Groningen → Haren", from: [6.5641, 53.2107], to: [6.6043, 53.1735] },
  { name: "Namur → Dinant", from: [4.8622, 50.4687], to: [4.9122, 50.2612] },
  { name: "Bremen Hbf → Vegesack", from: [8.8137, 53.0833], to: [8.628, 53.1707] },
];
const WALK_ROUTES: Trip0[] = [
  { name: "Berlin Alex → Brandenburger Tor", from: [13.4132, 52.5219], to: [13.3777, 52.5163] },
  { name: "Köln Dom → Südstadt", from: [6.9583, 50.9413], to: [6.956, 50.92] },
  { name: "Amsterdam C → Vondelpark", from: [4.9003, 52.3789], to: [4.868, 52.358] },
  { name: "München Hbf → Chinesischer Turm", from: [11.5585, 48.1402], to: [11.592, 48.153] },
  { name: "Hamburg Jungfernstieg → Landungsbrücken", from: [9.993, 53.553], to: [9.968, 53.5459] },
  { name: "Utrecht C → Wilhelminapark", from: [5.11, 52.0894], to: [5.138, 52.087] },
  { name: "Bruxelles Central → Atomium", from: [4.357, 50.8456], to: [4.3417, 50.8949] },
  { name: "Frankfurt Hbf → Römer", from: [8.6625, 50.1071], to: [8.6821, 50.1106] },
  { name: "Dresden Hbf → Frauenkirche", from: [13.732, 51.0404], to: [13.7416, 51.0519] },
  { name: "Luxembourg Gare → Place d'Armes", from: [6.1335, 49.6], to: [6.13, 49.611] },
  { name: "Stuttgart Hbf → Schlossplatz", from: [9.1816, 48.7841], to: [9.1797, 48.7784] },
  { name: "Rotterdam C → Markthal", from: [4.4686, 51.9244], to: [4.4864, 51.92] },
  { name: "Leipzig Hbf → Völkerschlachtdenkmal", from: [12.3833, 51.3455], to: [12.4132, 51.3123] },
  { name: "Gent Sint-Pieters → Gravensteen", from: [3.7106, 51.0359], to: [3.7208, 51.0573] },
  { name: "Heidelberg Bismarckplatz → Schloss", from: [8.6925, 49.4093], to: [8.7153, 49.4106] },
  { name: "Nürnberg Hbf → Burg", from: [11.0826, 49.4458], to: [11.0757, 49.4577] },
  { name: "Aachen Hbf → Dom", from: [6.0912, 50.7678], to: [6.0839, 50.7747] },
  { name: "Bonn Hbf → Rheinaue", from: [7.0982, 50.7323], to: [7.1495, 50.7151] },
  { name: "Maastricht station → Vrijthof", from: [5.7058, 50.8496], to: [5.6895, 50.8488] },
  { name: "Monschau (small town)", from: [6.2442, 50.5545], to: [6.2387, 50.5498] },
  { name: "Bremen Hbf → Schnoor", from: [8.8137, 53.0833], to: [8.8094, 53.073] },
];

const ROUTES: Trip0[] =
  coords.length === 2
    ? [{ name: "custom", from: parse(coords[0] ?? ""), to: parse(coords[1] ?? "") }]
    : mode === "bicycle"
      ? BIKE_ROUTES
      : mode === "pedestrian"
        ? WALK_ROUTES
        : [
            {
              name: "Geisingen → Reutlingen",
              from: [9.402225, 48.234986],
              to: [9.211414, 48.491951],
            },
            { name: "Köln Ehrenfeld → Deutz", from: [6.9187, 50.9497], to: [6.9733, 50.9381] },
            { name: "Amsterdam Noord → Zuid", from: [4.9165, 52.3918], to: [4.8728, 52.3389] },
            { name: "Köln → Frankfurt", from: [6.9583, 50.9413], to: [8.6821, 50.1109] },
            { name: "Brussels → Amsterdam", from: [4.3517, 50.8503], to: [4.9041, 52.3676] },
            { name: "Hamburg → München", from: [9.9937, 53.5511], to: [11.5755, 48.1374] },
            { name: "Bastogne → Clervaux", from: [5.7154, 50.0003], to: [6.0275, 50.0547] },
            { name: "Durbuy → Houffalize", from: [5.4566, 50.3527], to: [5.7889, 50.1324] },
            { name: "Wiltz → Echternach", from: [5.9322, 49.9663], to: [6.4214, 49.8122] },
            { name: "Köln Sülz → Nippes", from: [6.9214, 50.9216], to: [6.9547, 50.9658] },
            { name: "Utrecht → Amersfoort", from: [5.1214, 52.0907], to: [5.3878, 52.1561] },
          ];

function parse(s: string): LngLat {
  const [lon, lat] = s.split(",").map(Number);
  return [lon ?? 0, lat ?? 0];
}

interface Trip {
  legs: Array<{
    shape: string;
    maneuvers: Array<{
      type: number;
      begin_shape_index: number;
      end_shape_index: number;
      time: number;
      length: number;
      highway?: boolean;
      street_names?: string[];
    }>;
  }>;
  summary: { time: number; length: number };
}

function toGeometry(trip: Trip): RouteGeometry & { names: string } {
  const leg = trip.legs[0];
  if (!leg) throw new Error("no leg");
  const byName = new Map<string, number>();
  for (const m of leg.maneuvers) {
    const n = m.street_names?.[0];
    if (n) byName.set(n, (byName.get(n) ?? 0) + m.length);
  }
  return {
    shape: decodePolyline(leg.shape, 6),
    lengthM: trip.summary.length * 1000,
    timeS: trip.summary.time,
    maneuvers: leg.maneuvers.map((m) => ({
      type: m.type,
      beginShapeIndex: m.begin_shape_index,
      endShapeIndex: m.end_shape_index,
      timeS: m.time,
      lengthM: m.length * 1000,
      ...(m.highway ? { highway: true } : {}),
    })),
    names: [...byName.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([n]) => n)
      .join(", "),
  };
}

/** The app's costing options (travelOptions.ts costingOptions): auto with live traffic, a city bike. */
function costingOptions(weights: Record<string, unknown> = {}) {
  if (mode === "bicycle")
    return { bicycle: { use_ferry: 0.5, bicycle_type: "Hybrid", ...weights } };
  if (mode === "pedestrian")
    return {
      pedestrian: {
        use_ferry: 0.5,
        walkway_factor: 0.75,
        sidewalk_factor: 0.85,
        use_tracks: 0.8,
        ...weights,
      },
    };
  return {
    auto: {
      use_tolls: 0.5,
      use_highways: 0.5,
      use_ferry: 0.5,
      speed_types: ["freeflow", "constrained", "predicted", "current"],
    },
  };
}

async function route(
  from: LngLat,
  to: LngLat,
  alternates: number,
  exclude: ExcludedSpot[] = [],
  weights?: Record<string, unknown>,
) {
  const t0 = performance.now();
  const res = await fetch(`${gateway}/api/route/route`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      locations: [from, to].map(([lon, lat]) => ({ lon, lat, type: "break" })),
      costing: mode,
      costing_options: costingOptions(weights),
      directions_options: { units: "kilometers", language: "de-DE" },
      ...(mode === "auto" ? { date_time: { type: 0 } } : {}),
      // as the app: bike and walking routes come with their heights
      ...(mode !== "auto" ? { elevation_interval: 30 } : {}),
      ...(alternates ? { alternates } : {}),
      ...(exclude.length ? { exclude_locations: exclude } : {}),
    }),
  });
  const data = (await res.json()) as { trip?: Trip; alternates?: Array<{ trip: Trip }> };
  const ms = performance.now() - t0;
  const trips = [data.trip, ...(data.alternates ?? []).map((a) => a.trip)].filter(
    (t): t is Trip => !!t,
  );
  return { trips: trips.map(toGeometry), ms };
}

const fmt = (r: RouteGeometry) =>
  `${(r.timeS / 60).toFixed(1)} min / ${(r.lengthM / 1000).toFixed(1)} km`;

for (const { name, from, to } of ROUTES) {
  const main = await route(from, to, 2);
  const valhalla = main.trips;
  const best = valhalla[0];
  if (!best) {
    console.log(`\n## ${name}: no route`);
    continue;
  }
  const bestP = prepare(best);
  console.log(`\n## ${name} (main request ${main.ms.toFixed(0)} ms)`);
  for (const [i, r] of valhalla.entries()) {
    const shared = i ? 1 - compare(prepare(r), bestP).ownM / r.lengthM : 1;
    console.log(`  valhalla ${i}: ${fmt(r)}, shared ${(shared * 100).toFixed(0)} % · ${r.names}`);
  }
  // as the app (valhalla.ts fetchRoutes): only when the router gave no choice itself
  if (valhalla.length > 1) {
    console.log("  (Valhalla gave a choice: no extra requests)");
    continue;
  }
  const asks = [
    ...exclusionSpots(best, undefined, mode).map((s) => ({
      label: `spot ${s.lon},${s.lat}`,
      exclude: [s],
      weights: undefined,
    })),
    ...reweighed(mode).map((w) => ({ label: JSON.stringify(w), exclude: [], weights: w })),
  ];
  const t0 = performance.now();
  const extra = await Promise.all(asks.map((a) => route(from, to, 0, a.exclude, a.weights)));
  const wall = performance.now() - t0;
  console.log(
    `  ${asks.length} extra requests in parallel: ${wall.toFixed(0)} ms (${extra.map((e) => e.ms.toFixed(0)).join(", ")})`,
  );
  const kept = valhalla.map(prepare);
  const candidates = extra
    .map((e, i) => ({ r: e.trips[0], label: asks[i]?.label }))
    .filter((c) => !!c.r)
    .sort((a, b) => (a.r?.timeS ?? 0) - (b.r?.timeS ?? 0));
  for (const { r, label } of candidates) {
    if (!r) continue;
    const p = prepare(r);
    const why = kept.length >= MAX_ROUTES ? "full" : rejection(p, kept, mode);
    const cmp = compare(p, bestP);
    const worst = cmp.detours.reduce((w, d) => Math.max(w, d.timeS / Math.max(1, d.replacedS)), 0);
    if (!why) kept.push(p);
    if (why && !all) continue;
    console.log(
      `  ${why ? `dropped (${why})` : "ours"}: ${fmt(r)}, shared ${((1 - cmp.ownM / r.lengthM) * 100).toFixed(0)} %, own ${(cmp.ownM / 1000).toFixed(1)} km, worst detour ×${worst.toFixed(2)} · ${r.names} [${label}]`,
    );
  }
}

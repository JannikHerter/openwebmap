/**
 * Compares Valhalla's alternatives with ours (src/directions/alternatives.ts) on a few routes:
 *   node apps/web/scripts/alternatives-compare.ts [--gateway=http://localhost:8080] [--all]
 *   node apps/web/scripts/alternatives-compare.ts 9.40,48.23 9.21,48.49   # one route
 * Same requests as the app (auto, live traffic, leave now). `--all` prints every candidate
 * with the reason it was dropped.
 */

import { decodePolyline } from "@openwebmap/shared/polyline";
import {
  compare,
  type ExcludedSpot,
  exclusionSpots,
  MAX_ROUTES,
  prepare,
  type RouteGeometry,
  rejection,
} from "../src/directions/alternatives.ts";
import type { LngLat } from "../src/lib/geo.ts";

const args = process.argv.slice(2);
const gateway = args.find((a) => a.startsWith("--gateway="))?.slice(10) ?? "http://localhost:8080";
const all = args.includes("--all");
const coords = args.filter((a) => !a.startsWith("--"));

const ROUTES: Array<{ name: string; from: LngLat; to: LngLat }> =
  coords.length === 2
    ? [{ name: "custom", from: parse(coords[0] ?? ""), to: parse(coords[1] ?? "") }]
    : [
        { name: "Geisingen → Reutlingen", from: [9.402225, 48.234986], to: [9.211414, 48.491951] },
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

async function route(from: LngLat, to: LngLat, alternates: number, exclude: ExcludedSpot[] = []) {
  const t0 = performance.now();
  const res = await fetch(`${gateway}/api/route/route`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      locations: [from, to].map(([lon, lat]) => ({ lon, lat, type: "break" })),
      costing: "auto",
      costing_options: {
        auto: {
          use_tolls: 0.5,
          use_highways: 0.5,
          use_ferry: 0.5,
          speed_types: ["freeflow", "constrained", "predicted", "current"],
        },
      },
      directions_options: { units: "kilometers", language: "de-DE" },
      date_time: { type: 0 },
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
  if (valhalla.length >= MAX_ROUTES) {
    console.log("  (Valhalla gave enough: no extra requests)");
    continue;
  }
  const spots = exclusionSpots(best);
  const t0 = performance.now();
  const extra = await Promise.all(spots.map((s) => route(from, to, 0, [s])));
  const wall = performance.now() - t0;
  console.log(
    `  ${spots.length} extra requests in parallel: ${wall.toFixed(0)} ms (${extra.map((e) => e.ms.toFixed(0)).join(", ")})`,
  );
  const kept = valhalla.map(prepare);
  const candidates = extra
    .map((e, i) => ({ r: e.trips[0], spot: spots[i] }))
    .filter((c) => !!c.r)
    .sort((a, b) => (a.r?.timeS ?? 0) - (b.r?.timeS ?? 0));
  for (const { r, spot } of candidates) {
    if (!r) continue;
    const p = prepare(r);
    const why = kept.length >= MAX_ROUTES ? "full" : rejection(p, kept);
    const cmp = compare(p, bestP);
    const worst = cmp.detours.reduce((w, d) => Math.max(w, d.timeS / Math.max(1, d.replacedS)), 0);
    if (!why) kept.push(p);
    if (why && !all) continue;
    console.log(
      `  ${why ? `dropped (${why})` : "ours"}: ${fmt(r)}, shared ${((1 - cmp.ownM / r.lengthM) * 100).toFixed(0)} %, own ${(cmp.ownM / 1000).toFixed(1)} km, worst detour ×${worst.toFixed(2)} · ${r.names} [spot ${spot?.lon},${spot?.lat}]`,
    );
  }
}

import { decodePolyline } from "@openwebmap/shared/polyline";
import { beforeAll, describe, expect, it } from "vitest";
import { type Core, loadPlan } from "../engine/core.ts";
import {
  exclusionSpots,
  maxAlternativeTimeS,
  pickAlternatives,
  type RouteGeometry,
  reweighed,
} from "./alternatives.ts";
import fixture from "./fixtures/alternatives-geisingen-reutlingen.json" with { type: "json" };
import muenster from "./fixtures/alternatives-muenster-bicycle.json" with { type: "json" };

// Recorded trips through the shared code; each rule has its tests there
// (engine/crates/owm-core/src/alternatives/tests.rs).
let core: Core;
beforeAll(async () => {
  core = await loadPlan();
});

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
    }>;
  }>;
  summary: { time: number; length: number };
}

/** A route of a recorded Valhalla answer. */
function fromTrip(trip: Trip): RouteGeometry {
  const leg = trip.legs[0];
  if (!leg) throw new Error("no leg");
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
  };
}

it("allows the router's own alternatives 25 % more time, and two minutes on short trips", () => {
  expect(maxAlternativeTimeS(3600)).toBe(4500);
  expect(maxAlternativeTimeS(300)).toBe(420);
});

describe("Geisingen → Reutlingen (recorded)", () => {
  // Valhalla: one route, B 312 over the Honauer Steige. The Holzelfinger Steige (L 387) shares
  // ~80 % of it, more than Valhalla's sharing limit lets through.
  const best = fromTrip(fixture.trip as Trip);
  const holzelfingen = fromTrip(fixture.holzelfingen.trip as Trip);
  const loop = fromTrip(fixture.loop.trip as Trip);
  const trochtelfingen = fromTrip(fixture.trochtelfingen.trip as Trip);

  it("asks with the spots that were recorded", () => {
    expect(exclusionSpots(core, best)).toEqual([
      ...fixture.trochtelfingen.exclude_locations,
      ...fixture.loop.exclude_locations,
      ...fixture.holzelfingen.exclude_locations,
    ]);
  });

  it("picks the Holzelfinger Steige first, then the way over Trochtelfingen, not the loop", () => {
    expect(pickAlternatives(core, [best], [trochtelfingen, loop, holzelfingen])).toEqual([
      holzelfingen,
      trochtelfingen,
    ]);
  });
});

describe("Münster Hbf → Schloss by bike (recorded)", () => {
  // Valhalla: one route, along the Promenade. Main roads: over the Ludgeristraße (1.2 km of
  // its own); quiet ways: along the Hafenstraße (0.8 km).
  const best = fromTrip(muenster.trip as Trip);
  const [mainRoads, quiet] = muenster.weighed.map((w) => fromTrip(w.trip as Trip));
  const spotted = muenster.spots.map((s) => fromTrip(s.trip as Trip));

  it("weighs a bike trip twice more, along main roads and quiet ways (walks: paths, streets)", () => {
    expect(muenster.weighed.map((w) => w.weights)).toEqual(reweighed("bicycle"));
    expect(reweighed("pedestrian")).toHaveLength(2);
    expect(reweighed("auto")).toEqual([]);
  });

  it("asks with the spots that were recorded", () => {
    expect(exclusionSpots(core, best, "bicycle")).toEqual(
      muenster.spots.flatMap((s) => s.exclude_locations),
    );
  });

  it("offers the way along main roads and the quiet one", () => {
    const picked = pickAlternatives(
      core,
      [best],
      [...spotted, quiet, mainRoads] as RouteGeometry[],
      "bicycle",
    );
    expect(picked).toEqual([mainRoads, quiet]);
  });

  it("by the car's limits the quiet way would have too little road of its own", () => {
    expect(pickAlternatives(core, [best], [quiet as RouteGeometry])).toEqual([]);
  });
});

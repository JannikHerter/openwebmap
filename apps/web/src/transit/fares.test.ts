import { countryAt } from "@openwebmap/shared/countries";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type Core, loadPlan } from "../engine/core.ts";
import type { LngLat } from "../lib/geo.ts";
import { itineraryFare } from "./fares.ts";
import { frequencies } from "./frequency.ts";
import { departureGroups } from "./journeyDepartures.ts";
import type { MotisMode, TransitItinerary, TransitLeg, TransitStop, VehicleKind } from "./motis.ts";

let core: Core;
beforeAll(async () => {
  core = await loadPlan();
});

const stop = (name: string, lngLat: LngLat, stopId?: string): TransitStop => ({
  name,
  lngLat,
  trackChanged: false,
  cancelled: false,
  ...(stopId ? { stopId } : {}),
});

const VEHICLE: Partial<Record<MotisMode, VehicleKind>> = {
  BUS: "bus",
  TRAM: "tram",
  SUBWAY: "subway",
  FERRY: "ferry",
  COACH: "bus",
};

/** A day the 2026 fares apply. */
const T0 = Date.parse("2026-12-09T08:00:00+01:00");

function ride(
  mode: MotisMode,
  from: TransitStop,
  to: TransitStop,
  opts: Partial<TransitLeg> = {},
): TransitLeg {
  return {
    kind: "transit",
    mode,
    vehicle: VEHICLE[mode] ?? "train",
    from,
    to,
    start: T0,
    end: T0 + 10 * 60_000,
    realTime: false,
    durationS: 600,
    stayOn: false,
    intermediateStops: [],
    shape: [from.lngLat, to.lngLat],
    cancelled: false,
    notices: [],
    ...opts,
  };
}

const walk = (from: TransitStop, to: TransitStop): TransitLeg => ({
  ...ride("BUS", from, to),
  kind: "walk",
});

function trip(legs: TransitLeg[], id = "x"): TransitItinerary {
  return {
    id,
    start: legs[0]?.start ?? 0,
    end: legs.at(-1)?.end ?? 0,
    durationS: 600,
    transfers: 0,
    legs,
    realTime: false,
    cancelled: false,
  };
}

// DELFI's stops (MOTIS: feed tag + IFOPT id)
const berlinHbf = stop("Berlin Hbf", [13.369, 52.525], "de_de:11000:900003201");
const potsdamHbf = stop("Potsdam Hbf", [13.067, 52.392], "de_de:12054:900230999");
// OpenOV's
const schiphol = stop("Schiphol Airport", [4.762, 52.309], "nl_2420001");
const amsterdam = stop("Amsterdam Centraal", [4.9, 52.379], "nl_2992190");
// ATP's
const luxGare = stop("Luxembourg, Gare Centrale", [6.134, 49.6], "lu_000200405060");
const kirchberg = stop("Luxexpo", [6.177, 49.632], "lu_000200403003");

// (the rules and prices have their tests in engine/crates/owm-core/src/fares/tests.rs)
describe("itineraryFare", () => {
  const fare = (...legs: TransitLeg[]) => itineraryFare(core, trip(legs), countryAt);

  it("has every kind of fare", () => {
    expect(fare(ride("TRAM", luxGare, kirchberg))).toEqual({ kind: "free" });
    const koeln = stop("Köln Hbf", [6.959, 50.943], "de_de:05315:11201");
    expect(fare(ride("REGIONAL_RAIL", koeln, berlinHbf))).toEqual({ kind: "deutschlandticket" });
    const [muenchen, marienplatz] = ["de_de:09162:100", "de_de:09162:2"].map((id) =>
      stop("", [11.56, 48.14], id),
    ) as [TransitStop, TransitStop];
    expect(
      fare(walk(berlinHbf, muenchen), ride("SUBWAY", muenchen, marienplatz), walk(koeln, koeln)),
    ).toEqual({ kind: "single", cents: 420, ticket: "München Zone M" });
    // straight line Schiphol → Amsterdam C ≈ 12.2 km → 14 units → €4.40
    const train = ride("REGIONAL_RAIL", schiphol, amsterdam, { agency: "NS", line: "IC 1" });
    expect(fare(train)).toEqual({ kind: "estimate", cents: 440 });
    expect(fare({ ...train, line: "Intercity direct" })).toBeUndefined();
    expect(fare({ ...train, agency: "GoVolta" })).toBeUndefined();
  });

  it("charges the Dutch base fare again from 35 minutes after the last tram's end", () => {
    const north = stop("", [4.9, 52.389], "nl_3");
    const local = (mode: MotisMode, start: number, end: number) =>
      ride(mode, amsterdam, north, { start: T0 + start * 60_000, end: T0 + end * 60_000 });
    // 2 × 1.11 km × €0.20, and €1.16 once or twice
    expect(fare(local("TRAM", 0, 20), local("BUS", 50, 70))).toMatchObject({ cents: 160 });
    expect(fare(local("TRAM", 0, 20), local("BUS", 56, 70))).toMatchObject({ cents: 280 });
  });

  it("says nothing about stops without a country in their id until the borders are loaded", () => {
    const dutch = trip([ride("REGIONAL_RAIL", schiphol, amsterdam)]);
    expect(itineraryFare(core, dutch)).toBeUndefined();
    const german = trip([ride("SUBURBAN", berlinHbf, potsdamHbf)]);
    expect(itineraryFare(core, german)).toMatchObject({ cents: 500, ticket: "Berlin ABC" });
  });

  it("looks at the borders only for stops whose id doesn't say the country", () => {
    const look = vi.fn(countryAt);
    const ask = (...legs: TransitLeg[]) => itineraryFare(core, trip(legs), look);
    ask(ride("SUBURBAN", berlinHbf, potsdamHbf));
    ask(ride("TRAM", luxGare, kirchberg));
    expect(look).not.toHaveBeenCalled();
    // (OpenOV's don't)
    expect(ask(ride("REGIONAL_RAIL", schiphol, amsterdam))).toMatchObject({ kind: "estimate" });
    expect(look).toHaveBeenCalledTimes(2); // (once for each stop)
  });

  it("a shared bike in it, or no ride at all: nothing", () => {
    const rental: TransitLeg = { ...walk(luxGare, kirchberg), kind: "rental" };
    expect(fare(rental, ride("TRAM", luxGare, kirchberg))).toBeUndefined();
    expect(fare(walk(luxGare, kirchberg))).toBeUndefined();
  });
});

it("groups only compatible direct journeys and keeps the selected itinerary index", () => {
  const alex = stop("Alexanderplatz", [13.411, 52.522], "de_de:11000:900100003:2:52");
  const s5 = ride("SUBURBAN", { ...berlinHbf, stopId: "de_de:11000:900003201:3:54" }, alex, {
    line: "S 5",
  });
  const re7 = ride(
    "REGIONAL_RAIL",
    { ...berlinHbf, stopId: "de_de:11000:900003201_G" },
    { ...alex, stopId: "de_de:11000:900100003:1" },
    { line: "RE 7", start: T0 + 240_000 },
  );
  const others = [
    trip([{ ...s5, to: { ...alex, stopId: "another" } }]),
    trip([{ ...s5, from: alex, to: berlinHbf }]),
    trip([{ ...s5, to: { ...alex, cancelled: true } }]),
    { ...trip([s5]), cancelled: true },
    trip([s5, { ...s5, stayOn: true }]),
    trip([{ ...walk(berlinHbf, berlinHbf), kind: "rental" }, s5]),
    trip([{ ...walk(berlinHbf, berlinHbf), stepsUnchecked: true }, s5]),
    trip([{ ...s5, mode: "HIGHSPEED_RAIL" }]),
    trip([{ ...s5, vehicle: "subway", mode: "SUBWAY" }]),
  ];
  const trips = [trip([s5]), ...others, trip([re7])];
  const groups = departureGroups([...trips.entries()], trips.length - 1);
  expect(groups[0]?.index).toBe(trips.length - 1);
  expect(groups[0]?.departures.map((d) => d.ride.line)).toEqual(["S 5", "RE 7"]);
  expect(groups.slice(1).map((g) => g.trip)).toEqual(others);
  // Another card is selected. A later page adds a train that misses the deadline.
  const late = trip([{ ...s5, start: T0 + 300_000, end: T0 + 900_000 }]);
  const paged = [...trips, late];
  expect(departureGroups([...paged.entries()], 1, re7.end)[0]?.index).toBe(trips.length - 1);
  // "Fewer transfers" lists the trips in another order: the group leads with its first there.
  const reordered = departureGroups([...trips.entries()].reverse(), 1);
  expect(reordered[0]?.index).toBe(trips.length - 1);
  expect(reordered[0]?.departures.map((d) => d.index)).toEqual([0, trips.length - 1]);
});

describe("frequencies", () => {
  const min = 60_000;
  const s7 = (at: number, id: string, delay?: number) =>
    trip(
      [
        ride("SUBURBAN", berlinHbf, potsdamHbf, {
          line: "S 7",
          start: (at + (delay ?? 0)) * min,
          end: (at + 35) * min,
          ...(delay !== undefined ? { departureDelayMin: delay } : {}),
        }),
      ],
      id,
    );
  const re1 = (at: number, id: string) =>
    trip(
      [
        ride("REGIONAL_RAIL", berlinHbf, potsdamHbf, {
          line: "RE 1",
          start: at * min,
          end: (at + 25) * min,
        }),
      ],
      id,
    );

  it("every 10 min from three or more departures of the same connection", () => {
    const f = frequencies([s7(0, "a"), re1(5, "r"), s7(10, "b", 3), s7(20, "c"), s7(30, "d")]);
    expect(f.get("a")).toBe(10);
    expect(f.get("d")).toBe(10);
    expect(f.has("r")).toBe(false);
  });

  it("nothing from two departures, or from irregular ones", () => {
    expect(frequencies([s7(0, "a"), s7(10, "b")]).size).toBe(0);
    expect(frequencies([s7(0, "a"), s7(7, "b"), s7(45, "c")]).size).toBe(0);
  });

  it("tolerates a minute or two (9, 11, 10)", () => {
    const f = frequencies([s7(0, "a"), s7(9, "b"), s7(20, "c"), s7(30, "d")]);
    expect(f.get("b")).toBe(10);
  });
});

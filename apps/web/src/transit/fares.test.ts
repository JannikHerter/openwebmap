import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { itineraryFare, NL_BASE_CENTS, nsFareCents, stopCountry } from "./fares.ts";
import { frequencies } from "./frequency.ts";
import type { MotisMode, TransitItinerary, TransitLeg, TransitStop, VehicleKind } from "./motis.ts";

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
    start: 0,
    end: 10 * 60_000,
    realTime: false,
    durationS: 600,
    stayOn: false,
    intermediateStops: [],
    shape: [from.lngLat, to.lngLat],
    cancelled: false,
    alerts: [],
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

// DELFI stops (MOTIS: feed tag + IFOPT id)
const berlinHbf = stop("Berlin Hbf", [13.369, 52.525], "de_de:11000:900003201");
const potsdamHbf = stop("Potsdam Hbf", [13.067, 52.392], "de_de:12054:900230999");
const koeln = stop("Köln Hbf", [6.959, 50.943], "de_de:05315:11201");
const venlo = stop("Venlo", [6.17, 51.364], "de_NL:12345");
// OpenOV stops
const schiphol = stop("Schiphol Airport", [4.762, 52.309], "nl_2420001");
const amsterdam = stop("Amsterdam Centraal", [4.9, 52.379], "nl_2992190");
const utrecht = stop("Utrecht Centraal", [5.11, 52.089], "nl_2994000");
const emmerich = stop("Emmerich", [6.242, 51.83], "nl_9999");
// ATP stops
const luxGare = stop("Luxembourg, Gare Centrale", [6.134, 49.6], "lu_200405035");
const kirchberg = stop("Luxexpo", [6.177, 49.632], "lu_200403003");
const trier = stop("Trier Hbf", [6.652, 49.757], "lu_300000001");

describe("stopCountry", () => {
  it("takes the country from DELFI's IFOPT ids", () => {
    expect(stopCountry(berlinHbf)).toBe("de");
    expect(stopCountry(venlo)).toBe("nl");
    expect(stopCountry({ stopId: "de_pl:02:123", lngLat: [14.5, 52.3] })).toBeUndefined();
  });
  it("uses the outlines for other feeds, but no guess of Germany from them", () => {
    expect(stopCountry(amsterdam)).toBe("nl");
    expect(stopCountry(luxGare)).toBe("lu");
    // the Dutch and Luxembourg feeds' stops outside their country: unknown, not Germany
    expect(stopCountry(emmerich)).toBeUndefined();
    expect(stopCountry(trier)).toBeUndefined();
    expect(stopCountry({ stopId: "lu_1", lngLat: [6.17, 49.36] })).toBeUndefined(); // Thionville (FR)
  });
});

describe("nsFareCents", () => {
  it("is NS' 2026 table at km + 1.5 fare units", () => {
    expect(nsFareCents(2)).toBe(300); // the minimum (8 units and fewer)
    expect(nsFareCents(17.1)).toBe(550); // Schiphol → Amsterdam C, 19 units
    expect(nsFareCents(27.2)).toBe(780); // → Leiden C, 29 units
    expect(nsFareCents(42.4)).toBe(1110); // → Den Haag C, 44 units
    expect(nsFareCents(44.5)).toBe(1160); // → Utrecht C, 46 units
    expect(nsFareCents(198.5)).toBe(3330); // 200 units
    expect(nsFareCents(400)).toBe(3330); // and more
  });
});

describe("itineraryFare", () => {
  it("Luxembourg: free", () => {
    expect(itineraryFare(trip([ride("TRAM", luxGare, kirchberg)]))).toEqual({ kind: "free" });
  });

  it("Luxembourg across the border: nothing", () => {
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", luxGare, trier)]))).toBeUndefined();
  });

  it("Germany, local and regional only: Deutschlandticket", () => {
    expect(itineraryFare(trip([ride("SUBURBAN", berlinHbf, potsdamHbf)]))).toEqual({
      kind: "deutschlandticket",
    });
    expect(
      itineraryFare(
        trip([ride("SUBURBAN", berlinHbf, potsdamHbf), ride("BUS", potsdamHbf, potsdamHbf)]),
      ),
    ).toEqual({ kind: "deutschlandticket" });
  });

  it("Germany with an ICE, a ferry or a coach: nothing", () => {
    expect(itineraryFare(trip([ride("HIGHSPEED_RAIL", koeln, berlinHbf)]))).toBeUndefined();
    expect(itineraryFare(trip([ride("FERRY", koeln, koeln)]))).toBeUndefined();
    expect(itineraryFare(trip([ride("COACH", koeln, berlinHbf)]))).toBeUndefined();
  });

  it("Germany to the Netherlands: nothing", () => {
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", koeln, venlo)]))).toBeUndefined();
  });

  it("Netherlands, NS train: the table for the length of the ride", () => {
    // straight line Schiphol → Amsterdam C ≈ 12.2 km → 14 units → €4.40
    expect(
      itineraryFare(trip([ride("REGIONAL_RAIL", schiphol, amsterdam, { agency: "NS" })])),
    ).toEqual({
      kind: "estimate",
      cents: 440,
    });
  });

  it("Netherlands, two trains: one journey", () => {
    const fare = itineraryFare(
      trip([
        ride("REGIONAL_RAIL", schiphol, amsterdam, { agency: "NS" }),
        walk(amsterdam, amsterdam),
        ride("REGIONAL_RAIL", amsterdam, utrecht, { agency: "NS" }),
      ]),
    );
    // 12.2 + 35.1 km = 47.3 → 49 units → €12.20 (two journeys would be €4.40 + €9.60)
    expect(fare).toEqual({ kind: "estimate", cents: 1220 });
  });

  it("Netherlands, bus/tram/metro: one base fare when changing within 35 min, plus km", () => {
    const a = stop("A", [4.9, 52.37], "nl_1");
    const b = stop("B", [4.9, 52.38], "nl_2"); // 1.11 km north
    const c = stop("C", [4.9, 52.39], "nl_3");
    const changing = trip([
      ride("TRAM", a, b, { start: 0, end: 5 * 60_000 }),
      ride("BUS", b, c, { start: 20 * 60_000, end: 25 * 60_000 }),
    ]);
    expect(itineraryFare(changing)).toEqual({ kind: "estimate", cents: 160 }); // 1.16 + 2.22 km × 0.20
    const later = trip([
      ride("TRAM", a, b, { start: 0, end: 5 * 60_000 }),
      ride("BUS", b, c, { start: 50 * 60_000, end: 55 * 60_000 }),
    ]);
    expect(itineraryFare(later)).toEqual({
      kind: "estimate",
      cents: Math.round((2 * NL_BASE_CENTS + 44.5) / 10) * 10,
    });
  });

  it("Netherlands with an international or open-access train, or a ferry: nothing", () => {
    expect(
      itineraryFare(trip([ride("REGIONAL_RAIL", schiphol, amsterdam, { agency: "GoVolta" })])),
    ).toBeUndefined();
    expect(itineraryFare(trip([ride("FERRY", schiphol, amsterdam)]))).toBeUndefined();
  });

  it("a shared bike in it, or no ride at all: nothing", () => {
    const rental: TransitLeg = { ...walk(luxGare, kirchberg), kind: "rental" };
    expect(itineraryFare(trip([rental, ride("TRAM", luxGare, kirchberg)]))).toBeUndefined();
    expect(itineraryFare(trip([walk(luxGare, kirchberg)]))).toBeUndefined();
  });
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

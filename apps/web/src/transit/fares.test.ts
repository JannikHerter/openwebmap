import { countryAt } from "@openwebmap/shared/countries";
import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import * as fares from "./fares.ts";
import { frequencies } from "./frequency.ts";
import { departureGroups } from "./journeyDepartures.ts";
import type { MotisMode, TransitItinerary, TransitLeg, TransitStop, VehicleKind } from "./motis.ts";

const { nsFareCents } = fares;
const stopCountry = (s: Parameters<typeof fares.stopCountry>[0]) => fares.stopCountry(s, countryAt);
const itineraryFare = (it: TransitItinerary) => fares.itineraryFare(it, countryAt);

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
const luxGare = stop("Luxembourg, Gare Centrale", [6.134, 49.6], "lu_000200405060");
const kirchberg = stop("Luxexpo", [6.177, 49.632], "lu_000200403003");
const trier = stop("Trier Hbf", [6.652, 49.757], "lu_000500000001");
// across the Moselle from Grevenmacher: Luxembourg's operator, a German stop
const oberbillig = stop("Oberbillig, Kirche", [6.505, 49.71], "lu_000500000053");

describe("stopCountry", () => {
  it("takes the country from DELFI's IFOPT ids", () => {
    expect(stopCountry(berlinHbf)).toBe("de");
    expect(stopCountry(venlo)).toBe("nl");
    // OpenOV's station ids
    expect(stopCountry({ stopId: "nl_DE:S:8000001", lngLat: [6.091, 50.768] })).toBe("de");
    expect(stopCountry({ stopId: "de_pl:02:123", lngLat: [14.5, 52.3] })).toBeUndefined();
  });
  it("takes the country of the Swiss feed's stations abroad from their UIC number", () => {
    // Konstanz and Singen: the Swiss copy of the S62, which MOTIS shows at times
    expect(stopCountry({ stopId: "ch_8014586", lngLat: [9.177, 47.659] })).toBe("de");
    expect(
      stopCountry({ stopId: "ch_8014558_gen:missingSLOID_pf:1", lngLat: [8.84, 47.758] }),
    ).toBe("de");
    // its German bus stops: SLOIDs of the DiDok country 11 (Schönau, the Südbadenbus 7300)
    expect(stopCountry({ stopId: "ch_ch:1:sloid:1100018", lngLat: [7.894, 47.786] })).toBe("de");
    expect(stopCountry({ stopId: "ch_ch:1:sloid:1100018:0:1", lngLat: [7.894, 47.786] })).toBe(
      "de",
    );
    // (a platform without a SLOID of its own: half the stop times at these stops)
    expect(
      stopCountry({
        stopId: "ch_ch:1:sloid:1102158_gen:missingSLOID_pf:10",
        lngLat: [9.163, 47.769],
      }),
    ).toBe("de");
    // Swiss stations (85) and Swiss stops (SLOIDs): no fare
    expect(stopCountry({ stopId: "ch_8503000", lngLat: [8.54, 47.378] })).toBeUndefined();
    expect(
      stopCountry({ stopId: "ch_ch:1:sloid:7000:3:5", lngLat: [7.589, 47.547] }),
    ).toBeUndefined();
  });
  it("uses the borders for other feeds, but no German fare from them", () => {
    expect(stopCountry(amsterdam)).toBe("nl");
    expect(stopCountry(luxGare)).toBe("lu");
    // Another feed's stops in Germany: the Deutschlandticket may not be valid on its lines.
    expect(stopCountry(emmerich)).toBeUndefined();
    expect(stopCountry(trier)).toBeUndefined();
    expect(stopCountry({ stopId: "lu_1", lngLat: [6.17, 49.36] })).toBe("fr"); // Thionville
  });
  it("says nothing about them until the borders are loaded", () => {
    expect(fares.stopCountry(amsterdam)).toBeUndefined();
    expect(fares.stopCountry(berlinHbf)).toBe("de");
  });
  it("takes Luxembourg from ATP's ids, not the outline", () => {
    expect(stopCountry(oberbillig)).toBeUndefined();
    expect(stopCountry({ stopId: "lu_000400000098", lngLat: [6.17, 49.354] })).toBeUndefined();
    expect(stopCountry({ stopId: "lu_000100000001", lngLat: [6.09, 49.8] })).toBe("lu");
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
    const grevenmacher = stop("Grevenmacher, Bus Terminus", [6.44, 49.68], "lu_000100000060");
    expect(itineraryFare(trip([ride("BUS", grevenmacher, oberbillig)]))).toBeUndefined();
  });

  it("Germany, local and regional only: Deutschlandticket", () => {
    const duesseldorf = stop("Düsseldorf Hbf", [6.794, 51.22], "de_de:05111:18235");
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", koeln, duesseldorf)]))).toEqual({
      kind: "deutschlandticket",
    });
    expect(
      itineraryFare(
        trip([ride("REGIONAL_RAIL", koeln, duesseldorf), ride("BUS", duesseldorf, duesseldorf)]),
      ),
    ).toEqual({ kind: "deutschlandticket" });
  });

  it("Berlin, Potsdam, Hamburg, Munich: the single ticket at that day's price", () => {
    const at = (date: string) => ({ start: Date.parse(`${date}T12:00:00+01:00`) });
    const zoo = stop("Zoologischer Garten", [13.332, 52.507], "de_de:11000:900023201");
    const potsdamBus = stop("Potsdam, Platz der Einheit", [13.06, 52.399], "de_de:12054:900230");
    const hamburg = stop("Hamburg Hbf", [10.006, 53.553], "de_de:02000:10950");
    const altona = stop("Hamburg-Altona", [9.935, 53.552], "de_de:02000:10901");
    const marienplatz = stop("Marienplatz", [11.575, 48.137], "de_de:09162:2");
    const muenchenHbf = stop("München Hbf", [11.56, 48.14], "de_de:09162:100");
    const fare = (legs: TransitLeg[]) => itineraryFare(trip(legs));
    const d2026 = at("2026-12-09");
    expect(fare([ride("SUBURBAN", berlinHbf, zoo, d2026)])).toEqual({
      kind: "single",
      cents: 400,
      ticket: "Berlin AB",
    });
    expect(fare([ride("SUBURBAN", berlinHbf, potsdamHbf, d2026)])).toEqual({
      kind: "single",
      cents: 500,
      ticket: "Berlin ABC",
    });
    expect(fare([ride("SUBURBAN", berlinHbf, potsdamHbf, at("2027-01-01"))])).toMatchObject({
      cents: 520,
    });
    expect(fare([ride("SUBURBAN", berlinHbf, zoo, at("2027-06-01"))])).toMatchObject({
      cents: 400,
    });
    expect(fare([ride("SUBURBAN", hamburg, altona, d2026)])).toMatchObject({
      cents: 410,
      ticket: "Hamburg AB",
    });
    expect(fare([ride("SUBWAY", muenchenHbf, marienplatz, d2026)])).toMatchObject({
      cents: 420,
      ticket: "München Zone M",
    });
    // within Potsdam (its own tickets), beyond the districts, no stop id, past the known prices
    const dt = { kind: "deutschlandticket" };
    expect(fare([ride("BUS", potsdamHbf, potsdamBus, d2026)])).toEqual(dt);
    expect(fare([ride("REGIONAL_RAIL", berlinHbf, koeln, d2026)])).toEqual(dt);
    expect(fare([ride("BUS", berlinHbf, stop("?", [13.4, 52.5]), d2026)])).toEqual(dt);
    expect(fare([ride("SUBURBAN", berlinHbf, zoo, at("2028-01-01"))])).toEqual(dt);
    expect(fare([ride("SUBURBAN", berlinHbf, zoo, at("2025-12-31"))])).toEqual(dt);
    // a walk before midnight: the price of the day the train leaves
    const newYear = Date.parse("2027-01-01T00:07:00+01:00");
    expect(
      fare([
        { ...walk(berlinHbf, berlinHbf), start: newYear - 9 * 60_000, end: newYear },
        ride("SUBURBAN", berlinHbf, potsdamHbf, { start: newYear }),
      ]),
    ).toMatchObject({ cents: 520 });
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
      ride("TRAM", a, b, { start: T0, end: T0 + 5 * 60_000 }),
      ride("BUS", b, c, { start: T0 + 20 * 60_000, end: T0 + 25 * 60_000 }),
    ]);
    expect(itineraryFare(changing)).toEqual({ kind: "estimate", cents: 160 }); // 1.16 + 2.22 km × 0.20
    const later = trip([
      ride("TRAM", a, b, { start: T0, end: T0 + 5 * 60_000 }),
      ride("BUS", b, c, { start: T0 + 50 * 60_000, end: T0 + 55 * 60_000 }),
    ]);
    expect(itineraryFare(later)).toEqual({
      kind: "estimate",
      cents: Math.round((2 * 116 + 44.5) / 10) * 10,
    });
    // 2027: base fare €1.21, 21 ct/km
    const in2027 = Date.parse("2027-01-05T08:00:00+01:00");
    expect(
      itineraryFare(trip([ride("TRAM", a, c, { start: in2027, end: in2027 + 5 * 60_000 })])),
    ).toEqual({ kind: "estimate", cents: 170 }); // 1.21 + 2.22 km × 0.21
  });

  it("Netherlands from June 2027 (NS' next table): no estimate", () => {
    const start = Date.parse("2027-06-01T00:00:00+02:00");
    expect(
      itineraryFare(trip([ride("REGIONAL_RAIL", schiphol, amsterdam, { agency: "NS", start })])),
    ).toBeUndefined();
  });

  it("Netherlands with an international or open-access train, or a ferry: nothing", () => {
    expect(
      itineraryFare(trip([ride("REGIONAL_RAIL", schiphol, amsterdam, { agency: "GoVolta" })])),
    ).toBeUndefined();
    expect(itineraryFare(trip([ride("FERRY", schiphol, amsterdam)]))).toBeUndefined();
    // the Intercity direct costs a supplement between Schiphol and Rotterdam
    const icd = { agency: "NS", line: "Intercity direct" };
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", schiphol, amsterdam, icd)]))).toBeUndefined();
    // night buses have flat fares
    const n85 = { agency: "GVB", line: "N 85" }; // as OpenOV names it
    expect(itineraryFare(trip([ride("BUS", amsterdam, amsterdam, n85)]))).toBeUndefined();
    // heritage railways
    const snelbus = { agency: "NS", line: "Snelbus ipv trein" };
    expect(itineraryFare(trip([ride("BUS", schiphol, amsterdam, snelbus)]))).toBeUndefined();
    const ms1 = { agency: "Miljoenenlijn", line: "MS1" };
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", schiphol, amsterdam, ms1)]))).toBeUndefined();
    // "ICD7", as OpenOV names the routes
    const icd7 = { agency: "NS", line: "ICD7" };
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", schiphol, amsterdam, icd7)]))).toBeUndefined();
  });

  it("Germany: no label on railways the Deutschlandticket doesn't cover", () => {
    const garmisch = stop("Garmisch-Partenkirchen", [11.096, 47.491], "de_de:09180:1");
    const eibsee = stop("Eibsee", [10.99, 47.457], "de_de:09180:2");
    const rb64 = { agency: "Bayerische Zugspitzbahn", line: "RB64" };
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", garmisch, eibsee, rb64)]))).toBeUndefined();
    const sdg = { agency: "SDG Sächsische Dampfeisenbahngesellschaft mbH" };
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", koeln, berlinHbf, sdg)]))).toBeUndefined();
    const lgb = { agency: "DB-Nahverkehr", line: "Lößnitzgrundbahn" };
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", koeln, berlinHbf, lgb)]))).toBeUndefined();
    const airport = { agency: "DSW21", line: "AirportExpress" };
    expect(itineraryFare(trip([ride("BUS", koeln, koeln, airport)]))).toBeUndefined();
    // Eurobahn and Vias are excluded in the Netherlands only
    const eurobahn = { agency: "eurobahn", line: "RE 13" };
    expect(itineraryFare(trip([ride("REGIONAL_RAIL", koeln, berlinHbf, eurobahn)]))).toEqual({
      kind: "deutschlandticket",
    });
  });

  it("a shared bike in it, or no ride at all: nothing", () => {
    const rental: TransitLeg = { ...walk(luxGare, kirchberg), kind: "rental" };
    expect(itineraryFare(trip([rental, ride("TRAM", luxGare, kirchberg)]))).toBeUndefined();
    expect(itineraryFare(trip([walk(luxGare, kirchberg)]))).toBeUndefined();
  });
});

describe("with stops on the way", () => {
  const chain = (parts: TransitLeg[][], missing = false): TransitItinerary => ({
    ...trip(parts.flat()),
    sections: parts.map((_, k) => ({
      from: parts.slice(0, k).flat().length,
      ...{ start: T0, end: T0, stayMin: 0, missing: missing && k === 1 },
    })),
  });
  const there = ride("REGIONAL_RAIL", amsterdam, utrecht);
  const back = ride("REGIONAL_RAIL", utrecht, amsterdam);

  it("adds the tickets of the sections", () => {
    const one = itineraryFare(trip([there]));
    if (one?.kind !== "estimate") throw new Error("no fare for one way");
    const both = { kind: "estimate", cents: 2 * one.cents };
    expect(itineraryFare(chain([[there], [back]]))).toEqual(both);
    // a way on foot costs nothing
    expect(itineraryFare(chain([[there], [walk(utrecht, utrecht)], [back]]))).toEqual(both);
  });

  it("says that the Deutschlandticket covers it, but no price of a single ticket", () => {
    const local = ride("REGIONAL_RAIL", berlinHbf, potsdamHbf);
    const all = chain([[local], [ride("REGIONAL_RAIL", potsdamHbf, berlinHbf)]]);
    expect(itineraryFare(all)).toEqual({ kind: "deutschlandticket" });
    expect(itineraryFare(chain([[local], [there]]))).toBeUndefined();
  });

  it("says nothing when a section has no connection or its fare isn't known", () => {
    expect(itineraryFare(chain([[there], []], true))).toBeUndefined();
    expect(itineraryFare(chain([[there], [ride("COACH", utrecht, amsterdam)]]))).toBeUndefined();
  });

  it("doesn't group trips by their only ride: they go to stops on foot too", () => {
    const [a, b] = [chain([[there], [walk(utrecht, utrecht)]]), chain([[there], []])];
    expect(departureGroups([...[a, b].entries()], 0)).toHaveLength(2);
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

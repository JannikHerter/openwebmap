import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ROUTE_OPTIONS } from "../directions/valhalla.ts";
import { TooManyRequests } from "../lib/http.ts";
// Real MOTIS 2.11 responses (2026-11-20), trimmed: 3 itineraries / 8 stop times each.
import amsterdam from "./fixtures/plan-amsterdam-utrecht.json";
import koeln from "./fixtures/plan-koeln-duesseldorf.json";
import departuresAmsterdam from "./fixtures/stoptimes-amsterdam-centraal.json";
import departuresKoeln from "./fixtures/stoptimes-koeln-hbf.json";
import {
  contrastText,
  cssColor,
  headsignOf,
  lineLabel,
  type MotisItinerary,
  type MotisPlanResponse,
  type MotisStopTimesResponse,
  optionsQuery,
  parseDepartures,
  parseLeg,
  parsePlan,
  parseTripStops,
  planTransit,
  planUrl,
  platformOf,
  vehicleKind,
} from "./motis.ts";

const plan = (json: unknown) => parsePlan(json as MotisPlanResponse);

describe("parsePlan", () => {
  it("Köln Hbf → Düsseldorf Hbf: lines, colours, platforms, walks", () => {
    const { itineraries, laterCursor, earlierCursor } = plan(koeln);
    expect(itineraries).toHaveLength(3);
    expect(laterCursor).toMatch(/^LATER\|/);
    expect(earlierCursor).toMatch(/^EARLIER\|/);

    // RB 48 to Köln Messe/Deutz, then ICE 118 to Düsseldorf
    const [first] = itineraries;
    const transit = first?.legs.filter((l) => l.kind === "transit") ?? [];
    expect(first?.transfers).toBe(1);
    expect(transit.map((l) => l.line)).toEqual(["RB 48", "ICE 118"]);
    expect(transit[0]).toMatchObject({
      vehicle: "train",
      color: "#ffc82e",
      textColor: "#000000",
      headsign: "Wuppertal Oberbarmen Bf",
      agency: "National Express",
    });
    // DELFI's platform_code "85" is internal; the description says "Bahnsteig Gleis 1"
    expect(transit[0]?.to).toMatchObject({ name: "Köln Messe/Deutz Bf", track: "1" });
    // ICE without a GTFS colour gets the default train colour, readable text
    expect(transit[1]?.color).toBe("#475569");
    expect(transit[1]?.textColor).toBe("#ffffff");
    expect(transit[1]?.to.name).toMatch(/^Düsseldorf/);
    // times and geometry
    expect(first?.start).toBe(Date.parse("2026-11-20T17:50:00Z"));
    expect(first?.durationS).toBe(2160);
    for (const l of first?.legs ?? []) expect(l.shape.length).toBeGreaterThanOrEqual(2);
    expect(first?.legs[0]?.kind).toBe("walk");
    expect(first?.realTime).toBe(false);
  });

  it("Amsterdam Centraal → Utrecht Centraal: NS realtime delay and platform", () => {
    const { itineraries } = plan(amsterdam);
    const ic = itineraries[0]?.legs.find((l) => l.kind === "transit");
    expect(ic).toMatchObject({
      line: "Intercity",
      headsign: "Nijmegen",
      agency: "NS",
      realTime: true,
      departureDelayMin: 3,
    });
    expect(ic?.from.track).toBe("5");
    expect(ic?.intermediateStops.length).toBeGreaterThan(0);
  });

  it("accepts only known seat forecasts for running departures", () => {
    const train = (koeln as unknown as MotisPlanResponse).itineraries[0]?.legs[1];
    if (!train) throw new Error("Missing regional train in the Köln fixture");
    const ride = { ...train, secondClassDepartureForecast: "fewSeatsAvailable" };
    expect(parseLeg(ride).secondClassDepartureForecast).toBe("fewSeatsAvailable");
    for (const change of [
      { secondClassDepartureForecast: "unknown" },
      { cancelled: true },
      { from: { ...train.from, cancelled: true } },
      { mode: "WALK" as const },
    ]) {
      expect(parseLeg({ ...ride, ...change }).secondClassDepartureForecast).toBeUndefined();
    }
  });

  it("drops 0-minute walks between two legs at the same stop", () => {
    const res = koeln as unknown as MotisPlanResponse;
    const legs = res.itineraries[0]?.legs ?? [];
    const withZeroWalk: MotisPlanResponse = {
      ...res,
      itineraries: [
        {
          ...(res.itineraries[0] as MotisPlanResponse["itineraries"][number]),
          legs: [
            ...legs.slice(0, 2),
            { ...(legs[2] as (typeof legs)[number]), mode: "WALK", duration: 0 },
            ...legs.slice(3),
          ],
        },
      ],
    };
    expect(parsePlan(withZeroWalk).itineraries[0]?.legs).toHaveLength(legs.length - 1);
  });

  it("keeps a real short walk between two stops", () => {
    const res = koeln as unknown as MotisPlanResponse;
    const first = res.itineraries[0] as MotisPlanResponse["itineraries"][number];
    const legs = first.legs;
    const at = (i: number) => legs[i] as (typeof legs)[number];
    // a 45 s walk across the road from the station to the bus station (two stops)
    type Leg = (typeof legs)[number];
    const busStation: Leg["to"] = {
      ...at(3).from,
      name: "Köln Messe/Deutz Busbahnhof",
      stopId: "de_de:bus",
      lat: at(3).from.lat + 0.0005,
    };
    const across: Leg = {
      ...at(2),
      mode: "WALK" as Leg["mode"],
      duration: 45,
      from: at(1).to,
      to: busStation,
    };
    const withLegs = (middle: Leg) =>
      parsePlan({
        ...res,
        itineraries: [{ ...first, legs: [at(0), at(1), middle, ...legs.slice(3)] }],
      }).itineraries[0]?.legs ?? [];
    expect(withLegs(across)).toHaveLength(legs.length);
    // a walk between two platforms of one station: left out
    expect(withLegs({ ...across, to: at(3).from as Leg["to"] })).toHaveLength(legs.length - 1);
    // two stops of one name across the street (other ids, 40 m walked along a line): kept
    const sameName: Leg = {
      ...across,
      to: { ...busStation, name: at(1).to.name },
      distance: 40,
      legGeometry: { points: "_ibE_seK_seK_seK", precision: 5, length: 2 },
    };
    expect(withLegs(sameName)).toHaveLength(legs.length);
    // two platforms 8 m apart, 45 s walked along a line between them: kept too
    const near: Leg = {
      ...sameName,
      to: { ...sameName.to, lat: at(1).to.lat + 8 / 110_540, lon: at(1).to.lon },
    };
    expect(withLegs(near)).toHaveLength(legs.length);
    // to a stop as the destination: the transit service's walk of 0 m to it, left out
    const lastStop = (legs[legs.length - 2] as Leg).to;
    const toEnd: Leg = {
      ...(legs[legs.length - 1] as Leg),
      duration: 0,
      distance: 0,
      from: lastStop,
      to: { ...lastStop, name: "END", stopId: undefined, lat: lastStop.lat + 3 / 110_540 },
    };
    const ending = parsePlan({
      ...res,
      itineraries: [{ ...first, legs: [...legs.slice(0, -1), toEnd] }],
    }).itineraries[0]?.legs;
    expect(ending).toHaveLength(legs.length - 1);
  });

  it("keeps a short walk that has steps, or that nobody could check", () => {
    const res = koeln as unknown as MotisPlanResponse;
    const first = res.itineraries[0] as MotisPlanResponse["itineraries"][number];
    // 45 seconds from the platform to the street, by stairs
    const legsWith = (flags: { steps?: boolean; stepsUnchecked?: boolean }) =>
      parsePlan({
        ...res,
        itineraries: [
          {
            ...first,
            legs: [
              ...first.legs.slice(0, -1),
              {
                ...(first.legs.at(-1) as (typeof first.legs)[number]),
                mode: "WALK",
                duration: 45,
                ...flags,
              },
            ],
          },
        ],
      }).itineraries[0]?.legs ?? [];
    // (unflagged it is kept too now: a real walk from the last stop to the door)
    expect(legsWith({})).toHaveLength(first.legs.length);
    expect(legsWith({ steps: true })).toHaveLength(first.legs.length);
    expect(legsWith({ steps: true }).at(-1)?.steps).toBe(true);
    expect(legsWith({ stepsUnchecked: true })).toHaveLength(first.legs.length);
    expect(legsWith({ stepsUnchecked: true }).at(-1)?.stepsUnchecked).toBe(true);
  });
});

describe("parseDepartures", () => {
  it("Köln Hbf: trains and trams of the station and its tram stop", () => {
    const deps = parseDepartures(departuresKoeln as unknown as MotisStopTimesResponse);
    expect(deps).toHaveLength(8);
    const tram = deps.find((d) => d.vehicle === "tram");
    expect(tram?.stopName).toBe("Köln Dom/Hbf");
    expect(tram?.track).toMatch(/^[12]$/);
    expect(deps.map((d) => d.line)).toContain("S 12");
    // DELFI: line "55", train number 002440 → "IC 2440"
    expect(deps.find((d) => d.line.startsWith("IC"))?.line).toBe("IC 2440");
  });

  it("Amsterdam Centraal: realtime and cancellations", () => {
    const deps = parseDepartures(departuresAmsterdam as unknown as MotisStopTimesResponse);
    expect(deps.some((d) => d.realTime)).toBe(true);
    expect(deps.some((d) => d.cancelled)).toBe(true);
    const ferry = deps.find((d) => d.vehicle === "ferry");
    expect(ferry?.line).toBe("F 2");
  });

  it("finds the scheduled visit on a loop after a platform change, or declines an ambiguous match", () => {
    const board = departuresAmsterdam as unknown as MotisStopTimesResponse;
    const row = parseDepartures(board)[0];
    const place = board.stopTimes[0]?.place;
    const sample = (amsterdam as unknown as MotisPlanResponse).itineraries[0];
    const leg = sample?.legs.find((l) => l.tripId);
    if (!row || !place || !sample || !leg) throw new Error("Missing Amsterdam fixture");
    const earlier = { ...place, scheduledDeparture: "2026-11-20T17:10:00Z" };
    const moved = { ...place, stopId: "other-platform", track: "B3" };
    const trip: MotisItinerary = {
      ...sample,
      legs: [{ ...leg, from: earlier, intermediateStops: [moved] }],
    };
    const stops = parseTripStops(trip, row);
    expect(stops?.boarding).toBe(1);
    expect(stops?.calls[1]).toMatchObject({
      trackChanged: true,
      departure: { scheduled: row.scheduled, estimated: row.expected, actual: undefined },
    });
    expect(parseTripStops(trip, { ...row, stationId: "elsewhere" })).toBeNull();
    earlier.scheduledDeparture = moved.scheduledDeparture ?? "";
    expect(parseTripStops(trip, row)).toBeNull();
  });
});

describe("helpers", () => {
  it("labels lines", () => {
    expect(lineLabel({ mode: "REGIONAL_RAIL", displayName: "RE5" })).toBe("RE 5");
    expect(lineLabel({ mode: "SUBURBAN", displayName: "S6" })).toBe("S 6");
    expect(lineLabel({ mode: "HIGHSPEED_RAIL", displayName: "43", tripShortName: "000104" })).toBe(
      "ICE 104",
    );
    expect(lineLabel({ mode: "LONG_DISTANCE", displayName: "55", tripShortName: "" })).toBe(
      "IC 55",
    );
    expect(lineLabel({ mode: "HIGHSPEED_RAIL", displayName: "THA" })).toBe("THA");
    expect(lineLabel({ mode: "BUS", displayName: "132" })).toBe("132");
    expect(lineLabel({ mode: "REGIONAL_RAIL", displayName: "Intercity" })).toBe("Intercity");
    expect(
      lineLabel({ mode: "OTHER", displayName: "?", routeShortName: "?", tripShortName: "?" }),
    ).toBe("");
  });

  it("replaces vague headsigns with the trip's last stop", () => {
    expect(headsignOf("Hauptbahnhof", "Mainz, Hauptbahnhof")).toBe("Mainz, Hauptbahnhof");
    expect(headsignOf("Nijmegen", "Nijmegen")).toBe("Nijmegen");
    expect(headsignOf("", "Gein")).toBe("Gein");
    expect(headsignOf("Hbf", undefined)).toBe("Hbf");
  });

  it("picks the platform people see", () => {
    expect(platformOf({ track: "85", description: "Bahnsteig Gleis 1" })).toBe("1");
    expect(platformOf({ track: "87", description: "Bahnsteig Gleis 4+5" })).toBe("4/5");
    expect(platformOf({ track: "18", description: "Gleis 17+18" })).toBe("18");
    // moved from platform 1 to 2: the new one, not the description's planned one
    expect(platformOf({ track: "2", scheduledTrack: "1", description: "Bahnsteig Gleis 1" })).toBe(
      "2",
    );
    expect(platformOf({ scheduledTrack: "4b" })).toBe("4b");
    expect(platformOf({})).toBeUndefined();
  });

  it("leaves out the platform word the label adds", () => {
    const shown = (track: string) => platformOf({ track });
    for (const track of ["Gl. 3", "Gl.3", "Gl 3", "Gl3", "GL. 3", "Gleis 3", "Bstg. 3", "BStg. 3"])
      expect(shown(track)).toBe("3");
    for (const track of ["Pos. 3", "Stg.3", "Steig3", "Pl. 3", "Plattform 3"])
      expect(shown(track)).toBe("3");
    expect(shown("Gl.1a")).toBe("1a");
    expect(shown("Pos. 8+9")).toBe("8+9");
    expect(shown("Gl. O")).toBe("O");
    expect(shown("Bussteig B")).toBe("B");
    expect(shown("Quai A")).toBe("A");
    // other texts stay as they are
    for (const track of ["Gleis", "Gl-ZB", "Post", "PARKPL", "H.1", "Mast1", "SEV 2", "2 (U3)"])
      expect(shown(track)).toBe(track);
    expect(platformOf({ track: "Gl. 2", description: "Gleis 2+3" })).toBe("2");
    expect(platformOf({ track: "Gl. 4", scheduledTrack: "Gl. 3" })).toBe("4");
  });

  it("validates GTFS colours and picks readable text", () => {
    expect(cssColor("FFC82E")).toBe("#ffc82e");
    expect(cssColor("#00a")).toBeUndefined();
    expect(cssColor("red;background:url(x)")).toBeUndefined();
    expect(contrastText("#fff200")).toBe("#000000");
    expect(contrastText("#1d4ed8")).toBe("#ffffff");
  });

  it("maps MOTIS modes to vehicle classes", () => {
    expect(vehicleKind("SUBURBAN")).toBe("train");
    expect(vehicleKind("SUBWAY")).toBe("subway");
    expect(vehicleKind("COACH")).toBe("bus");
    expect(vehicleKind("AERIAL_LIFT")).toBe("cable");
  });

  it("builds plan URLs for the gateway", () => {
    const url = new URL(
      planUrl({
        from: [6.9583, 50.943],
        to: [6.7942, 51.2199],
        arriveBy: true,
        time: Date.parse("2026-11-23T07:30:00Z"),
      }),
      "http://x",
    );
    expect(url.pathname).toBe("/api/transit/v6/plan");
    expect(url.searchParams.get("fromPlace")).toBe("50.943000,6.958300");
    expect(url.searchParams.get("arriveBy")).toBe("true");
    expect(url.searchParams.get("time")).toBe("2026-11-23T07:30:00.000Z");
    expect(url.searchParams.get("maxPreTransitTime")).toBe("900");
  });

  it("leaves out long-distance trains and coaches for local and regional transport only", () => {
    const trip = {
      from: [6.9583, 50.943] as [number, number],
      to: [6.7942, 51.2199] as [number, number],
    };
    const plain = new URL(planUrl({ ...trip, arriveBy: false }), "http://x");
    expect(plain.searchParams.get("transitModes")).toBeNull();
    const regional = new URL(
      planUrl({ ...trip, arriveBy: false, regionalOnly: true, cursor: "abc" }),
      "http://x",
    );
    const modes = (regional.searchParams.get("transitModes") ?? "").split(",");
    expect(modes).toEqual(expect.arrayContaining(["REGIONAL_RAIL", "SUBURBAN", "BUS", "TRAM"]));
    for (const m of ["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL", "COACH", "AIRPLANE", "RAIL"])
      expect(modes).not.toContain(m);
    // a page of the plan keeps it
    expect(regional.searchParams.get("pageCursor")).toBe("abc");
  });

  it("adds time on every change and excludes whole vehicle families, even with regional only", () => {
    const trip = {
      from: [6.9, 50.9] as [number, number],
      to: [6.8, 51.2] as [number, number],
      arriveBy: true,
    };
    expect(planUrl(trip)).not.toContain("additionalTransferTime");
    for (const regionalOnly of [false, true]) {
      const url = new URL(
        planUrl({
          ...trip,
          regionalOnly,
          cursor: "long:abc",
          extraChangeMin: 10,
          excludedModes: ["bus", "subway", "cable"],
        }),
        "http://x",
      );
      expect(url.searchParams.get("additionalTransferTime")).toBe("10");
      const modes = url.searchParams.get("transitModes")?.split(",");
      expect(modes).toEqual(expect.arrayContaining(["TRAM", "FERRY", "REGIONAL_RAIL"]));
      expect(modes?.includes("HIGHSPEED_RAIL")).toBe(!regionalOnly);
      for (const m of [
        "BUS",
        "COACH",
        "ODM",
        "FLEX",
        "RIDE_SHARING",
        "SUBWAY",
        "METRO",
        "FUNICULAR",
        "AERIAL_LIFT",
        "CABLE_CAR",
      ])
        expect(modes).not.toContain(m);
    }
  });

  it("leaves a personal bike at the start, even when sharing is on", () => {
    const trip = {
      from: [6.9, 50.9] as [number, number],
      to: [6.8, 51.2] as [number, number],
      arriveBy: true,
      bikeToStop: true,
    };
    const params = (options: Partial<typeof DEFAULT_ROUTE_OPTIONS>) =>
      new URL(
        planUrl({ ...trip, ...optionsQuery({ ...DEFAULT_ROUTE_OPTIONS, ...options }) }),
        "http://x",
      ).searchParams;
    expect(params({ sharing: true }).get("preTransitModes")).toBe("WALK,BIKE");
    expect(params({ sharing: true }).get("postTransitModes")).toBe("WALK,RENTAL");
    expect(params({}).has("requireBikeTransport")).toBe(false);
    expect(params({ wheelchair: true }).get("preTransitModes")).toBeNull();
    expect(params({ bikeOnBoard: true }).get("preTransitModes")).toBeNull();
    expect(params({ parkRide: true }).get("preTransitModes")).toBe("WALK,CAR");
  });

  it("asks only for trips that carry bikes with a bike along, and then no shared ones", () => {
    const trip = {
      from: [6.9583, 50.943] as [number, number],
      to: [7.0982, 50.7323] as [number, number],
    };
    const plain = new URL(planUrl({ ...trip, arriveBy: false, sharing: true }), "http://x");
    expect(plain.searchParams.get("requireBikeTransport")).toBeNull();
    // (the service sends only the publishers of old apps to one that doesn't say it names all)
    expect(plain.searchParams.get("credits")).toBe("1");
    const bike = new URL(
      planUrl({ ...trip, arriveBy: false, sharing: true, bike: true }),
      "http://x",
    );
    expect(bike.searchParams.get("requireBikeTransport")).toBe("true");
    expect(bike.searchParams.get("preTransitModes")).toBeNull();
    expect(bike.searchParams.get("directModes")).toBe("WALK");
  });

  it("drives to a park-and-ride car park first, but not in a wheelchair", () => {
    const trip = {
      from: [6.9583, 50.943] as [number, number],
      to: [7.0982, 50.7323] as [number, number],
    };
    const pr = new URL(planUrl({ ...trip, arriveBy: false, parkRide: true }), "http://x");
    expect(pr.searchParams.get("preTransitModes")).toBe("WALK,CAR");
    // shared vehicles stay possible, the transit service leaves them out at the start
    const shared = new URL(
      planUrl({ ...trip, arriveBy: false, parkRide: true, sharing: true }),
      "http://x",
    );
    expect(shared.searchParams.get("preTransitModes")).toBe("WALK,RENTAL,CAR");
    expect(shared.searchParams.get("postTransitModes")).toBe("WALK,RENTAL");
    const wc = new URL(
      planUrl({ ...trip, arriveBy: false, parkRide: true, wheelchair: true }),
      "http://x",
    );
    expect(wc.searchParams.get("preTransitModes")).toBeNull();
    expect(optionsQuery({ ...DEFAULT_ROUTE_OPTIONS, parkRide: true, wheelchair: true })).toEqual({
      wheelchair: true,
    });
  });

  it("keeps the long walks of a retried plan when paging", () => {
    const trip = {
      from: [13.4, 52.47] as [number, number],
      to: [13.32, 52.45] as [number, number],
    };
    const long = new URL(planUrl({ ...trip, arriveBy: false, longWalk: true }), "http://x");
    expect(long.searchParams.get("maxPostTransitTime")).toBe("2700");
    const page = new URL(planUrl({ ...trip, arriveBy: false, cursor: "long:abc" }), "http://x");
    expect(page.searchParams.get("pageCursor")).toBe("abc");
    expect(page.searchParams.get("maxPreTransitTime")).toBe("2700");
  });
});

describe("shared bikes and scooters", () => {
  it("asks MOTIS for rental legs only when wanted", () => {
    const url = new URL(
      planUrl({ from: [13.41, 52.52], to: [13.39, 52.5], arriveBy: false, sharing: true }),
      "http://x",
    );
    expect(url.searchParams.get("preTransitModes")).toBe("WALK,RENTAL");
    expect(url.searchParams.get("directModes")).toBe("WALK,RENTAL");
    expect(url.searchParams.get("maxDirectTime")).toBe("1200");
    const plain = new URL(
      planUrl({ from: [13.41, 52.52], to: [13.39, 52.5], arriveBy: false }),
      "http://x",
    );
    expect(plain.searchParams.get("preTransitModes")).toBeNull();
  });
  it("carries the step-free checks of wheelchair walks", () => {
    const walk = (extra: Record<string, boolean>) =>
      parseLeg({
        mode: "WALK",
        from: { name: "START", lat: 52.38, lon: 4.9 },
        to: { name: "Centraal", lat: 52.381, lon: 4.9 },
        duration: 60,
        startTime: "2026-11-25T13:00:00Z",
        endTime: "2026-11-25T13:01:00Z",
        scheduledStartTime: "2026-11-25T13:00:00Z",
        scheduledEndTime: "2026-11-25T13:01:00Z",
        realTime: false,
        legGeometry: { points: "", precision: 6, length: 0 },
        ...extra,
      } as never);
    expect(walk({ steps: true }).steps).toBe(true);
    expect(walk({ stepsUnchecked: true }).stepsUnchecked).toBe(true);
    expect(walk({}).stepsUnchecked).toBeUndefined();
  });

  it("reads the system, station and the operator's page of a rental leg", () => {
    const leg = parseLeg({
      mode: "RENTAL",
      from: { name: "Alexanderplatz", lat: 52.52, lon: 13.41 },
      to: { name: "Ziel", lat: 52.5, lon: 13.39 },
      duration: 720,
      startTime: "2026-11-25T13:00:00Z",
      endTime: "2026-11-25T13:12:00Z",
      scheduledStartTime: "2026-11-25T13:00:00Z",
      scheduledEndTime: "2026-11-25T13:12:00Z",
      realTime: false,
      distance: 2400,
      legGeometry: { points: "", precision: 6, length: 0 },
      rental: {
        systemName: "nextbike Berlin",
        formFactor: "BICYCLE",
        fromStationName: "Alexanderplatz",
        rentalUriWeb: "https://nxtb.it/p/1",
      },
    } as never);
    expect(leg.kind).toBe("rental");
    expect(leg.rental).toEqual({
      system: "nextbike Berlin",
      formFactor: "BICYCLE",
      station: "Alexanderplatz",
      url: "https://nxtb.it/p/1",
    });
  });
});

describe("line badge text colour", () => {
  it("replaces a feed text colour that can't be read on the line colour", async () => {
    const { lineTextColor, contrastRatio } = await import("./motis.ts");
    // an orange line with white text: 2.35:1
    expect(contrastRatio("#f39200", "#ffffff")).toBeLessThan(3);
    expect(lineTextColor("#f39200", "#ffffff")).toBe("#000000");
    expect(lineTextColor("#0a3d91", "#ffffff")).toBe("#ffffff");
    expect(lineTextColor("#ffd800", undefined)).toBe("#000000");
  });
});

describe("planTransit", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the long walks of a retried plan on every page after it", async () => {
    const asked: URL[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const u = new URL(url, "http://x");
      asked.push(u);
      const long = u.searchParams.get("maxPreTransitTime") === "2700";
      return new Response(JSON.stringify(long ? koeln : { itineraries: [], direct: [] }));
    });
    const trip = {
      from: [6.9583, 50.943] as [number, number],
      to: [6.7942, 51.2199] as [number, number],
      arriveBy: false,
    };
    const first = await planTransit(trip);
    expect(asked).toHaveLength(2);
    expect(first.laterCursor).toMatch(/^long:LATER\|/);
    // the second page, and the third: each asked with the long walks
    const second = await planTransit({ ...trip, cursor: first.laterCursor as string });
    expect(asked.at(-1)?.searchParams.get("maxPreTransitTime")).toBe("2700");
    expect(second.laterCursor).toMatch(/^long:LATER\|/);
    expect(second.earlierCursor).toMatch(/^long:EARLIER\|/);
    await planTransit({ ...trip, cursor: second.laterCursor as string });
    expect(asked.at(-1)?.searchParams.get("maxPreTransitTime")).toBe("2700");
    expect(asked.at(-1)?.searchParams.get("pageCursor")).toMatch(/^LATER\|/);
  });

  it("keeps the walk of the first answer when the retry with long walks fails", async () => {
    const res = koeln as unknown as MotisPlanResponse;
    const first = res.itineraries[0] as MotisPlanResponse["itineraries"][number];
    // no connection, but a way on foot
    const walkOnly = {
      ...res,
      itineraries: [],
      direct: [{ ...first, legs: first.legs.slice(0, 1) }],
    };
    vi.stubGlobal("fetch", async (url: string) => {
      const long = new URL(url, "http://x").searchParams.get("maxPreTransitTime") === "2700";
      return long ? new Response("", { status: 503 }) : new Response(JSON.stringify(walkOnly));
    });
    const trip = {
      from: [6.9583, 50.943] as [number, number],
      to: [6.7942, 51.2199] as [number, number],
      arriveBy: false,
    };
    const plan = await planTransit(trip);
    expect(plan.itineraries).toHaveLength(0);
    expect(plan.walk).toBeDefined();
  });

  it("takes a 4xx as no connection, but a rate limit (429) as an error to retry", async () => {
    const trip = {
      from: [6.9583, 50.943] as [number, number],
      to: [6.7942, 51.2199] as [number, number],
      arriveBy: false,
    };
    const failure = (status: number) => {
      vi.stubGlobal("fetch", async () => new Response("{}", { status }));
      return planTransit(trip).catch((e: unknown) => e);
    };
    expect(await failure(422)).toMatchObject({ name: "TransitError", noRoute: true });
    expect(await failure(429)).toBeInstanceOf(TooManyRequests);
    expect(await failure(502)).toMatchObject({ name: "TransitError", noRoute: false });
  });

  it("leaves the cursors of an ordinary plan as they come", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(koeln)));
    const plan = await planTransit({
      from: [6.9583, 50.943],
      to: [6.7942, 51.2199],
      arriveBy: false,
      cursor: "LATER|x",
    });
    expect(plan.laterCursor).toMatch(/^LATER\|/);
  });
});

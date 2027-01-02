import { describe, expect, it } from "vitest";
import { overtureParams } from "../place/overture.ts";
import { queryFromState, shareableUrl, stateFromUrl } from "./url.ts";

describe("stop names in trip links", () => {
  it("reads Android's link and writes the same names, including the empty start", () => {
    // TripLinkTest checks the other direction. Only the spelling of spaces differs.
    const android =
      "dir=%3B7.000000%2C50.000000%3B8.000000%2C51.000000" +
      "&names=%7CA%257CB%20%2B%20%25257C%7CC%20%26%20D&nameEsc=1&mode=auto";
    const trip = stateFromUrl(android);
    expect(trip.waypoints.map((w) => w?.name)).toEqual([undefined, "A|B + %7C", "C & D"]);
    expect(queryFromState(trip)).toBe(android.replaceAll("%20", "+"));
  });

  it("leaves old percent text alone and never guesses which of three names goes with two stops", () => {
    const read = (names: string) =>
      stateFromUrl(`?dir=7,50;8,51&names=${names}`).waypoints.map((w) => w?.name);
    expect(read("A%257C|B")).toEqual(["A%7C", "B"]);
    expect(read("A|B|C")).toEqual(["50.00000, 7.00000", "51.00000, 8.00000"]);
  });
});

describe("stateFromUrl (public transport)", () => {
  it("restores mode=transit with a departure / arrival time", () => {
    const s = stateFromUrl(
      "?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit&at=2026-11-23T07:30:00.000Z&arrive=1",
    );
    expect(s.view).toBe("directions");
    expect(s.mode).toBe("transit");
    expect(s.waypoints.map((w) => w?.name)).toEqual(["Köln Hbf", "Düsseldorf Hbf"]);
    expect(s.transitTime).toEqual({ arriveBy: true, time: Date.parse("2026-11-23T07:30:00Z") });
  });

  it("leaves now without a time, and ignores a broken one", () => {
    expect(stateFromUrl("?dir=6.95,50.94;6.79,51.22&mode=transit").transitTime).toEqual({
      arriveBy: false,
    });
    expect(stateFromUrl("?dir=6.95,50.94;6.79,51.22&mode=transit&at=soon").transitTime).toEqual({
      arriveBy: false,
    });
  });

  it("restores a place's category (stations show departures)", () => {
    const s = stateFromUrl("?place=6.958300,50.943000&name=Köln Hbf&osm=n123&cat=railway=station");
    expect(s.place?.category).toBe("railway=station");
    expect(stateFromUrl("?place=6.95,50.94&name=X&cat=<b>").place?.category).toBeUndefined();
  });

  it("knows all of a town chosen in the start page's search", () => {
    const place = "?place=9.74,52.37&name=Hannover&osm=r59418";
    expect(stateFromUrl(`${place}&extent=9.6,52.45,9.92,52.3`).place?.bbox).toEqual([
      9.6, 52.3, 9.92, 52.45,
    ]);
    expect(stateFromUrl(`${place}&extent=9.6,152.45,9.92`).place?.bbox).toBeUndefined();
  });

  it("keeps a place from Overture Maps one (its source for the card, its id)", () => {
    const search =
      "?place=7.050000,50.880000&name=Praxis Mehring&ov=BrightQuery&ovid=1b7f0a4e-5c3d";
    const s = stateFromUrl(search);
    expect(s.place).toMatchObject({
      id: "overture:1b7f0a4e-5c3d",
      tags: { "overture:source": "BrightQuery", "overture:id": "1b7f0a4e-5c3d" },
    });
    // what urlFromState and the share link write back
    expect(s.place && overtureParams(s.place)).toEqual([
      ["ov", "BrightQuery"],
      ["ovid", "1b7f0a4e-5c3d"],
    ]);
    // words only; an OSM place is OSM's
    expect(stateFromUrl("?place=7.05,50.88&name=X&ov=<b>").place?.tags).toBeUndefined();
    expect(stateFromUrl("?place=7.05,50.88&name=X&ov=meta&ovid=a b").place).toMatchObject({
      id: "pin:7.05,50.88",
      tags: { "overture:source": "meta" },
    });
    expect(stateFromUrl("?place=7.05,50.88&name=X&osm=n1&ov=meta").place?.tags).toBeUndefined();
  });

  it("reads 'reachable within' with the times its mode offers, by public transport with a departure", () => {
    const at = "&at=2027-01-13T08:00:00.000Z";
    const read = (query: string) => stateFromUrl(`?reach=6.95,50.94&name=Köln&${query}`);
    const transit = read(`mode=transit&min=90${at}`);
    expect(transit).toMatchObject({
      ...{ view: "reach", mode: "transit", reachMinutes: 90 },
      transitTime: { time: Date.parse("2027-01-13T08:00:00Z"), arriveBy: false },
    });
    expect(queryFromState(transit)).toContain("mode=transit&min=90&at=2027-01-13");
    // chosen for walking: the least one by public transport
    expect(read("mode=transit&min=10").reachMinutes).toBe(15);
    expect(queryFromState(read("mode=transit&min=10"))).toContain("mode=transit&min=30");
    expect(read("mode=bicycle&min=90").reachMinutes).toBe(15);
    expect(read("mode=boat&min=10").mode).toBe("auto");
  });
});

describe("route options in links", () => {
  it("blocks an invalid truck link even when the device has a valid truck", () => {
    const trip = "?dir=13.41,52.52;13.37,52.52&mode=auto&veh=truck";
    for (const dimensions of ["th=43.2&tw=184.5", "th=&tw=", "th=bad&tw=0"]) {
      expect(stateFromUrl(`${trip}&${dimensions}`).options).toMatchObject({
        truckHeightM: null,
        truckWeightT: null,
      });
    }
  });

  it("moped links ignore the old fuel-saving flag and leave it out when shared", async () => {
    const { routeOptionParams, routeOptionsFrom } = await import("./url.ts");
    const { DEFAULT_ROUTE_OPTIONS } = await import("../directions/valhalla.ts");
    const scooter = { ...DEFAULT_ROUTE_OPTIONS, vehicle: "scooter" as const, eco: true };
    expect(routeOptionParams(scooter, "auto").toString()).toBe("veh=scooter");
    expect(routeOptionsFrom(new URLSearchParams("veh=scooter&eco=1"), "auto").eco).toBe(false);
  });

  it("a wheelchair walk and a truck route keep their options", async () => {
    const { routeOptionParams, routeOptionsFrom } = await import("./url.ts");
    const { DEFAULT_ROUTE_OPTIONS } = await import("../directions/valhalla.ts");
    const walk = routeOptionParams({ ...DEFAULT_ROUTE_OPTIONS, wheelchair: true }, "pedestrian");
    expect(walk.toString()).toBe("wc=1");
    expect(routeOptionsFrom(walk, "pedestrian").wheelchair).toBe(true);
    const regional = routeOptionParams({ ...DEFAULT_ROUTE_OPTIONS, regionalOnly: true }, "transit");
    expect(regional.toString()).toBe("reg=1");
    expect(routeOptionsFrom(regional, "transit").regionalOnly).toBe(true);
    expect(routeOptionsFrom(new URLSearchParams(), "transit").regionalOnly).toBe(false);
    const bike = routeOptionParams({ ...DEFAULT_ROUTE_OPTIONS, bikeOnBoard: true }, "transit");
    expect(bike.toString()).toBe("bikes=1");
    expect(routeOptionsFrom(bike, "transit").bikeOnBoard).toBe(true);
    const pr = routeOptionParams({ ...DEFAULT_ROUTE_OPTIONS, parkRide: true }, "transit");
    expect(pr.toString()).toBe("pr=1");
    expect(routeOptionsFrom(pr, "transit").parkRide).toBe(true);
    // only a transit option
    expect(
      routeOptionParams({ ...DEFAULT_ROUTE_OPTIONS, regionalOnly: true }, "auto").toString(),
    ).toBe("");
    const truck = routeOptionParams(
      { ...DEFAULT_ROUTE_OPTIONS, vehicle: "truck", truckHeightM: 3.8, avoidTolls: true },
      "auto",
    );
    expect(Object.fromEntries(truck)).toEqual({
      veh: "truck",
      th: "3.8",
      tw: "18",
      avoid: "tolls",
    });
    expect(routeOptionsFrom(truck, "auto")).toMatchObject({
      vehicle: "truck",
      truckHeightM: 3.8,
      avoidTolls: true,
      avoidHighways: false,
    });
  });
  it("a hike keeps its SAC limit, the default one stays out of the link", async () => {
    const { routeOptionParams, routeOptionsFrom } = await import("./url.ts");
    const { DEFAULT_ROUTE_OPTIONS } = await import("../directions/valhalla.ts");
    const hike = { ...DEFAULT_ROUTE_OPTIONS, walkType: "hike" as const };
    expect(routeOptionParams(hike, "pedestrian").toString()).toBe("walk=hike");
    const t4 = routeOptionParams({ ...hike, hikeDifficulty: 4 }, "pedestrian");
    expect(t4.toString()).toBe("walk=hike&sac=4");
    expect(routeOptionsFrom(t4, "pedestrian")).toMatchObject({
      walkType: "hike",
      hikeDifficulty: 4,
    });
    // a walk, a bike link, nonsense: the defaults
    expect(routeOptionParams(hike, "bicycle").toString()).toBe("");
    expect(routeOptionsFrom(new URLSearchParams("walk=hike&sac=9"), "pedestrian")).toMatchObject({
      walkType: "hike",
      hikeDifficulty: 3,
    });
    // a plain walk leaves the device's own limit alone
    expect(routeOptionsFrom(new URLSearchParams(""), "pedestrian").hikeDifficulty).toBeUndefined();
    // a wheelchair route is never a hike
    expect(routeOptionParams({ ...hike, wheelchair: true }, "pedestrian").toString()).toBe("wc=1");
  });
  it("adds nothing for the defaults and ignores nonsense", async () => {
    const { routeOptionParams, routeOptionsFrom } = await import("./url.ts");
    const { DEFAULT_ROUTE_OPTIONS } = await import("../directions/valhalla.ts");
    expect(routeOptionParams(DEFAULT_ROUTE_OPTIONS, "auto").toString()).toBe("");
    expect(routeOptionsFrom(new URLSearchParams("veh=tank&th=99"), "auto")).toMatchObject({
      vehicle: "car",
    });
    expect(
      routeOptionsFrom(new URLSearchParams("veh=tank&th=99"), "auto").truckHeightM,
    ).toBeUndefined();
  });
});

describe("shareableUrl", () => {
  it("drops a watched live share and the test drive, keeps the trip and view", () => {
    expect(
      shareableUrl(
        "https://example.org/?dir=6.96,50.94;6.77,51.23&mode=auto&live=abcdefghijklmnop&simulate=1&rules=shared#map=12/51/7",
      ),
    ).toBe("https://example.org/?dir=6.96%2C50.94%3B6.77%2C51.23&mode=auto#map=12/51/7");
  });
});

describe("shared route options", () => {
  it("a link without options means the defaults, not this device's preferences", async () => {
    const { routeOptionsFrom } = await import("./url.ts");
    expect(routeOptionsFrom(new URLSearchParams("dir=1,2;3,4"), "auto")).toMatchObject({
      vehicle: "car",
      avoidTolls: false,
      avoidHighways: false,
      avoidFerries: false,
    });
    expect(routeOptionsFrom(new URLSearchParams(""), "bicycle").bikeType).toBe("city");
  });
});

describe("planned closures in shared links", () => {
  it("keeps 'route around planned closures'", async () => {
    const { routeOptionParams, routeOptionsFrom } = await import("./url.ts");
    const { DEFAULT_ROUTE_OPTIONS } = await import("../directions/valhalla.ts");
    const p = routeOptionParams({ ...DEFAULT_ROUTE_OPTIONS, avoidPlanned: true }, "auto");
    expect(p.get("avoid")).toBe("planned");
    expect(routeOptionsFrom(p, "auto").avoidPlanned).toBe(true);
  });
});

describe("broken coordinates in links", () => {
  it("ignores empty parts instead of reading them as 0", async () => {
    const { stateFromUrl } = await import("./url.ts");
    const state = stateFromUrl("?dir=,;6.7735,51.2277&mode=auto");
    expect(state.waypoints[0]).toBeNull();
    expect(state.waypoints[1]?.lngLat).toEqual([6.7735, 51.2277]);
  });
});

describe("charging stops in shared links", () => {
  it("keeps the power and credit with the right stop, leaving unknown rates out", () => {
    const s = stateFromUrl(
      "?dir=6,51;7,51;8,51;9,51;10,51&chg=1,2,3&chgKw=,bnetza:200,ndw:Infinity&ev=150",
    );
    expect(s.waypoints[1]?.charger).toBeUndefined();
    expect(s.waypoints[2]?.charger).toEqual({ source: "bnetza", powerKw: 200 });
    expect(s.waypoints[3]?.charger).toBeUndefined();
  });

  it("keep the charge they were planned with, or the usual one", () => {
    const options = (query: string) => stateFromUrl(`?dir=6,51;7,51&ev=250${query}`).options;
    expect(options("&evs=45&evr=10")).toMatchObject({ evStartPct: 45, evReservePct: 10 });
    expect(options("")).toMatchObject({ evStartPct: 100, evReservePct: 20 });
    expect(options("&evs=0&evr=abc")).toMatchObject({ evStartPct: 100, evReservePct: 20 });
  });

  it("keep being charging stations", async () => {
    const { stateFromUrl } = await import("./url.ts");
    const state = stateFromUrl(
      "?dir=6.96,50.94;9.0,51.5;13.4,52.5&names=K|Ionity|B&chg=1&mode=auto&ev=250",
    );
    expect(state.waypoints[1]?.category).toBe("amenity=charging_station");
    expect(state.waypoints[0]?.category).toBeUndefined();
  });
});

describe("an Outing in links", () => {
  // writing the link is in the app tests (urlFromState reads the page's URL)
  it("keeps how it goes and its time, and a home of its own when one was given", async () => {
    const { stateFromUrl } = await import("./url.ts");
    const s = stateFromUrl(
      "?dir=10.663,51.7656;10.6157,51.7991&mode=pedestrian&outing=car&at=2026-12-12T08:00:00",
    );
    expect(s.outing).toEqual({ approach: "car" });
    expect(s.transitTime.time).toBe(Date.parse("2026-12-12T08:00:00"));
    const from = stateFromUrl(
      "?dir=10.663,51.7656;10.6157,51.7991&mode=pedestrian&outing=transit&ofrom=9.7409,52.3766&oname=Hannover",
    );
    expect(from.outing?.from).toMatchObject({ name: "Hannover", lngLat: [9.7409, 52.3766] });
    expect(stateFromUrl("?dir=1,2;3,4&mode=pedestrian&outing=parkride").outing).toEqual({
      approach: "parkride",
    });
  });
  it("is only for a walk or a ride", async () => {
    const { stateFromUrl } = await import("./url.ts");
    expect(stateFromUrl("?dir=1,2;3,4&mode=auto&outing=car").outing).toBeUndefined();
    expect(stateFromUrl("?dir=1,2;3,4&mode=bicycle&outing=boat").outing).toBeUndefined();
  });
});

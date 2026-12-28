import { describe, expect, it, onTestFinished, vi } from "vitest";
import { OccupancyHistory } from "../src/occupancy-history.ts";
import {
  applyRdwDynamic,
  MOBIDATA_MAX_PAGES,
  ParkingStore,
  parseGent,
  parseLuxembourg,
  parseMobiData,
  parseRdwStatic,
} from "../src/parking.ts";
import { createApp } from "../src/server.ts";

// trimmed real records (RDW Groningen "Forum", MobiData BW Esslingen)
const rdwStatic = {
  parkingFacilityInformation: {
    name: "parkeergarage Forum",
    specifications: [{ chargingPointCapacity: 10 }],
    accessPoints: [
      {
        isVehicleEntrance: true,
        accessPointLocation: [{ latitude: 53.219207, longitude: 6.57081 }],
      },
    ],
  },
};
const rdwDynamic = {
  parkingFacilityDynamicInformation: {
    facilityActualStatus: {
      open: true,
      full: true,
      parkingCapacity: 344,
      vacantSpaces: 0,
      lastUpdated: 1795612262,
    },
  },
};

// trimmed real records of data.stad.gent "bezetting-parkeergarages-real-time" (2026-12-09),
// Mobiliteitsbedrijf Gent, Modellicentie Gratis Hergebruik
const gentRecords = [
  {
    name: "Sint-Michiels",
    lastupdate: "2026-12-09T09:16:29+01:00",
    totalcapacity: 466,
    availablecapacity: 377,
    type: "carPark",
    id: "https://stad.gent/nl/mobiliteit-openbare-werken/parkeren/parkings-gent/parking-sint-michiels",
    isopennow: 1,
    temporaryclosed: 0,
    urllinkaddress:
      "https://stad.gent/nl/mobiliteit-openbare-werken/parkeren/parkings-gent/parking-sint-michiels",
    location: { lon: 3.719727740000235, lat: 51.05311004768356 },
  },
  {
    name: "Tolhuis",
    lastupdate: "2026-12-09T09:16:44+01:00",
    totalcapacity: 157,
    availablecapacity: 73,
    type: "offStreetParkingGround",
    id: "https://stad.gent/nl/mobiliteit-openbare-werken/parkeren/parkings-gent/parking-tolhuis",
    isopennow: 0,
    temporaryclosed: 0,
    location: { lon: 3.724968367281895, lat: 51.0637023559265 },
  },
  {
    name: "The Loop",
    lastupdate: "2026-12-09T09:16:44+01:00",
    totalcapacity: 2490,
    availablecapacity: 2389,
    type: "offStreetParkingGround",
    id: "https://stad.gent/nl/loop/mobiliteit-loop#Parkeerterreinen_Stad_Gent",
    isopennow: 1,
    temporaryclosed: 0,
    location: { lon: 3.6864592214319964, lat: 51.02542334883013 },
  },
];

/** A Dutch facility's count from just now (not reported full: else it's 100 % taken). */
const freshRdw = () => {
  const status = {
    ...rdwDynamic.parkingFacilityDynamicInformation.facilityActualStatus,
    full: false,
    vacantSpaces: 100,
    lastUpdated: Date.now() / 1000,
  };
  const json = { parkingFacilityDynamicInformation: { facilityActualStatus: status } };
  return new Response(JSON.stringify(json), { status: 200 });
};

describe("parking", () => {
  // Trimmed from Ville de Luxembourg, 2026-12-26, CC BY 4.0
  // https://data.public.lu/fr/datasets/mobilite-emplacements-de-parking-libres/
  const garage = {
    id: 20,
    titre: "Adenauer",
    total: 406,
    actuel: 406,
    ouvert: true,
    complet: false,
    panne: false,
    localisation: { latitude: 49.630363, longitude: 6.157175 },
  };
  const luxembourg = {
    last_build_date: "Sat, 26 Dec 2026 10:03:00 +0100",
    parking: {
      20: garage,
      18: { ...garage, id: 18, titre: "Coque", total: 211, actuel: 0, complet: true, panne: true },
    },
  };
  it("uses Luxembourg's free count, excluding faulty counters and impossible readings", () => {
    expect(parseLuxembourg(luxembourg)).toEqual([
      {
        id: "vdl:20",
        name: "Adenauer",
        source: "vdl",
        publisher: "Ville de Luxembourg (CC BY 4.0), modified",
        url: "https://data.public.lu/fr/datasets/mobilite-emplacements-de-parking-libres/",
        lngLat: [6.157175, 49.630363],
        capacity: 406,
        free: 406,
        open: true,
        full: false,
        updated: "2026-12-26T09:03:00.000Z",
      },
    ]);
    expect(parseLuxembourg({ ...luxembourg, last_build_date: "?" })).toEqual([]);
    const changed = (fields: Partial<typeof garage>) =>
      parseLuxembourg({ ...luxembourg, parking: { 20: { ...garage, ...fields } } });
    expect(changed({ localisation: { latitude: 6.157175, longitude: 49.630363 } })).toEqual([]);
    expect(changed({ id: 21 })).toEqual([]);
    expect(changed({ actuel: 407 })).toEqual([]);
    expect(changed({ actuel: 0, complet: true })[0]).toMatchObject({ free: 0, full: true });
    expect(changed({ ouvert: false })[0]?.open).toBe(false);
  });
  it("serves Luxembourg counts with the city's timestamp and records them for the usual chart", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const history = new OccupancyHistory();
    const parking = new ParkingStore(
      "test",
      (async () => Response.json(luxembourg)) as typeof fetch,
      undefined,
      history,
    );
    vi.setSystemTime(Date.parse("2026-12-26T08:05:00Z"));
    await expect(parking.refreshLuxembourg()).rejects.toThrow("no current counts");
    expect(history.size).toBe(0);
    vi.setSystemTime(Date.parse("2026-12-26T09:05:00Z"));
    await parking.refreshLuxembourg();
    expect(history.size).toBe(1);
    expect(parking.feeds().find((f) => f.status.id === "vdl")?.status).toMatchObject({
      country: "LU",
      itemCount: 1,
      dataAt: "2026-12-26T09:03:00.000Z",
      license: "CC BY 4.0",
    });
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "",
      images: {} as never,
      parking,
    });
    const sites = () => parking.inBbox(6.1, 49.6, 6.2, 49.7);
    expect((await sites()).sites[0]?.free).toBe(406);
    expect((await app.request("/v1/parking/typical?id=vdl:20")).status).toBe(404);
    vi.setSystemTime(Date.parse("2026-12-26T11:05:00Z"));
    await expect(parking.refreshLuxembourg()).rejects.toThrow("no current counts");
    expect((await sites()).sites).toEqual([]);
  });
  it("reads Ghent's car parks, keyed by their page", () => {
    const [michiels, tolhuis, loop] = parseGent(gentRecords);
    expect(michiels).toEqual({
      id: "gent:parking-sint-michiels",
      name: "Sint-Michiels",
      lngLat: [3.719727740000235, 51.05311004768356],
      capacity: 466,
      free: 377,
      updated: "2026-12-09T08:16:29.000Z",
      url: "https://stad.gent/nl/mobiliteit-openbare-werken/parkeren/parkings-gent/parking-sint-michiels",
      source: "gent",
    });
    expect(tolhuis).toMatchObject({ id: "gent:parking-tolhuis", open: false });
    expect(loop?.id).toBe("gent:mobiliteit-loop");
    expect(parseGent([{ name: "no page", location: { lon: 3.7, lat: 51 } }])).toEqual([]);
  });
  it("serves Ghent's car parks and counts them for the usual chart", async () => {
    // the fixture's counts are fresh at the time they were taken, not today
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-09T09:20:00+01:00"));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const history = new OccupancyHistory();
    const store = new ParkingStore(
      "test",
      (async () =>
        new Response(JSON.stringify({ results: gentRecords }), {
          status: 200,
        })) as unknown as typeof fetch,
      undefined,
      history,
    );
    await store.refreshGhent();
    const ghent = await store.inBbox(3.6, 51, 3.8, 51.1);
    expect(ghent.sites.map((s) => s.id)).toEqual([
      "gent:parking-sint-michiels",
      "gent:parking-tolhuis",
      "gent:mobiliteit-loop",
    ]);
    // Tolhuis is closed: its count isn't learnt from
    expect(history.size).toBe(2);
  });
  it("reads RDW facilities and their live count", () => {
    const site = parseRdwStatic("9f89a6c7", rdwStatic);
    expect(site?.lngLat).toEqual([6.57081, 53.219207]);
    expect(site?.live).toBe("https://npropendata.rdw.nl/parkingdata/v2/dynamic/9f89a6c7");
    const live = applyRdwDynamic(site as never, rdwDynamic);
    expect(live).toMatchObject({ capacity: 344, free: 0, full: true, open: true });
    expect(live.updated).toBe("2026-11-25T13:11:02.000Z");
  });
  it("keeps MobiData BW car parks with live counts only", () => {
    const sites = parseMobiData([
      {
        id: 1,
        name: "Parkhaus A",
        lat: 48.74,
        lon: 9.32,
        capacity: 337,
        has_realtime_data: true,
        realtime_free_capacity: 111,
        purpose: "CAR",
      },
      { id: 2, name: "Parkhaus B", lat: 48.7, lon: 9.3, capacity: 459, has_realtime_data: false },
    ]);
    expect(sites).toEqual([
      {
        id: "mobidata-bw:1",
        name: "Parkhaus A",
        lngLat: [9.32, 48.74],
        capacity: 337,
        free: 111,
        source: "mobidata-bw",
      },
    ]);
  });
  it("reads MobiData BW's whole list, past 30 pages, and says when the ceiling cuts it", async () => {
    // a list of `pages` pages of one site each; only the last site has a live count
    const mobiData = (pages: number) =>
      (async (url: string) => {
        if (String(url).includes("/sources"))
          return Response.json({
            items: [{ id: 7, uid: "open", attribution_license: "CC BY 4.0" }],
          });
        const start = Number(new URL(String(url)).searchParams.get("start") ?? 0);
        const site = {
          id: start,
          name: `Parkhaus ${start}`,
          lat: 48.7,
          lon: 9.3,
          capacity: 100,
          has_realtime_data: start === pages - 1,
          realtime_free_capacity: 40,
          source_id: 7,
        };
        return Response.json({
          items: [site],
          ...(start < pages - 1 ? { next_id: start + 1 } : {}),
        });
      }) as unknown as typeof fetch;
    const store = new ParkingStore("test", mobiData(35));
    const read = await store.refreshGermany();
    expect((await store.inBbox(9, 48, 10, 49)).sites.map((s) => s.id)).toEqual(["mobidata-bw:34"]);
    expect(read).toEqual({ cut: false });
    const endless = new ParkingStore("test", mobiData(MOBIDATA_MAX_PAGES + 1));
    expect(await endless.refreshGermany()).toEqual({ cut: true });
  });
  it("fetches Dutch live counts only for the area asked, and caches them", async () => {
    let calls = 0;
    const store = new ParkingStore("test", (async (url: string) => {
      calls++;
      return new Response(JSON.stringify(String(url).includes("dynamic") ? rdwDynamic : {}), {
        status: 200,
      });
    }) as unknown as typeof fetch);
    (store as unknown as { nl: unknown[] }).nl = [
      { ...(parseRdwStatic("a", rdwStatic) as object) },
      { ...(parseRdwStatic("b", rdwStatic) as object), lngLat: [4.9, 52.37] },
    ];
    const groningen = await store.inBbox(6.5, 53.2, 6.6, 53.25);
    expect(groningen.sites.map((s) => s.id)).toEqual(["rdw:a"]);
    await store.inBbox(6.5, 53.2, 6.6, 53.25);
    expect(calls).toBe(1);
  });
  it("answers wide searches from stored sites and counts without contacting RDW", async () => {
    const fetchRdw = vi.fn(async () => freshRdw());
    const parking = new ParkingStore("test", fetchRdw as unknown as typeof fetch);
    (parking as unknown as { nl: unknown[] }).nl = [parseRdwStatic("a", rdwStatic)];
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      parking,
    });
    const box = "6.5,53.2,6.6,53.25";
    const cached = () => app.request(`/v1/parking?cachedBbox=${box}`);
    expect((await app.request("/v1/parking?cachedBbox=6,53,7,54")).status).toBe(400);
    expect(await (await cached()).json()).toEqual({
      sites: [
        { id: "rdw:a", name: "parkeergarage Forum", lngLat: [6.57081, 53.219207], source: "rdw" },
      ],
    });
    expect(fetchRdw).not.toHaveBeenCalled();
    await app.request(`/v1/parking?bbox=${box}`);
    expect(await (await cached()).json()).toMatchObject({ sites: [{ id: "rdw:a", free: 100 }] });
    expect(fetchRdw).toHaveBeenCalledTimes(1);
  });
  it("leaves out Dutch facilities whose live count needs an account", async () => {
    const asked: string[] = [];
    const index = {
      ParkingFacilities: [
        { identifier: "open", staticDataUrl: "s/open", dynamicDataUrl: "d/open" },
        {
          identifier: "closed",
          staticDataUrl: "s/closed",
          dynamicDataUrl: "d/closed",
          limitedAccess: true,
        },
        { identifier: "static-only", staticDataUrl: "s/static-only" },
      ],
    };
    const store = new ParkingStore("test", (async (url: string) => {
      asked.push(String(url));
      return new Response(JSON.stringify(String(url).startsWith("s/") ? rdwStatic : index), {
        status: 200,
      });
    }) as unknown as typeof fetch);
    await store.refreshNetherlands();
    expect(asked.filter((u) => u.startsWith("s/"))).toEqual(["s/open"]);
  });
  it("counts all Dutch facilities one run at a time, and learns only from those counts", async () => {
    let calls = 0;
    const history = new OccupancyHistory();
    const store = new ParkingStore(
      "test",
      (async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 20));
        return freshRdw();
      }) as unknown as typeof fetch,
      undefined,
      history,
    );
    (store as unknown as { nl: unknown[] }).nl = ["a", "b", "c"].map((id) =>
      parseRdwStatic(id, rdwStatic),
    );
    // someone looking at the map isn't learnt from: the chart mustn't show when people look
    await store.inBbox(6.5, 53.2, 6.6, 53.25);
    expect(calls).toBe(3);
    expect(history.size).toBe(0);
    // a run still going when the next one is due: the second does nothing
    (store as unknown as { live: Map<string, unknown> }).live.clear();
    await Promise.all([store.countNetherlands(), store.countNetherlands()]);
    expect(calls).toBe(6);
    expect(history.size).toBe(3);
  });
  it("learns from its own counts only: not a view's, not one kept after a failure", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let fail = false;
      let calls = 0;
      const store = (history: OccupancyHistory) => {
        const s = new ParkingStore(
          "test",
          (async () => {
            calls++;
            return fail ? new Response("", { status: 500 }) : freshRdw();
          }) as unknown as typeof fetch,
          undefined,
          history,
        );
        (s as unknown as { nl: unknown[] }).nl = [parseRdwStatic("a", rdwStatic)];
        return s;
      };
      // a view 2 minutes before the count: the count fetches its own (else when people look
      // would decide which moment of the hour is learnt)
      const own = new OccupancyHistory();
      const a = store(own);
      await a.inBbox(6.5, 53.2, 6.6, 53.25);
      vi.setSystemTime(Date.now() + 2 * 60_000);
      await a.countNetherlands();
      expect([calls, own.size]).toEqual([2, 1]);

      const kept = new OccupancyHistory();
      const b = store(kept);
      await b.inBbox(6.5, 53.2, 6.6, 53.25);
      vi.setSystemTime(Date.now() + 10 * 60_000);
      fail = true;
      await b.countNetherlands();
      // RDW failed: the 10-minute-old count still shown isn't learnt as this hour's
      expect([calls, kept.size]).toEqual([4, 0]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("dedupeSites", () => {
  it("keeps one of two sites with the same capacity at the same place", async () => {
    const { dedupeSites } = await import("../src/parking.ts");
    const site = (id: string, lon: number, capacity: number, free?: number) => ({
      id,
      name: id,
      lngLat: [lon, 48.78] as [number, number],
      capacity,
      ...(free !== undefined ? { free } : {}),
      source: "mobidata-bw" as const,
    });
    const kept = dedupeSites([
      site("402", 9.18, 266),
      site("41798", 9.1801, 266, 40),
      site("other", 9.1801, 120),
    ]);
    expect(kept.map((s) => s.id).sort()).toEqual(["41798", "other"]);
  });
});

describe("openSources", () => {
  it("keeps publishers with an open licence only", async () => {
    const { openSources } = await import("../src/parking.ts");
    const open = openSources([
      {
        id: 1,
        uid: "karlsruhe",
        attribution_license: "Creative Commons Namensnennung - 4.0 International (CC-BY 4.0)",
      },
      { id: 2, uid: "freiburg", attribution_license: "dl-de/by-2-0" },
      { id: 3, uid: "pbw", attribution_license: null },
      {
        id: 4,
        uid: "tollcollect",
        attribution_license: "Nutzungsbedingungen der Toll Collect GmbH",
      },
      { id: 5, uid: "herrenberg", attribution_license: "CC 0 1.0" },
      { id: 6, uid: "x", attribution_license: "CC BY-NC 4.0" },
      { id: 7, uid: "y", attribution_license: "CC BY-ND 4.0" },
    ]);
    expect([...open].sort()).toEqual([1, 2, 5]);
  });
});

describe("withoutStale", () => {
  it("reads all pages of MobiData BW, only open publishers' sites, and names them", async () => {
    const site = (id: number, source_id: number) => ({
      id,
      source_id,
      name: `P${id}`,
      lat: 48 + id / 100,
      lon: 9,
      has_realtime_data: true,
      realtime_free_capacity: 5,
      realtime_data_updated_at: new Date().toISOString(),
    });
    const store = new ParkingStore("test", (async (url: string) =>
      Response.json(
        url.includes("/sources")
          ? {
              items: [
                { id: 1, uid: "a", attribution_license: "CC BY 4.0", attribution_contributor: "A" },
                { id: 2, uid: "b" },
                { id: 3, uid: "c", attribution_license: "dl-de/by-2-0" },
              ],
            }
          : url.includes("start=")
            ? { items: [site(13, 3)] }
            : { items: [site(11, 1), site(12, 2)], next_id: 13 },
      )) as unknown as typeof fetch);
    await store.refreshGermany();
    const { sites } = await store.inBbox(8, 47, 10, 49);
    expect(sites.map((s) => [s.id, s.publisher])).toEqual([
      ["mobidata-bw:11", "A"],
      ["mobidata-bw:13", "c"],
    ]);
  });

  it("drops counts the operator reported hours ago", async () => {
    const { withoutStale } = await import("../src/parking.ts");
    const now = Date.parse("2026-11-25T12:00:00Z");
    const site = {
      id: "p",
      name: "P1",
      lngLat: [5.1, 52.09] as [number, number],
      capacity: 300,
      free: 17,
      updated: "2026-11-23T12:00:00Z",
      source: "rdw" as const,
    };
    expect(withoutStale(site, now).free).toBeUndefined();
    expect(withoutStale({ ...site, updated: "2026-11-25T11:50:00Z" }, now).free).toBe(17);
  });
});

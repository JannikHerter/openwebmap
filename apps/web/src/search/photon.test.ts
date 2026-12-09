import { afterEach, describe, expect, it, vi } from "vitest";
import { firstSettlement, MAX_OSM_TAGS, mergeResults, nearbyPlaces, type Place } from "./photon.ts";

const place = (id: string, name: string, kind: string): Place => ({
  id,
  name,
  kind,
  lngLat: [0, 0],
});

describe("mergeResults (search bias)", () => {
  // Berlin, typing "Amsterdam": the biased query only returns local streets
  const biased = [
    place("W1", "Amsterdamer Straße", "street"),
    place("W2", "Amsterdamer Straße", "street"),
    place("W3", "Amsterdamer Straße", "street"),
  ];
  const global = [
    place("R1", "Amsterdam", "city"),
    place("R2", "Amsterdam", "city"),
    place("N3", "Amsterdam Airport Schiphol", "house"),
  ];

  it("puts the exact city match first and keeps the local results", () => {
    const merged = mergeResults(biased, global, "Amsterdam", 8);
    expect(merged[0]?.name).toBe("Amsterdam");
    // local results are kept (identical-looking ones merged into one)
    expect(merged.filter((p) => p.name === "Amsterdamer Straße")).toHaveLength(1);
    // non-settlement, non-exact global results (airport) are not mixed in
    expect(merged.some((p) => p.id === "N3")).toBe(false);
  });

  it("ignores case and accents, dedupes, respects the limit", () => {
    const merged = mergeResults(
      [place("R1", "Köln", "city")],
      [place("R1", "Köln", "city")],
      "koln",
      8,
    );
    expect(merged).toHaveLength(1);
    expect(mergeResults(biased, global, "amsterdam", 2)).toHaveLength(2);
  });

  it("merges results that look identical (city node + boundary, split street ways)", () => {
    const a = { ...place("N1", "Amsterdam", "city"), address: "North Holland, Netherlands" };
    const b = { ...place("R1", "Amsterdam", "city"), address: "North Holland, Netherlands" };
    expect(mergeResults([], [a, b], "Amsterdam", 8)).toHaveLength(1);
  });

  it("trusts Photon's global ranking for cities even when the localized name differs", () => {
    // en: "München" → Munich (city) first, villages named München are type district
    const global = [
      place("R1", "Munich", "city"),
      place("R2", "München", "district"),
      place("R3", "München", "district"),
    ];
    const local = [place("W1", "Münchener Straße", "street")];
    const merged = mergeResults(local, global, "München", 8);
    expect(merged[0]?.id).toBe("R1");
    expect(merged[1]?.id).toBe("W1");
  });

  it("never lets a far-away street with the same name jump ahead of local results", () => {
    const local = [place("W1", "Hauptstraße", "street")];
    const far = [place("W2", "Hauptstraße", "street")];
    expect(mergeResults(local, far, "Hauptstraße", 8)[0]?.id).toBe("W1");
  });

  it("does not disturb purely local searches", () => {
    const local = [place("N1", "Bahnhofstraße 1", "house"), place("N2", "Bahnhofstraße", "street")];
    expect(
      mergeResults(local, [place("W9", "Bahnhofstraße", "street")], "Bahnhofstraße 1", 8)[0]?.id,
    ).toBe("N1");
  });

  it("puts a well-known place of that name before local namesakes", () => {
    const famous: Place = {
      ...place("W518071791", "Brandenburger Tor", "house"),
      category: "tourism=attraction",
      address: "Berlin",
      tags: { wikidata: "Q82425" },
    };
    const street: Place = {
      ...place("W5", "Brandenburger Tor", "street"),
      category: "highway=residential",
      address: "Hürtgenwald",
    };
    const restaurant: Place = {
      ...place("N6", "Brandenburger Tor", "house"),
      category: "amenity=restaurant",
      address: "Bad Pyrmont",
      lngLat: [9.25, 51.99], // ~200 km from the view
    };
    const cologne = { center: [6.96, 50.94] as [number, number], radiusKm: 10 };
    const merged = mergeResults([street, restaurant], [famous], "Brandenburger Tor", 8, cologne);
    expect(merged.map((p) => p.id)).toEqual(["W518071791", "W5", "N6"]);
    // looking at Potsdam's own gate (also on Wikidata): the local results stay first
    const potsdam: Place = { ...famous, id: "W7", address: "Potsdam", tags: { wikidata: "Q1" } };
    expect(
      mergeResults([potsdam, street], [famous], "Brandenburger Tor", 8).map((p) => p.id),
    ).toEqual(["W7", "W5", "W518071791"]);
  });

  it("does not put a far-away station of a generic name above the local one", () => {
    const station = (id: string, city: string): Place => ({
      ...place(id, "Hauptbahnhof", "house"),
      category: "building=train_station",
      address: city,
      tags: { wikidata: `Q${id}` },
    });
    const local = [station("1", "Solingen"), { ...station("2", "Bonn"), tags: {} }];
    const merged = mergeResults(local, [station("9", "Halle (Saale)")], "Hauptbahnhof", 8);
    expect(merged[0]?.address).toBe("Solingen");
    expect(merged.findIndex((p) => p.address === "Halle (Saale)")).toBe(2);
  });

  // real Photon answers (trimmed) for the map at Cologne and Amsterdam
  const at = (id: string, name: string, lngLat: [number, number], extra: Partial<Place> = {}) => ({
    ...place(id, name, "house"),
    lngLat,
    address: id,
    ...extra,
  });
  const cologne = { center: [6.9583, 50.9413] as [number, number], radiusKm: 10 };

  it("near Cologne, 'Zoo' is Cologne's zoo, not a far district called Zoo", () => {
    const biased = [
      at("bridge", "Zoobrücke", [6.976, 50.954], {
        category: "man_made=bridge",
        tags: { wikidata: "Q1" },
      }),
      at("tickets", "Zoo-Tickets", [6.973, 50.958], { category: "shop=ticket" }),
      at("road", "Zoobrücke", [6.98, 50.951], { category: "highway=trunk" }),
      at("zoo", "Kölner Zoo", [6.977, 50.961], {
        category: "tourism=zoo",
        tags: { wikidata: "Q2" },
      }),
    ];
    const global = [
      at("hannover", "Zoo", [9.77, 52.39], {
        kind: "district",
        category: "boundary=administrative",
        tags: { wikidata: "Q3" },
      }),
    ];
    const ids = mergeResults(biased, global, "Zoo", 8, cologne).map((p) => p.id);
    expect(ids[0]).toBe("zoo");
    expect(ids.indexOf("hannover")).toBeGreaterThan(ids.indexOf("bridge"));
  });

  it("near Cologne, 'Hauptbahnhof' is Köln Hauptbahnhof", () => {
    const biased = [
      at("koeln", "Köln Hauptbahnhof", [6.959, 50.943], {
        category: "railway=station",
        tags: { wikidata: "Q4" },
      }),
      at("bonn", "Hauptbahnhof", [7.097, 50.732], { category: "railway=tram_stop" }),
    ];
    const global = [
      at("halle", "Hauptbahnhof", [11.98, 51.48], {
        category: "historic=railway_station",
        tags: { wikidata: "Q5" },
      }),
    ];
    expect(mergeResults(biased, global, "Hauptbahnhof", 8, cologne)[0]?.id).toBe("koeln");
  });

  it("near Amsterdam, 'Albert Heijn' is the shop round the corner", () => {
    const amsterdam = { center: [4.9, 52.37] as [number, number], radiusKm: 10 };
    const biased = [at("ams", "Albert Heijn", [4.904, 52.369], { category: "shop=supermarket" })];
    const global = [
      at("heerlen", "Albert Heijn", [5.97, 50.886], {
        category: "shop=supermarket",
        tags: { wikidata: "Q6" },
      }),
    ];
    expect(mergeResults(biased, global, "Albert Heijn", 8, amsterdam)[0]?.id).toBe("ams");
  });

  it("finds a landmark by its own-language name when the UI language names it otherwise", () => {
    const cathedral = at("W4532022", "Cologne Cathedral", [6.958, 50.941], {
      category: "amenity=place_of_worship",
      tags: { wikidata: "Q4176" },
    });
    const ticket = at("N1", "Kölner Dom - Zentralkasse", [6.958, 50.942], {
      category: "shop=ticket",
    });
    const native = [{ ...cathedral, name: "Kölner Dom" }];
    const ids = mergeResults(
      [ticket, cathedral],
      [cathedral],
      "Kölner Dom",
      8,
      cologne,
      native,
    ).map((p) => p.id);
    expect(ids[0]).toBe("W4532022");
  });
});

describe("mergeResults (near before far)", () => {
  it("puts the local Hauptbahnhof before a far one of the same rank", () => {
    const halle = {
      ...place("h", "Halle (Saale) Hauptbahnhof", "station"),
      lngLat: [11.98, 51.48] as [number, number],
    };
    const koeln = {
      ...place("k", "Köln Hauptbahnhof", "station"),
      lngLat: [6.958, 50.943] as [number, number],
    };
    const merged = mergeResults([halle, koeln], [halle], "Hauptbahnhof", 8, {
      center: [6.95, 50.94],
      radiusKm: 20,
    });
    expect(merged[0]?.id).toBe("k");
  });
});

describe("station names", () => {
  it("expands the usual abbreviations", async () => {
    const { expandAbbreviations } = await import("./photon.ts");
    expect(expandAbbreviations("Köln Hbf")).toBe("Köln Hauptbahnhof");
    expect(expandAbbreviations("Utrecht CS")).toBe("Utrecht Centraal");
    expect(expandAbbreviations("Bf. Siegburg")).toBe("Bahnhof Siegburg");
    expect(expandAbbreviations("Hbfstraße")).toBe("Hbfstraße");
  });

  it("ranks the station above its platforms and entrances", () => {
    const at: [number, number] = [6.958, 50.943];
    const entrance = {
      ...place("e", "Dom/Hauptbahnhof", "other"),
      lngLat: at,
      category: "railway=subway_entrance",
    };
    const station = {
      ...place("s", "Köln Hauptbahnhof", "other"),
      lngLat: at,
      category: "railway=station",
    };
    const merged = mergeResults([entrance, station], [], "Hauptbahnhof", 8, {
      center: at,
      radiusKm: 10,
    });
    expect(merged[0]?.id).toBe("s");
  });

  const at = (id: string, name: string, lngLat: [number, number], extra: Partial<Place> = {}) => ({
    ...place(id, name, "house"),
    lngLat,
    address: id,
    ...extra,
  });

  it("near Brussels, 'Grote Markt' is the Grand-Place (found by its own-language name)", () => {
    const brussels = { center: [4.3525, 50.8467] as [number, number], radiusKm: 10 };
    const leuven = at("W510485147", "Grote Markt", [4.7011, 50.8791], {
      category: "place=square",
      tags: { wikidata: "Q1" },
    });
    const grandPlace = at("W3517898", "Grand Place", [4.3525, 50.8467], {
      category: "place=square",
      tags: { wikidata: "Q2" },
    });
    const native = [{ ...grandPlace, name: "Grand-Place - Grote Markt" }, leuven];
    const merged = mergeResults([leuven, grandPlace], [leuven], "Grote Markt", 8, brussels, native);
    expect(merged[0]?.id).toBe("W3517898");
  });

  it("opens the station itself, not its building, listing or a single stop", () => {
    const hamburg = { center: [10.0, 53.55] as [number, number], radiusKm: 10 };
    const heritage = at("W1", "Hamburg Hauptbahnhof", [10.0068, 53.553], {
      category: "historic=heritage",
      tags: { wikidata: "Q1" },
    });
    const station = at("N2", "Hamburg Hauptbahnhof", [10.0064, 53.5532], {
      category: "railway=station",
      tags: { wikidata: "Q2" },
    });
    const stop = at("N3", "Hamburg Hauptbahnhof", [10.007, 53.5509], { category: "railway=stop" });
    const merged = mergeResults(
      [heritage, station, stop],
      [heritage, station],
      "Hamburg Hauptbahnhof",
      8,
      hamburg,
    );
    expect(merged[0]?.id).toBe("N2");
    expect(merged.filter((p) => p.id === "N2")).toHaveLength(1);
  });

  it("keeps a landmark beside the station named after it", () => {
    const berlin = { center: [13.41, 52.52] as [number, number], radiusKm: 10 };
    const gate = at("W518071791", "Brandenburger Tor", [13.3777, 52.5163], {
      category: "tourism=attraction",
      tags: { wikidata: "Q82425" },
    });
    const station = at("N3862767512", "Brandenburger Tor", [13.381, 52.5166], {
      category: "railway=station",
      tags: { wikidata: "Q477185" },
    });
    const merged = mergeResults([gate, station], [gate, station], "Brandenburger Tor", 8, berlin);
    expect(merged.map((p) => p.id)).toEqual(["W518071791", "N3862767512"]);
    // … but the station's railway land is the station
    const bremen = { center: [8.81, 53.08] as [number, number], radiusKm: 10 };
    const hbf = at("N8041901931", "Bremen Hauptbahnhof", [8.8134, 53.0832], {
      category: "railway=station",
    });
    const land = at("W371237889", "Bremen Hauptbahnhof", [8.8125, 53.0838], {
      category: "landuse=railway",
    });
    const both = mergeResults([land, hbf], [], "Bremen Hauptbahnhof", 8, bremen);
    expect(both.map((p) => p.id)).toEqual(["N8041901931"]);
  });

  it("a house number means that address, not the station of the street's name", () => {
    const berlin = { center: [13.41, 52.52] as [number, number], radiusKm: 10 };
    const station = at("N1", "Alexanderplatz", [13.411, 52.521], {
      category: "railway=station",
      address: "Dircksenstraße 2, 10178 Berlin",
      tags: { wikidata: "Q1" },
    });
    const house = at("N2", "Alexanderplatz 1", [13.413, 52.522], {
      category: "place=house",
      address: "Alexanderplatz 1, 10178 Berlin",
    });
    const shop = at("N3", "dm", [13.413, 52.522], {
      category: "shop=chemist",
      address: "Alexanderplatz 1, 10178 Berlin",
    });
    const ids = mergeResults([station, house, shop], [station], "Alexanderplatz 1", 8, berlin).map(
      (p) => p.id,
    );
    expect(ids.slice(0, 3)).toEqual(["N2", "N3", "N1"]);
  });

  it("'Schiphol' is the airport; 'Frankfurt' the city, then its airport", () => {
    const amsterdam = { center: [4.9, 52.37] as [number, number], radiusKm: 10 };
    const hamlet = { ...at("R1", "Schiphol", [4.76, 52.31]), kind: "district" };
    const station = at("N2", "Schiphol Airport", [4.761, 52.309], {
      category: "railway=station",
    });
    const airport = at("W3", "Amsterdam Airport Schiphol", [4.76, 52.31], {
      category: "aeroway=aerodrome",
      tags: { wikidata: "Q9694" },
    });
    const ids = mergeResults([station], [hamlet], "Schiphol", 8, amsterdam, [], [airport]).map(
      (p) => p.id,
    );
    expect(ids[0]).toBe("W3");
    const city = { ...at("R4", "Frankfurt am Main", [8.68, 50.11]), kind: "city" };
    const fra = at("W5", "Frankfurt Airport", [8.57, 50.04], { category: "aeroway=aerodrome" });
    const frankfurt = mergeResults([], [city], "Frankfurt", 8, amsterdam, [], [fra]);
    expect(frankfurt.map((p) => p.id).slice(0, 2)).toEqual(["R4", "W5"]);
  });
});

describe("nearbyPlaces", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks several times for more tags than one question takes, nearest of all first", async () => {
    const feature = (name: string, id: number, lon: number) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, 52.5] },
      properties: { name, osm_type: "N", osm_id: id, osm_key: "amenity", osm_value: "x" },
    });
    const asked: number[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const n = new URL(url, "http://x").searchParams.getAll("osm_tag").length;
      asked.push(n);
      const features =
        n === MAX_OSM_TAGS ? [feature("Far", 1, 13.42)] : [feature("Near", 2, 13.401)];
      return new Response(JSON.stringify({ type: "FeatureCollection", features }));
    });
    const tags = Array.from({ length: 20 }, (_, i) => `tourism:t${i}`);
    const found = await nearbyPlaces([13.4, 52.5], [...tags, "tourism:t0"], { radiusKm: 1 });
    expect(asked).toEqual([MAX_OSM_TAGS, 4]);
    expect(found.map((p) => p.name)).toEqual(["Near", "Far"]);
  });

  it("gives a place the index has twice once (a list's rows are keyed by it)", async () => {
    const feature = (name: string, lon: number, value = "attraction") => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, 51.05] },
      properties: { name, osm_type: "W", osm_id: 107474536, osm_key: "tourism", osm_value: value },
    });
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            type: "FeatureCollection",
            features: [feature("Belfort", 3.7248), feature("Belfort", 3.7249, "museum")],
          }),
        ),
    );
    const found = await nearbyPlaces([3.72, 51.05], ["tourism:attraction"]);
    expect(found.map((p) => p.lngLat[0])).toEqual([3.7248]);
    // and knows it is a museum too
    expect(found[0]?.otherCategories).toEqual(["tourism=museum"]);
  });
});

describe("firstSettlement", () => {
  it("takes the town, not a café of that name nearer by", () => {
    const cafe: Place = { id: "c", name: "Amsterdam", lngLat: [13.4, 52.5], kind: "house" };
    const city: Place = { id: "a", name: "Amsterdam", lngLat: [4.9, 52.37], kind: "city" };
    expect(firstSettlement([cafe, city])).toBe(city);
    expect(firstSettlement([cafe])).toBe(cafe);
    expect(firstSettlement([])).toBeUndefined();
  });
});

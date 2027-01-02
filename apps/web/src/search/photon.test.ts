import { afterEach, describe, expect, it, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  brandMatch,
  brandWords,
  cardLocalName,
  chainLeads,
  firstSettlement,
  hasCachedSearch,
  MAX_OSM_TAGS,
  mergeResults,
  nearbyPlaces,
  nearStores,
  type Place,
  placeFromPhoton,
  queryAsAirportCode,
  search,
} from "./photon.ts";

const place = (id: string, name: string, kind: string): Place => ({
  id,
  name,
  kind,
  lngLat: [0, 0],
});

it("compares the local name with the title on the card, including a shared link's title", () => {
  const zoo = { ...place("W9393789", "Berlin Zoo", "house"), localName: "Zoo Berlin" };
  expect(cardLocalName(zoo)).toBe("Zoo Berlin");
  expect(cardLocalName({ ...zoo, name: " ZOO  berlin " })).toBeUndefined();
  expect(cardLocalName({ ...zoo, name: "Zurich", localName: "Zürich" })).toBeUndefined();
  expect(cardLocalName({ ...zoo, localName: " " })).toBeUndefined();
});

it("writes the house number first where the country does", () => {
  const house = (countrycode: string, city: string) => {
    const properties = { type: "house", street: "Rue Haute", housenumber: "12", city, countrycode };
    return placeFromPhoton({ geometry: { coordinates: [2, 49] }, properties });
  };
  expect(house("FR", "Lille")).toMatchObject({ name: "12 Rue Haute" });
  expect(house("FR", "Lille").addr).toMatchObject({ street: "Rue Haute", housenumber: "12" });
  expect(house("MC", "Monaco")).toMatchObject({ name: "12 Rue Haute" });
  expect(house("BE", "Bruxelles")).toMatchObject({ name: "Rue Haute 12" });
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

  it("uses the town node for a municipality without losing its extent or a namesake station", () => {
    const area: Place = {
      ...place("R958128", "Oberstdorf", "city"),
      category: "boundary=administrative",
      country: "de",
      lngLat: [10.3119292, 47.3708539],
      bbox: [10.0829025, 47.2701114, 10.3892998, 47.4715831],
    };
    const town: Place = {
      ...place("N1580312096", area.name, "district"),
      category: "place=town",
      osm: { type: "node", id: 1580312096 },
      country: "de",
      address: "87561 Oberstdorf",
      lngLat: [10.2774409, 47.4104347],
    };
    const station: Place = {
      ...town,
      id: "N2878674660",
      osm: { type: "node", id: 2878674660 },
      category: "railway=station",
      address: "Bahnhofstraße",
      lngLat: [10.27825, 47.4112728],
    };
    const expected = [{ ...area, lngLat: town.lngLat }, station];
    expect(mergeResults([station, town], [area, town], area.name, 8)).toEqual(expected);
    expect(mergeResults([town, station, area], [], area.name, 8)).toEqual(expected);
    const other: Place = { ...town, id: "N2", address: "Elsewhere" };
    for (const local of [
      [station],
      [{ ...town, country: "at" }],
      [{ ...town, city: "Another town" }],
      [{ ...town, lngLat: [11, 48] as LngLat }],
      [town, other],
    ]) {
      expect(mergeResults(local, [area], area.name, 8)).toEqual([area, ...local]);
    }
  });

  it("puts a city whose municipality has no type of Photon's before the villages of its name", () => {
    // Toruń, as the geocoder answers in Warszawa: the municipality (1) and the city's own area (2), the village (3)
    const at = (id: number, tag: string, type: string, lngLat: LngLat, extent?: number[]) => {
      const [osm_key, osm_value] = tag.split("=");
      const tags = { osm_type: "R" as const, osm_id: id, osm_key, osm_value, countrycode: "PL" };
      return placeFromPhoton({
        geometry: { coordinates: lngLat },
        properties: { ...tags, type, name: "Toruń", ...(extent ? { extent } : {}) } as Parameters<
          typeof placeFromPhoton
        >[0]["properties"],
      });
    };
    const extent = [18.4606656, 53.0658981, 18.7422299, 52.9630691];
    const city = at(1, "boundary=administrative", "other", [18.5965831, 53.0145361], extent);
    const area = at(2, "place=city", "city", [18.6048094, 53.0102721], extent);
    const village = {
      ...at(3, "place=village", "city", [23.1326053, 51.0949792]),
      address: "Chełm",
    };
    const merged = mergeResults([area, village], [city, village], "Toruń", 8);
    // the city once, at its middle and not its area's
    expect(merged.map((p) => p.id)).toEqual(["R1", "R3"]);
    expect(merged[0]).toEqual({ ...city, lngLat: area.lngLat });
    expect(mergeResults([], [city, village], "toru", 8)[0]).toEqual(city);
    expect(firstSettlement([city, village])).toBe(city);
    // … the town's node before its area
    const node: Place = { ...area, id: "N4", osm: { type: "node", id: 4 }, lngLat: [18.6, 53.01] };
    expect(mergeResults([area, node], [city], "Toruń", 8)[0]?.lngLat).toEqual(node.lngLat);
    // … but no other kind of boundary
    const park = at(5, "boundary=protected_area", "other", [18.6, 53], extent);
    expect(mergeResults([], [park, village], "Toruń", 8)[0]).toEqual(village);
  });

  it("puts a city that Photon calls a district before the province of its name", () => {
    // Konya: the node of the city, whose municipality is called otherwise
    const city = {
      ...place("N1", "Konya", "district"),
      category: "place=city",
      address: "Karatay",
    };
    const province = { ...place("R2", "Konya", "state"), category: "place=province" };
    const stop = { ...place("N3", "Konya", "house"), address: "Ankara" };
    const ids = (global: Place[]) => mergeResults([stop], global, "Konya", 8).map((p) => p.id);
    expect(ids([city, province])).toEqual(["N1", "R2", "N3"]);
    // … but not any district
    const district = { ...city, category: "place=village" };
    expect(ids([district, province])[0]).toBe("R2");
  });

  it("keeps a county before the much smaller village of its name in it", () => {
    // Doubs: the geocoder has the département first, a village on the same river second
    const county: Place = {
      ...place("R1", "Doubs", "county"),
      lngLat: [6.4, 47.1],
      bbox: [5.7, 46.5, 7.1, 47.6],
    };
    const village: Place = {
      ...place("R2", "Doubs", "city"),
      category: "place=village",
      address: "Doubs",
      lngLat: [6.35, 46.93],
    };
    const ids = (...global: Place[]) => mergeResults([], global, "Doubs", 8).map((p) => p.id);
    expect(ids(county, village)).toEqual(["R1", "R2"]);
    // … but not before a town: Nuoro, whose province the geocoder has first
    expect(ids(county, { ...village, category: "place=town" })[0]).toBe("R2");
    // … the geocoder decides, and a village elsewhere is no part of the county
    expect(ids(village, county)[0]).toBe("R2");
    expect(ids(county, { ...village, lngLat: [2.3, 48.9] })[0]).toBe("R2");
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

  it("keeps the address title and priority when an unnamed ATM holds the house number", () => {
    const atm = placeFromPhoton({
      geometry: { coordinates: [6.958, 50.941] },
      properties: { osm_key: "amenity", osm_value: "atm", street: "Domkloster", housenumber: "4" },
    });
    const shop = { ...place("N1", "Shop", "house"), address: "Domkloster 4" };
    expect(atm.name).toBe("Domkloster 4");
    expect(mergeResults([shop, atm], [], "Domkloster 4", 8)[0]).toEqual(atm);
  });

  it("puts the house here first when its street was typed by the name on the sign", () => {
    // app in German, map on Tallinn: Viru is shown as Lehmstraße, another town has a Viru too
    const house = (id: number, street: string, city: string, at: LngLat, names?: string[]) =>
      placeFromPhoton({
        geometry: { coordinates: at },
        properties: {
          ...{ osm_type: "N", osm_id: id, osm_key: "place", osm_value: "house", type: "house" },
          ...{ street, housenumber: "5", city, countrycode: "EE" },
          ...(names ? { street_names: names } : {}),
        },
      });
    const here = house(1, "Lehmstraße", "Tallinn", [24.748, 59.437], ["Viru", "Viru Street"]);
    const there = house(2, "Viru", "Rakvere", [26.14, 59.34]);
    const other = house(3, "Vana-Viru", "Tallinn", [24.75, 59.438]);
    const view = { center: [24.75, 59.437] as LngLat, radiusKm: 10 };
    const first = (q: string, ...found: Place[]) => mergeResults(found, found, q, 8, view)[0];
    expect(first("Viru 5", other, there, here)?.name).toBe("Lehmstraße 5");
    expect(first("5 Viru", other, there, here)?.id).toBe("N1");
    expect(first("Viru 5, Tallinn", other, there, here)?.id).toBe("N1");
    expect(first("Viru 5, Rakvere", other, there, here)?.id).toBe("N2");
    expect(first("Viru 7", other, there, here)?.id).toBe("N3");
  });

  it("puts a place searched by its abbreviation before what is called after it", () => {
    const found = (id: number, key: string, value: string, name: string, at: LngLat, more = {}) =>
      placeFromPhoton({
        geometry: { coordinates: at },
        properties: {
          ...{ osm_type: "N", osm_id: id, osm_key: key, osm_value: value, type: "house" },
          ...{ name, countrycode: "DE", ...more },
        },
      });
    const taxi = found(1, "amenity", "taxi", "KaDeWe", [13.342, 52.502]);
    const store = found(2, "shop", "department_store", "Kaufhaus des Westens", [13.341, 52.5016], {
      ...{ other_names: ["KaDeWe"], extra: { wikidata: "Q1" } },
    });
    const berlin = { center: [13.4, 52.52] as LngLat, radiusKm: 10 };
    // (the geocoder's best guess worldwide is something else here)
    const ids = (q: string, biased: Place[], view = berlin) =>
      mergeResults(biased, [], q, 8, view).map((p) => p.id);
    for (const q of ["KaDeWe", "kadewe "]) expect(ids(q, [taxi, store])).toEqual(["N2", "N1"]);
    expect(mergeResults([taxi, store], [], "KaDeWe", 8, berlin)[0]?.name).toBe(
      "Kaufhaus des Westens",
    );
    // a few small letters are as likely the start of a name: the geocoder's order stays
    const munich = { center: [11.57, 48.14] as LngLat, radiusKm: 10 };
    const street = found(3, "highway", "residential", "Tumblingerstraße", [11.556, 48.126]);
    const uni = found(4, "amenity", "university", "Technische Universität", [11.567, 48.149], {
      other_names: ["TUM"],
    });
    expect(ids("TUM", [street, uni], munich)).toEqual(["N4", "N3"]);
    expect(ids("tum", [street, uni], munich)).toEqual(["N3", "N4"]);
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

  it("keeps the stadium on the city map when neither name uses the spelling typed", () => {
    const view = { center: [4.895, 52.37] as LngLat, radiusKm: 10 };
    const stadium = { category: "leisure=stadium", tags: { wikidata: "Q1" } };
    const arena = at("ams", "Johan Cruijff ArenA", [4.943, 52.314], stadium);
    const estadi = at("bcn", "Estadi Johan Cruyff", [2.05, 41.374], {
      ...stadium,
      tags: { wikidata: "Q2" },
    });
    const ids = (q: string, radiusKm = 10) =>
      mergeResults([arena], [estadi, arena], q, 8, { ...view, radiusKm }).map((p) => p.id);
    expect(ids("Johan Cruyff Arena")).toEqual(["ams", "bcn"]);
    expect(ids("Estadi Johan Cruyff")[0]).toBe("bcn");
    expect(ids("Johan Cruyff Arena", 160)[0]).toBe("bcn");
  });

  it("keeps the belfry before a distant replica named for the tower and its town", () => {
    const view = { center: [3.225, 51.212] as LngLat, radiusKm: 10 };
    const tower = at("tower", "Belfry", [3.225, 51.208], {
      localName: "Belfort",
      city: "Bruges",
      category: "man_made=tower",
      tags: { wikidata: "Q1" },
    });
    const model = at("model", "Belfort Brugge", [4.339, 50.894], {
      category: "building=miniature",
    });
    const native = [{ ...tower, name: "Belfort", city: "Brugge" }, model];
    const ids = (global: Place[], own: Place[]) =>
      mergeResults([tower, model], global, "belfort brugge", 8, view, own).map((p) => p.id);
    expect(ids([model, tower], native)).toEqual(["tower", "model"]);
    expect(ids([], [])).toEqual(["tower", "model"]);
  });

  it("keeps a landmark mapped as a street when both searches put it first", () => {
    const view = { center: [4.301, 52.07] as LngLat, radiusKm: 10 };
    const court = at("court", "Binnenhof", [4.312, 52.079], {
      kind: "street",
      category: "highway=construction",
      tags: { wikidata: "Q1" },
    });
    const station = at("station", "Binnenhof", [4.536, 51.96], {
      category: "railway=station",
      tags: { wikidata: "Q2" },
    });
    const local = [court, station];
    const ids = (global: Place[]) =>
      mergeResults(local, global, "Binnenhof", 8, view, local).map((p) => p.id);
    expect(ids(local)).toEqual(["court", "station"]);
    expect(ids([])).toEqual(["court", "station"]);
    expect(ids([station, court])[0]).toBe("station");
  });

  it("keeps a distant match when the local name differs by a qualifier or a number", () => {
    const view = { center: [-0.13, 51.51] as LngLat, radiusKm: 10 };
    const here = at("west", "Olympic Park West", [-0.14, 51.515], {
      category: "leisure=park",
      tags: { wikidata: "Q1" },
    });
    for (const q of ["Olympic Village", "Olympic Park East", "Olympic Park West 2"]) {
      const away = at("park", q, [2.35, 48.86], { category: "leisure=park" });
      expect(mergeResults([here, away], [away], q, 8, view)[0]).toBe(away);
    }
  });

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

  // real answers (trimmed) for the map near Riedlingen, zoomed in
  it("in the country, what is called so comes before what only begins so or is far away", () => {
    const view = { center: [9.47, 48.15] as LngLat, radiusKm: 10 };
    const first = (q: string, biased: Place[], global: Place[]) =>
      mergeResults(biased, global, q, 8, view).map((p) => p.id)[0];
    const village = { kind: "city", category: "place=village" };
    const doctor = at("ehingen", "HNO-Arzt Ehingen", [9.725, 48.283]);
    const hnojne = at("hnojne", "Hnojné", [22.07, 48.78], { tags: { wikidata: "Q670013" } });
    expect(first("hno", [doctor, hnojne], [hnojne])).toBe("ehingen");
    // nothing around is called so: the landmark being typed
    expect(first("hnoj", [doctor, hnojne], [hnojne])).toBe("hnojne");

    const office = at("office", "AOK Biberach KundenCenter Riedlingen", [9.475, 48.156]);
    const far = at("far", "AOK", [8.1, 49.55], { tags: { wikidata: "Q2632331" } });
    expect(first("aok", [office, far], [far])).toBe("office");
    // … unless the geocoder knows it to be what is meant
    expect(first("aok", [far, office], [far])).toBe("far");

    const inspection = at("inspection", "TÜV Süd", [9.48, 48.15]);
    const tuv = at("tuv", "Tuv", [9.9, 60.9], village);
    expect(first("tüv", [inspection, tuv], [far, tuv])).toBe("inspection");
    expect(first("tuv", [inspection, tuv], [far, tuv])).toBe("tuv");
  });

  it("in the country, a word every town has is the next one, a word of a sight's name the sight", () => {
    const view = { center: [9.47, 48.15] as LngLat, radiusKm: 10 };
    const first = (q: string, biased: Place[], global: Place[], native: Place[] = []) =>
      mergeResults(biased, global, q, 8, view, native).map((p) => p.id)[0];
    const near = at("saulgau", "Kino Saulgau", [9.5, 48.01], { category: "amenity=cinema" });
    const berlin = at("berlin", "Kino International", [13.42, 52.52], {
      category: "amenity=cinema",
      tags: { wikidata: "Q315578" },
    });
    expect(first("kino", [near], [berlin])).toBe("saulgau");
    expect(first("kino", [near, berlin], [berlin])).toBe("saulgau");
    // … unless the geocoder knows it to be what is meant, or it is called just that in its language
    expect(first("kino", [berlin, near], [berlin])).toBe("berlin");
    expect(first("kino", [near], [berlin], [{ ...berlin, name: "Kino" }])).toBe("berlin");

    // no reason to put another far one first
    const company = at("company", "SAP SE", [8.64, 49.29], {
      category: "office=company",
      tags: { wikidata: "Q552581" },
    });
    const farm = at("farm", "Sap", [12.6, 49.6], { category: "place=farm" });
    const dealer = at("dealer", "SAP Partner", [9.9, 48.4], { category: "office=it" });
    expect(first("sap", [farm, dealer], [company])).toBe("company");
    // … nor a street, or what isn't called so at all
    const street = at("street", "SAP-Allee", [9.48, 48.15], { category: "highway=residential" });
    expect(first("sap", [street, dealer], [company])).toBe("company");
    const mill = at("mill", "Sappi", [9.75, 48.28], { category: "man_made=works" });
    const parking = at("parking", "SAP Parkplatz", [9.9, 48.4], { category: "amenity=parking" });
    expect(first("sap", [mill, parking], [company])).toBe("company");
    const centre = at("centre", "Congress Center", [10.0, 48.4], {
      category: "amenity=conference_centre",
      tags: { wikidata: "Q1" },
    });
    const arts = at("arts", "Congress", [16.3, 48.2], {
      category: "amenity=arts_centre",
      tags: { wikidata: "Q2" },
    });
    expect(first("congress", [centre], [centre, arts])).toBe("centre");

    const optician = at("optician", "Eiffel Optic", [9.9, 48.4], { category: "shop=optician" });
    const tower = at("tower", "Eiffel Tower", [2.294, 48.858], {
      category: "man_made=tower",
      tags: { wikidata: "Q243" },
    });
    expect(first("eiffel", [optician], [tower])).toBe("tower");
  });

  // real answers (trimmed) of the geocoder, which puts the ones around first for these words
  it("a kind of place is the ones around, not the best known one anywhere", () => {
    const view = { center: [9.47, 48.15] as LngLat, radiusKm: 10 };
    const ids = (
      q: string,
      biased: Place[],
      global: Place[],
      {
        native = [],
        airports = [],
        kind = true,
      }: Partial<Record<"native" | "airports", Place[]>> & {
        kind?: boolean;
      } = {},
    ) => mergeResults(biased, global, q, 8, view, native, airports, [], kind).map((p) => p.id);
    const known = (category: string) => ({ category, tags: { wikidata: "Q1" } });

    // called "Krankenhaus Moabit" once
    const moabit = at("moabit", "Gesundheits- und Sozialzentrum Moabit", [13.35, 52.53], {
      ...known("landuse=commercial"),
    });
    const hospital = at("hospital", "SRH Krankenhaus Sigmaringen", [9.22, 48.09]);
    expect(ids("krankenhaus", [hospital], [moabit])).toEqual(["hospital"]);
    expect(ids("krankenhaus", [hospital], [moabit], { kind: false })[0]).toBe("moabit");

    // a suburb called just so, while only streets around are
    const street = at("street", "Hastane Caddesi", [9.9, 48.3], { category: "highway=secondary" });
    const suburb = at("suburb", "Hastane", [36.32, 41.29], {
      ...known("place=suburb"),
      kind: "district",
    });
    expect(ids("hastane", [street], [suburb], { native: [suburb] })).toEqual(["street", "suburb"]);

    // … also when the geocoder's list for here has both
    expect(ids("hastane", [street, suburb], [suburb])).toEqual(["street", "suburb"]);
    expect(ids("hastane", [street, suburb], [suburb], { kind: false })[0]).toBe("suburb");
    // … and what is around comes first even when it isn't called so and only a stop
    const stop = at("stop", "Museumsplatz", [9.48, 48.15], { category: "highway=bus_stop" });
    const paris = at("paris", "Museum des Louvre", [2.34, 48.86], known("tourism=museum"));
    expect(ids("museum", [stop, paris], [])).toEqual(["stop", "paris"]);
    // … wherever it comes from: the one called just so 25 km away, a chain's stores
    const biberach = at("biberach", "Museum", [9.79, 48.1], known("tourism=museum"));
    expect(ids("museum", [paris], [biberach])).toEqual(["biberach", "paris"]);
    const fuel = (id: string, lngLat: LngLat, brand?: string) =>
      at(id, "Petrol", lngLat, { category: "amenity=fuel", tags: brand ? { brand } : {} });
    const chain = [fuel("km50", [10.1, 48.3], "Petrol"), fuel("km120", [11.1, 48.15], "Petrol")];
    const petrol = (kind: boolean) =>
      mergeResults([fuel("own", [9.7, 48.2])], [], "petrol", 8, view, [], [], chain, kind);
    expect(petrol(true).map((p) => p.id)).toEqual(["km50", "own", "km120"]);
    expect(petrol(false).map((p) => p.id)).toEqual(["km50", "km120", "own"]);
    // the geocoder's order stays: it knows which ones are of the kind, whatever they are called
    const lukas = at("lukas", "Lukaskirche", [9.6, 48.2], { category: "amenity=place_of_worship" });
    const busStop = at("busStop", "Kirche", [9.48, 48.15], { category: "highway=bus_stop" });
    expect(ids("kirche", [lukas, busStop], [])).toEqual(["lukas", "busStop"]);
    expect(ids("kirche", [lukas, busStop], [], { kind: false })).toEqual(["busStop", "lukas"]);

    // an airport is one of them as well: the search for airports knows no position
    const heathrow = at(
      "heathrow",
      "Flughafen Heathrow",
      [-0.45, 51.47],
      known("aeroway=aerodrome"),
    );
    const field = at("field", "Flugplatz Mengen", [9.37, 48.05], known("aeroway=aerodrome"));
    const airports = [heathrow];
    expect(ids("flughafen", [field], [heathrow], { airports })).toEqual(["field"]);
    expect(ids("flughafen", [field], [heathrow], { airports, kind: false })[0]).toBe("heathrow");
    const here = at("here", "Flughafen Riedlingen", [9.48, 48.15], known("aeroway=aerodrome"));
    expect(ids("flughafen", [field], [here], { airports: [here] })[0]).toBe("here");
    // … not the best known one in the view before the next one
    const next = at("next", "Segelflugplatz", [9.47, 48.156], { category: "aeroway=aerodrome" });
    expect(ids("flughafen", [next, here], [], { airports: [here] })).toEqual(["next", "here"]);
    // … once, not as its terminal too; a terminal whose airport isn't found stays
    const terminal = at("terminal", "Terminal", [9.39, 48.06], { category: "aeroway=terminal" });
    expect(ids("flughafen", [terminal, field], [])).toEqual(["field"]);
    expect(ids("flughafen", [terminal, here], [])).toEqual(["terminal", "here"]);
    // … also when only the search for airports has it
    expect(ids("flughafen", [terminal], [], { airports: [field] })).toEqual(["field"]);
    expect(ids("flughafen", [terminal, field], [], { kind: false })).toContain("terminal");

    // a well-known one in the view leads only if the geocoder has it first
    const louvre = at("louvre", "Museum des Louvre", [2.34, 48.86], known("tourism=museum"));
    const inView = at("inView", "Museum Schöne Stiege", [9.47, 48.156], known("tourism=museum"));
    const other = at("other", "Museum Biberach", [9.79, 48.1], { category: "tourism=museum" });
    expect(ids("museum", [other, inView], [inView, louvre])).toEqual(["other", "inView"]);
    expect(ids("museum", [other, inView], [inView], { kind: false })[0]).toBe("inView");

    // a town of just that name is second, the word means both
    const town = (id: string, name: string) =>
      at(id, name, [26.31, 38.32], { kind: "city", category: "place=town" });
    const fountain = at("fountain", "Çeşme", [9.48, 48.15], { category: "amenity=fountain" });
    expect(ids("çeşme", [fountain], [town("town", "Çeşme")])).toEqual(["fountain", "town"]);
    // (also when the search for it anywhere fails)
    const cesme = { ...town("town", "Çeşme"), tags: { wikidata: "Q1" } };
    expect(ids("çeşme", [cesme, fountain], [])).toEqual(["fountain", "town"]);
    const spring = at("spring", "Çeşme", [9.79, 48.1], { category: "amenity=fountain" });
    const both = [spring, cesme];
    expect(ids("çeşme", both, [], { native: both })).toEqual(["spring", "town"]);
    expect(ids("çeşme", [], [cesme])).toEqual(["town"]);
    // … also one 40 km away that the geocoder has first around the map
    const burg = { ...town("burg", "Burg"), lngLat: [9.47, 48.55] as LngLat };
    const castle = at("castle", "Burg Derneck", [9.4, 48.33], { category: "historic=castle" });
    for (const global of [[burg], [castle], []])
      expect(ids("burg", [burg, castle], global)).toEqual(["castle", "burg"]);
    const [abroad, home] = [
      { ...burg, country: "be" },
      { ...castle, country: "nl" },
    ];
    for (const global of [[abroad], []])
      expect(ids("burg", [abroad, home], global)).toEqual(["castle", "burg"]);
    expect(ids("burg", [abroad], [])).toEqual(["burg"]);
    // … but not one the geocoder has after others
    const stade = town("stade", "Stade");
    const stadium = at("stadium", "Stade Lucien Desprats", [9.48, 48.2]);
    const france = at("france", "Stade de France", [2.36, 48.92], known("leisure=stadium"));
    const pitch = at("pitch", "Stade municipal", [9.6, 48.2]);
    expect(ids("stade", [stadium, pitch], [france, stade])).toEqual(["stadium", "pitch", "stade"]);
    expect(ids("stade", [stadium, pitch], [stade, france])).toEqual(["stadium", "stade", "pitch"]);
    // … nor one in another country: Stade in Germany, for a map of France
    const second = (country: string) =>
      ids("stade", [{ ...stadium, country }, pitch], [{ ...stade, country: "de" }])[1];
    expect([second("fr"), second("de")]).toEqual(["pitch", "stade"]);
    // … nor one only 64 km away that the geocoder has after others
    const nearTown = { ...town("nearTown", "Radnice"), lngLat: [9.47, 48.6] as LngLat };
    expect(ids("radnice", [stadium], [france, nearTown])[0]).toBe("stadium");
    // … nor a village, which Photon calls a "city" too, or a municipality, before the pool there
    const pool = at("pool", "Piscina comunale", [9.48, 48.15], {
      category: "leisure=swimming_pool",
    });
    for (const category of ["place=village", "boundary=administrative"]) {
      const village = at("village", "Piscina", [9.47, 48.156], {
        ...known(category),
        kind: "city",
      });
      expect(ids("piscina", [pool, village], [pool, village])).toEqual(["pool", "village"]);
    }
    const piscinaTown = { ...town("piscina", "Piscina"), lngLat: [9.47, 48.156] as LngLat };
    expect(ids("piscina", [pool, piscinaTown], [pool, piscinaTown])[0]).toBe("piscina");
    const church = at("church", "Heilig-Kreuz-Kirche", [9.48, 48.15]);
    expect(ids("kirche", [church], [town("town", "Kirchen (Sieg)")])).toEqual(["church", "town"]);

    // nothing else is called so: still found
    expect(ids("hastane", [], [suburb])).toEqual(["suburb"]);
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

  it("uses a station's city, keeping a fully named destination even far away", () => {
    const leeds = at("W1", "Leeds Railway Station", [-1.548, 53.795], {
      category: "building=train_station",
    });
    const riga = at("N2", "Riga Central", [24.12, 56.94], {
      category: "railway=station",
      city: "Rīga",
    });
    const view = { center: riga.lngLat, radiusKm: 10 };
    const first = (q: string, station: Place) =>
      mergeResults([leeds], [], q, 1, view, [], [station])[0];
    expect(first("Riga railway station", riga)).toBe(riga);
    const east = { ...riga, id: "N3", name: "Riga East" };
    const central = { ...riga, name: "Riga-Central" };
    expect(
      mergeResults([leeds], [], "Riga Central train station", 1, view, [], [east, central])[0],
    ).toBe(central);
    expect(first("Leeds Railway Station", { ...riga, name: "Leeds" })).toBe(leeds);
  });

  it("uses the city across languages without taking a namesake abroad", () => {
    const city = at("R1", "Bruges", [3.22, 51.21], {
      category: "place=city",
      country: "be",
      bbox: [3.13, 51.16, 3.31, 51.36],
    });
    const namesake = at("N2", "Bruges", [-0.62, 44.88], {
      category: "railway=station",
      country: "fr",
    });
    const building = at("W3", "Station Brugge", [3.22, 51.2], {
      category: "building=train_station",
      country: "be",
      city: "Brügge",
    });
    const other = at("W4", "Gent-Sint-Pieters", [3.71, 51.04], {
      category: "building=train_station",
      country: "be",
    });
    const results = (filtered: Place[], ...global: Place[]) =>
      mergeResults([other], global, "Bruges railway station", 8, undefined, [], filtered);
    expect(results([city, namesake])).toEqual([]);
    expect(results([city, namesake], other, building)[0]).toBe(building);
    expect(results([namesake, city])[0]).toBe(namesake);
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

  it("opens the station listed as historic even when its name is abbreviated", () => {
    const tags = { wikidata: "Q704354" };
    const listing = at("W22764481", "Dresden Hauptbahnhof", [13.731467, 51.040393], {
      category: "historic=railway_station",
      tags,
    });
    const station = at("N25397500", "Dresden Hbf", [13.732077, 51.040245], {
      category: "railway=station",
      tags,
    });
    const works = at("W394612097", "Dresden Hauptbahnhof: Erneuerung Hallendach", [13.736, 51.04], {
      category: "landuse=construction",
    });
    const results = mergeResults([listing, station, works], [listing, station], listing.name, 8);
    expect(results).toEqual([station, works]);
    expect(mergeResults([listing], [station], listing.name, 1)).toEqual([station]);
    expect(mergeResults([listing], [], listing.name, 8)).toEqual([listing]);
  });

  it("keeps a former station unless a nearby station shares its Wikidata item", () => {
    const old = at("W1", "Bahnhof", [8, 50], { category: "historic=railway_station" });
    const station = at("N2", old.name, [8.001, 50], { category: "railway=station" });
    const listed = { ...old, tags: { wikidata: "Q1" } };
    const other = { ...station, tags: { wikidata: "Q2" } };
    const far = { ...station, tags: listed.tags, lngLat: [8.01, 50] as LngLat };
    for (const pair of [
      [old, station],
      [listed, other],
      [listed, far],
    ]) {
      expect(mergeResults(pair, [], old.name, 8)).toEqual(pair);
    }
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

  it("a French house number means that address in either order", () => {
    const lyon = { center: [4.83, 45.76] as [number, number], radiusKm: 10 };
    const station = at("N1", "Place Bellecour", [4.832, 45.757], {
      category: "railway=station",
      address: "69002 Lyon",
      tags: { wikidata: "Q1" },
    });
    const house = at("N2", "1 bis Place Bellecour", [4.833, 45.758], {
      category: "place=house",
      address: "1 bis Place Bellecour, 69002 Lyon",
    });
    for (const q of [
      "1 bis place Bellecour, Lyon",
      "1bis Place Bellecour",
      "Place Bellecour 1 bis",
    ])
      expect(mergeResults([station, house], [station], q, 8, lyon)[0]?.id, q).toBe("N2");
    // a name that starts with a number is none: the well-known place stays before the near one
    const pub = at("N3", "3 Fonteinen", [4.831, 45.761], { address: "Lyon" });
    const brewery = at("N4", "3 Fonteinen", [4.3, 50.76], {
      address: "Beersel",
      category: "craft=brewery",
      tags: { wikidata: "Q2" },
    });
    const names = mergeResults([brewery, pub], [], "3 Fonteinen", 8, lyon).map((p) => p.id);
    expect(names).toEqual(["N4", "N3"]);
  });

  it("keeps a nearby landmark ahead of a distant airfield sharing its words", () => {
    const paris = { center: [2.353, 48.856] as LngLat, radiusKm: 10 };
    const cathedral = at("W1", "Cathedral of Notre Dame", [2.35, 48.853], {
      category: "amenity=place_of_worship",
      tags: { wikidata: "Q2981" },
    });
    const field = at("N2", "Altisurface de Notre-Dame-de-la-Salette", [5.963, 44.842], {
      category: "aeroway=aerodrome",
    });
    const hotel = at("N3", "Hôtel Notre Dame", [2.351, 48.852]);
    const ids = (airport: Place, global: Place[] = [cathedral], view = paris) =>
      mergeResults([cathedral, hotel], global, "Notre Dame", 8, view, [], [airport]).map(
        (p) => p.id,
      );
    expect(ids(field)).toEqual(["W1", "N2", "N3"]);
    // From the next town, the landmark is just outside the view.
    expect(ids(field, [cathedral], { ...paris, center: [2.1, 48.85] })[0]).toBe("W1");
    expect(ids(field, [])).toEqual(["W1", "N2", "N3"]); // the optional global lookup failed
    const city = place("R4", "Notre Dame", "city");
    expect(ids(field, [city])).toEqual(["R4", "N2", "W1", "N3"]);
    // A close airport, its whole name or a well-known airport still wins.
    expect(ids({ ...field, lngLat: [2.55, 49.01] })[0]).toBe("N2");
    expect(ids({ ...field, name: "Notre Dame" })[0]).toBe("N2");
    expect(ids({ ...field, tags: { wikidata: "Q2" } })[0]).toBe("N2");
  });

  it("recognises the full name across a hyphen when ranking a landmark and an airfield", () => {
    const view = { center: [6.92, 45.01] as LngLat, radiusKm: 10 };
    const church = at("W1", "Notre Dame des Neiges", [6.922, 45.007], {
      category: "amenity=place_of_worship",
      tags: { wikidata: "Q1" },
    });
    const field = at("N2", "Altisurface Notre-Dame-des-Neiges-Abbaye", [3.928, 44.601], {
      category: "aeroway=aerodrome",
    });
    const sign = at("N3", "Notre-Dame des Neiges", [6.59, 44.897]);
    const ids = (airport: Place) =>
      mergeResults([church, sign], [], sign.name, 8, view, [], [airport]).map((p) => p.id);
    expect(ids(field)).toEqual(["W1", "N2", "N3"]);
    expect(ids({ ...field, name: church.name })[0]).toBe("N2");
    expect(ids({ ...field, name: "Altisurface Notre Dame des Neiges" })).toEqual(["W1", "N3"]);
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

  it("finds an airport by its code: first, in small letters only where no name starts so", () => {
    const amsterdam = { center: [4.9, 52.37] as [number, number], radiusKm: 10 };
    const city = { ...at("R4", "Frankfurt am Main", [8.68, 50.11]), kind: "city" };
    const fra = at("W5", "Frankfurt Airport", [8.57, 50.04], {
      category: "aeroway=aerodrome",
      tags: { iata: "FRA", icao: "EDDF" },
    });
    const ids = (q: string) =>
      mergeResults([], [city], q, 8, amsterdam, [], [fra])
        .map((p) => p.id)
        .slice(0, 2);
    expect(ids("FRA")).toEqual(["W5", "R4"]);
    expect(ids("EDDF")).toEqual(["W5", "R4"]);
    const cgnCode = at("W14", "Köln/Bonn Airport", [7.14, 50.87], {
      category: "aeroway=aerodrome",
      tags: { iata: "CGN", icao: "EDDK" },
    });
    // in small letters the start of a name: "fra" is on the way to Frankfurt; "eddf" is no name
    expect(ids("fra")).toEqual(["R4"]);
    const eddelak = { ...at("R10", "Eddelak", [9.15, 53.95]), kind: "village" };
    expect(mergeResults([eddelak], [], "eddf", 8, amsterdam, [], [fra]).map((p) => p.id)).toEqual([
      "W5",
      "R10",
    ]);
    // a business named after the code is no name on the way: "cgn" beside "CGN Pharma GmbH"
    const pharma = at("N13", "CGN Pharma GmbH", [6.95, 50.94]);
    expect(mergeResults([pharma], [], "cgn", 8, amsterdam, [], [cgnCode]).map((p) => p.id)).toEqual(
      ["W14", "N13"],
    );
    // "bon" near Bonn: Bonn, not Bonaire's airport (BON)
    const bonaire = at("W11", "Bonaire International Airport", [-68.27, 12.13], {
      category: "aeroway=aerodrome",
      tags: { iata: "BON" },
    });
    const bonnCity = { ...at("R12", "Bonn", [7.1, 50.73]), kind: "city" };
    expect(
      mergeResults([], [bonnCity], "bon", 8, amsterdam, [], [bonaire]).map((p) => p.id),
    ).toEqual(["R12"]);
    // not its code: the filtered lookup's best aerodrome stays out
    expect(ids("FRB")).toEqual(["R4"]);
    // a short word of its name only where a place is called just that: "Den" is the start of
    // "Den Haag", not Den Helder Airport; "Bonn" is the city, then Köln/Bonn Airport
    const denHaag = { ...at("R6", "Den Haag", [4.3, 52.08]), kind: "city" };
    const helder = at("W7", "Den Helder Airport", [4.78, 52.92], { category: "aeroway=aerodrome" });
    expect(mergeResults([], [denHaag], "Den", 8, amsterdam, [], [helder]).map((p) => p.id)).toEqual(
      ["R6"],
    );
    const bonn = { ...at("R8", "Bonn", [7.1, 50.73]), kind: "city" };
    const cgn = at("W9", "Köln/Bonn Airport", [7.14, 50.87], { category: "aeroway=aerodrome" });
    expect(mergeResults([], [bonn], "Bonn", 8, amsterdam, [], [cgn]).map((p) => p.id)).toEqual([
      "R8",
      "W9",
    ]);
  });
});

describe("queryAsAirportCode", () => {
  it("takes 3–4 letters and digits with a letter, in capitals", () => {
    expect(queryAsAirportCode(" fra ")).toBe("FRA");
    expect(queryAsAirportCode("EDDF")).toBe("EDDF");
    expect(queryAsAirportCode("1012")).toBeUndefined();
    expect(queryAsAirportCode("Köln")).toBeUndefined();
    expect(queryAsAirportCode("Frankfurt")).toBeUndefined();
  });
});

it("writes an address in its country's order", () => {
  const at = (properties: Parameters<typeof placeFromPhoton>[0]["properties"]) => {
    const p = placeFromPhoton({ geometry: { coordinates: [0, 0] }, properties });
    return [p.name, p.address];
  };
  const house = { type: "house", housenumber: "10" };
  expect(
    at({
      ...house,
      street: "Downing Street",
      postcode: "SW1A 2AA",
      city: "London",
      countrycode: "GB",
    }),
  ).toEqual(["10 Downing Street", "10 Downing Street, London SW1A 2AA, United Kingdom"]);
  expect(
    at({ ...house, street: "Calle Mayor", postcode: "28013", city: "Madrid", countrycode: "ES" }),
  ).toEqual(["Calle Mayor 10", "Calle Mayor 10, 28013 Madrid, Spain"]);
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

  it("keeps addresses starting with a digit in either street order", async () => {
    const feature = (id: number, properties: object) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [3.06, 50.63] },
      properties: {
        osm_type: "N",
        osm_id: id,
        osm_key: "shop",
        osm_value: "bakery",
        ...properties,
      },
    });
    const address = { street: "Rue Haute", housenumber: "12", countrycode: "FR" };
    const features = [
      feature(1, address),
      feature(2, { ...address, name: "7" }),
      feature(3, { ...address, housenumber: "12;14" }),
      feature(4, { street: "1 Sierpnia", housenumber: "36a", countrycode: "PL" }),
    ];
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ type: "FeatureCollection", features })),
    );
    const found = await nearbyPlaces([3.06, 50.63], ["shop:bakery"], { radiusKm: 1 });
    expect(found.map((p) => p.name)).toEqual([
      "12 Rue Haute",
      "12 / 14 Rue Haute",
      "1 Sierpnia 36a",
    ]);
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

describe("chains (brand search)", () => {
  // the map near Riedlingen; Photon's text search found IKEA objects all over the country
  const riedlingen = { center: [9.475, 48.155] as [number, number], radiusKm: 40 };
  const store = (id: string, city: string, lngLat: [number, number]): Place => ({
    id,
    name: "IKEA",
    lngLat,
    address: city,
    category: "shop=furniture",
    tags: { brand: "IKEA" },
  });
  const ulm = store("W1", "Ulm", [10.02, 48.39]);
  const sindelfingen = store("W2", "Sindelfingen", [9.0, 48.69]);
  const ludwigsburg = store("W3", "Ludwigsburg", [9.17, 48.92]);
  // well known (Wikidata): still no landmark before the nearest stores
  const taufkirchen = {
    ...store("W4", "Taufkirchen", [11.6, 48.04]),
    tags: { brand: "IKEA", wikidata: "Q1" },
  };
  const tower: Place = {
    id: "N5",
    name: "IKEA",
    lngLat: [6.79, 51.23],
    address: "Düsseldorf",
    category: "man_made=tower",
  };
  const carSharing: Place = {
    ...tower,
    id: "N6",
    address: "Köln",
    category: "amenity=car_sharing",
  };
  const landuse: Place = { ...tower, id: "W7", address: "Bielefeld", category: "landuse=retail" };
  const restaurant: Place = {
    ...store("N8", "Ulm", [10.021, 48.391]),
    name: "IKEA Restaurant",
    category: "amenity=fast_food",
  };
  const textSearch = [taufkirchen, tower, ulm, landuse, carSharing, restaurant];

  it("shows the nearest stores, not the tower or car sharing", () => {
    const ids = mergeResults(
      textSearch,
      // the land use is a "locality" to Photon
      [taufkirchen, { ...landuse, kind: "locality" }],
      "ikea",
      8,
      riedlingen,
      [],
      [],
      [ulm, sindelfingen, ludwigsburg],
    ).map((p) => p.id);
    // a farther store the text search found is the chain's list's; its restaurant (another
    // class) stays after the stores; things beside them that only carry the name are left out
    expect(ids).toEqual(["W1", "W2", "W3", "N8"]);
  });

  it("without a chain, the text search's order is kept", () => {
    const ids = mergeResults(textSearch, [], "ikea", 8, riedlingen).map((p) => p.id);
    expect(ids).toContain("W4");
    expect(ids.indexOf("N5")).toBeLessThan(ids.indexOf("N8"));
  });

  it("a bank mapped by name only is one of the chain's stores, its bus stop isn't", () => {
    const bank = (id: string, brand?: string): Place => ({
      id,
      name: "Sparkasse",
      lngLat: [9.47, 48.15],
      address: id,
      category: "amenity=bank",
      ...(brand ? { tags: { brand } } : {}),
    });
    const stop: Place = { ...bank("N3"), category: "highway=bus_stop" };
    const ids = mergeResults(
      [stop, bank("N2")],
      [],
      "sparkasse",
      8,
      riedlingen,
      [],
      [],
      [bank("N1", "Sparkasse")],
    ).map((p) => p.id);
    expect(ids).toEqual(["N1", "N2"]);
  });

  it("keeps what only shares the chain's word: the pharmacy, the hamlet, the street", () => {
    // near Hamburg, a chain of bakeries called "Wolf" (were it big and near enough to be one)
    const near = { center: [9.99, 53.55] as [number, number], radiusKm: 20 };
    const at = (id: string, name: string, category: string, extra: Partial<Place> = {}): Place => ({
      id,
      name,
      lngLat: [9.99, 53.55],
      category,
      ...extra,
    });
    const bakery = at("B1", "Wolf", "shop=bakery", { tags: { brand: "Wolf" } });
    const textSearch = [
      at("N1", "Wolf Apotheke", "amenity=pharmacy"),
      at("N2", "Restaurant Wolf", "amenity=restaurant"),
      at("N3", "Wolf", "place=hamlet", { kind: "locality", address: "Hamburg" }),
      at("W4", "Am Wolf", "highway=residential"),
      // what stands beside a store and carries its name: left out
      at("N5", "Wolf", "amenity=parking"),
      at("W6", "Wolf", "building=retail"),
    ];
    const ids = mergeResults(textSearch, [], "wolf", 10, near, [], [], [bakery]).map((p) => p.id);
    expect(ids).toEqual(["B1", "N1", "N2", "N3", "W4"]);
    // "Bäckerei Müller" isn't one of the chemist's stores, and stays
    const muller = at("M1", "Müller", "shop=chemist", { tags: { brand: "Müller" } });
    const others = [
      at("M2", "Bäckerei Müller", "shop=bakery"),
      at("M3", "Müller", "highway=bus_stop"),
    ];
    expect(mergeResults(others, [], "müller", 10, near, [], [], [muller]).map((p) => p.id)).toEqual(
      ["M1", "M2"],
    );
  });

  it("names the chain as most of its stores spell it", () => {
    const aldi = (id: string, brand: string): Place => ({
      id,
      name: "Aldi",
      lngLat: [9.4, 48.1],
      category: "shop=supermarket",
      tags: { brand },
    });
    expect(
      brandMatch("aldi ", [aldi("1", "ALDI SÜD"), aldi("2", "Aldi Süd"), aldi("3", "Aldi Süd")]),
    ).toEqual({ name: "Aldi Süd", query: "aldi", category: "shop=supermarket" });
    expect(brandMatch("aldi", [])).toBeUndefined();
    // Aldi Nord's stores near Essen are the chain "aldi" too
    const ids = mergeResults(
      [aldi("4", "Aldi Nord")],
      [],
      "aldi",
      8,
      riedlingen,
      [],
      [],
      [aldi("1", "ALDI SÜD")],
    ).map((p) => p.id);
    expect(ids).toEqual(["1"]);
  });

  it("names the chain the query names, not a longer one nearer by", () => {
    const station = (id: string, brand: string): Place => ({
      id,
      name: brand,
      lngLat: [10, 56],
      category: "amenity=fuel",
      tags: { brand },
    });
    const stores = [station("1", "OK express"), station("2", "OK"), station("3", "OK express")];
    expect(brandMatch("ok", stores)?.name).toBe("OK");
  });

  it("keys brands like the geocoder", () => {
    expect(brandWords("McDonald's")).toEqual(["mcdonalds"]);
    expect(brandWords("ALDI SÜD")).toEqual(["aldi", "sud"]);
    expect(brandWords("dm-drogerie markt")).toEqual(["dm", "drogerie", "markt"]);
  });
});

describe("search", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks for a chain from two letters on (dm)", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(new URL(url, "http://x").pathname);
      return new Response(JSON.stringify({ type: "FeatureCollection", features: [] }));
    });
    await search("dm", { near: [9.18, 48.78], brands: true });
    expect(asked).toContain("/api/search/brand");
    asked.length = 0;
    await search("d", { near: [9.18, 48.78], brands: true });
    expect(asked).not.toContain("/api/search/brand");
  });

  const feature = (id: number, name: string, key: string, value: string, extra = {}) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [9.18, 48.78] },
    properties: { osm_type: "N", osm_id: id, osm_key: key, osm_value: value, name, extra },
  });
  const collection = (...features: unknown[]) =>
    new Response(JSON.stringify({ type: "FeatureCollection", features }));

  it("keeps the city when only the words railway station matched elsewhere", async () => {
    const leeds = feature(1, "Leeds Railway Station", "building", "train_station");
    const varnamo = feature(2, "Värnamo", "railway", "station");
    const varna = feature(3, "Varna", "railway", "station");
    vi.stubGlobal("fetch", async (url: string) => {
      const { searchParams: params } = new URL(url, "http://x");
      if (!params.has("osm_tag")) return collection(leeds);
      return params.getAll("osm_tag").includes("railway:station") &&
        params.getAll("osm_tag").includes("place:city") &&
        params.get("q") === "Varna"
        ? collection(varnamo, varna)
        : collection();
    });
    for (const q of [
      "Varna railway station",
      "Train station in Varna",
      "Varna, rail station",
      "Varna Central railway station",
    ]) {
      const { places } = await search(q, { near: [9.5, 50.85] });
      expect(
        places.map((p) => p.id),
        q,
      ).toEqual(["N3", "N1"]);
    }
  });

  it("finds a named station missing among its shops with the existing filtered lookup", async () => {
    const shop = feature(1, "Scribbler", "shop", "gift");
    const station = feature(2, "Glasgow Central", "railway", "station");
    const requests: URLSearchParams[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const { pathname, searchParams } = new URL(url, "http://x");
      requests.push(searchParams);
      if (pathname === "/api/search/brand") return collection();
      if (!searchParams.has("osm_tag")) return collection(shop);
      return searchParams.get("osm_tag") === "railway:station" ? collection(station) : collection();
    });
    const opts = { near: [9.5, 50.85] as LngLat, zoom: 5, brands: true };
    const query = "Glasgow Central Station";
    const { places } = await search(query, opts);
    expect(places.map((p) => p.id)).toEqual(["N2", "N1"]);
    expect(requests).toHaveLength(5);
    const filtered = requests.filter((p) => p.has("osm_tag"));
    expect(filtered.map((p) => p.get("q"))).toEqual(["Glasgow Central"]);
    expect(filtered[0]?.get("lon")).toBeNull();
    expect(filtered[0]?.get("limit")).toBe("5");
    expect(hasCachedSearch(query, opts)).toBe(true);
    expect((await search("Scribbler Glasgow Central Station", opts)).places).toEqual([places[1]]);
    requests.length = 0;
    await search("Naval Air Station", opts);
    expect(requests.find((p) => p.has("osm_tag"))?.get("osm_tag")).toBe("aeroway:aerodrome");
  });

  it("only fills in a missing station beside a tenant, keeping literal names and existing results", () => {
    const cafe = { ...place("1", "Costa", "house"), category: "amenity=cafe" };
    const station = { ...place("2", "Edinburgh Waverley", "house"), category: "railway=station" };
    const query = "Edinburgh Waverley Station";
    const results = (local: Place[], extra: Place = station) =>
      mergeResults(local, [], query, 8, undefined, [], [extra]);
    expect(results([cafe])).toEqual([station, cafe]);
    expect(results([cafe], { ...station, lngLat: [1, 1] })).toEqual([cafe]);
    expect(results([cafe], { ...station, name: "Waverley" })).toEqual([cafe]);
    expect(results([cafe, station])).toEqual([cafe, station]);
    const named = { ...cafe, name: query };
    expect(results([named])).toEqual([named]);
    const bus = { ...cafe, category: "amenity=bus_station" };
    expect(results([bus])).toEqual([bus]);
    const taxi = { ...cafe, name: "Leicester Station", category: "amenity=taxi" };
    const stationByTaxi = { ...station, name: "Leicester" };
    expect(mergeResults([taxi], [], taxi.name, 8, undefined, [], [stationByTaxi])).toEqual([
      stationByTaxi,
      taxi,
    ]);
  });

  /** The text search finds a café called "IKEA"; `/brand` answers as `brandAnswer` does. */
  const stub = (brandAnswer: () => Promise<Response>) =>
    vi.stubGlobal("fetch", async (url: string) =>
      new URL(url, "http://x").pathname === "/api/search/brand"
        ? brandAnswer()
        : collection(feature(1, "IKEA", "amenity", "cafe")),
    );

  it("can skip the typing delay only for a complete, fresh answer at the same spot", async () => {
    vi.useFakeTimers();
    try {
      const opts = { near: [9.18, 48.78] as LngLat, zoom: 12, brands: true };
      const query = "Köln Hbf";
      stub(async () => new Response("", { status: 503 }));
      await search(query, opts);
      // The text searches are cached. A missing chain lookup still needs the network.
      expect(hasCachedSearch(query, opts)).toBe(false);
      expect(hasCachedSearch(query, { ...opts, brands: false })).toBe(true);
      stub(async () => collection());
      const found = await search(query, opts);
      expect(hasCachedSearch(query, opts)).toBe(true);
      expect(hasCachedSearch(query, { ...opts, zoom: 7 })).toBe(false);
      expect(hasCachedSearch(query, { ...opts, near: [9.19, 48.78] })).toBe(false);
      expect(hasCachedSearch(query, { ...opts, limit: 1 })).toBe(false);
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      expect(await search(query, opts)).toEqual(found);
      expect(fetch).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(5 * 60_000);
      expect(hasCachedSearch(query, opts)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for names in the UI's language, and for the places' own names", async () => {
    vi.resetModules();
    vi.stubGlobal("navigator", { languages: ["tr"] });
    const { photonLang, search } = await import("./photon.ts");
    expect(photonLang).toBe("tr");
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const params = new URL(url, "http://x").searchParams;
      asked.push(url);
      return params.has("lon") && !url.includes("/brand?")
        ? collection(feature(4, "Kölner Dom", "building", "cathedral", { wikidata: "Q4176" }))
        : collection();
    });
    const { places } = await search("Kölner Dom", { near: [6.9, 50.9], brands: true });
    expect(places.map((p) => p.name)).toEqual(["Kölner Dom"]);
    // Local, native names, global, airport and brand
    expect(asked).toHaveLength(5);
    expect(new Set(asked).size).toBe(5);
    const languages = asked
      .filter((url) => !url.includes("/brand?"))
      .map((url) => new URL(url, "http://x").searchParams.get("lang"));
    expect(languages.sort()).toEqual(["default", "tr", "tr", "tr"]);
    // the global one says only roughly where the map is: which country it shows
    const global = asked.map((url) => new URL(url, "http://x").searchParams);
    expect(
      global
        .filter((p) => p.get("limit") === "5")
        .map((p) => [p.get("lon"), p.get("lat"), p.get("zoom")]),
    ).toEqual([["6.9", "50.9", "4"]]);
  });

  it("puts no far place first when the geocoder says the query is a kind of place", async () => {
    const far = feature(1, "Amerika-Gedenkbibliothek", "amenity", "library", { wikidata: "Q1" });
    far.geometry.coordinates = [13.4, 52.5];
    const near = feature(2, "Stadtbibliothek", "amenity", "library");
    const answers = (kind: object) =>
      vi.stubGlobal("fetch", async (url: string) => {
        const { zoom, osm_tag } = Object.fromEntries(new URL(url, "http://x").searchParams);
        if (osm_tag) return collection();
        const features = [zoom === "4" ? far : near];
        return new Response(JSON.stringify({ type: "FeatureCollection", features, ...kind }));
      });
    const ids = async (query: string) => {
      const { places } = await search(query, { near: [9.18, 48.78], zoom: 14 });
      return places.map((p) => p.id);
    };
    answers({ kind_word: true });
    expect(await ids("bücherei")).toEqual(["N2"]);
    // (also when it is answered from the last searches)
    expect(await ids("bücherei")).toEqual(["N2"]);
    // any other word, or a geocoder that doesn't say so
    answers({});
    expect((await ids("büchere"))[0]).toBe("N1");
  });

  it("keeps the text search's results when /brand fails or is late", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const answers: Array<() => Promise<Response>> = [
        async () => new Response("", { status: 404 }),
        async () => new Response("", { status: 503 }),
        async () => {
          throw new TypeError("network");
        },
        // after the deadline: left out of this round
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(collection(feature(2, "IKEA", "shop", "furniture"))), 5_000),
          ),
      ];
      for (const [i, answer] of answers.entries()) {
        stub(answer);
        // A different spot each time so the cached 404 cannot answer the later cases.
        const found = search("ikea", { near: [9.18 + i / 1000, 48.78], brands: true });
        await vi.advanceTimersByTimeAsync(1_500);
        const { places, brand } = await found;
        expect(places.map((p) => p.id)).toEqual(["N1"]);
        expect(brand).toBeUndefined();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("no chain when the city of that name is what was found", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      const u = new URL(url, "http://x");
      if (u.pathname === "/api/search/brand")
        return collection({
          ...feature(2, "Essen", "shop", "supermarket", { brand: "Essen" }),
          geometry: { type: "Point", coordinates: [9.2, 48.8] },
        });
      return collection({
        ...feature(3, "Essen", "place", "city"),
        properties: { ...feature(3, "Essen", "place", "city").properties, type: "city" },
      });
    });
    const { places, brand, stores } = await search("Essen", { near: [9.18, 48.78], brands: true });
    expect(brand).toBeUndefined();
    expect(stores).toBeUndefined();
    expect(places.map((p) => p.id)).toEqual(["N3"]);
  });
});

describe("chains near the user", () => {
  const at = (
    id: string,
    name: string,
    lngLat: LngLat,
    category: string,
    brand?: string,
  ): Place => ({
    id,
    name,
    lngLat,
    category,
    ...(brand ? { tags: { brand } } : {}),
  });
  const cologne: LngLat = [6.96, 50.94];
  const view = { center: cologne, radiusKm: 10 };
  // the Dutch DIY chain's nearest stores, 70–90 km away
  const praxis = [
    at("P1", "Praxis", [5.98, 51.0], "shop=doityourself", "Praxis"),
    at("P2", "Praxis", [5.8, 51.2], "shop=doityourself", "Praxis"),
  ];

  it("leads only when its nearest store is within 15 km, or nothing in view carries the word", () => {
    const doctor = at("D1", "Praxis Dr. Weber", [6.95, 50.94], "amenity=doctors");
    expect(chainLeads(praxis, [doctor], "praxis", view)).toBe(false);
    // the whole city on the map (z9: 78 km around): the stores are in it, the doctors still lead
    expect(chainLeads(praxis, [doctor], "praxis", { center: cologne, radiusKm: 78 })).toBe(false);
    // at 15 km the line: a store 12 km away leads, one 20 km away doesn't against the doctor
    const z9 = { center: cologne, radiusKm: 78 };
    const at12 = at("P3", "Praxis", [7.13, 50.94], "shop=doityourself", "Praxis");
    const at20 = at("P4", "Praxis", [7.244, 50.94], "shop=doityourself", "Praxis");
    expect(chainLeads([at12], [doctor], "praxis", z9)).toBe(true);
    expect(chainLeads([at20], [doctor], "praxis", z9)).toBe(false);
    // nothing called "Praxis" here but a car park: the stores
    const parking = at("C1", "Praxis", [6.95, 50.94], "amenity=parking");
    expect(chainLeads(praxis, [parking], "praxis", view)).toBe(true);
    // "ikea" in Riedlingen: the chain's own restaurant in view doesn't count against it
    const ulm = at("W1", "IKEA", [10.02, 48.39], "shop=furniture", "IKEA");
    const restaurant = at("N8", "IKEA Restaurant", [9.48, 48.16], "amenity=fast_food", "IKEA");
    const riedlingen = { center: [9.475, 48.155] as LngLat, radiusKm: 10 };
    expect(chainLeads([ulm], [restaurant], "ikea", riedlingen)).toBe(true);
    // a store in view leads whatever else is called so ("müller" in Munich: its drugstores)
    const store = at("M1", "Müller", [6.96, 50.95], "shop=chemist", "Müller");
    const bakery = at("M2", "Bäckerei Müller", [6.95, 50.94], "shop=bakery");
    expect(chainLeads([store], [bakery], "müller", view)).toBe(true);
    expect(chainLeads([], [], "praxis", view)).toBe(false);
  });

  it("suggests only the stores near the nearest one", () => {
    const hamburg: LngLat = [9.99, 53.55];
    // "quick": 9 km, then 114 and 419 km
    const quick = [
      at("Q1", "Quick", [10.1, 53.5], "amenity=fast_food", "Quick"),
      at("Q2", "Quick", [8.3, 53.5], "amenity=fast_food", "Quick"),
      at("Q3", "Quick", [4.4, 51.2], "amenity=fast_food", "Quick"),
    ];
    expect(nearStores(quick, hamburg).map((p) => p.id)).toEqual(["Q1"]);
    // IKEA near Riedlingen: 46, 70, 88 and 107 km, all of them
    const riedlingen: LngLat = [9.475, 48.155];
    const ikea = [
      at("I1", "IKEA", [10.02, 48.39], "shop=furniture", "IKEA"),
      at("I2", "IKEA", [9.0, 48.69], "shop=furniture", "IKEA"),
      at("I3", "IKEA", [9.17, 48.92], "shop=furniture", "IKEA"),
      at("I4", "IKEA", [10.83, 48.43], "shop=furniture", "IKEA"),
    ];
    expect(nearStores(ikea, riedlingen)).toHaveLength(4);
    // ING from Munich: its office in Nürnberg (150 km), not Frankfurt (300 km) or Luxembourg
    const ing = [
      at("O1", "ING", [11.08, 49.45], "office=company", "ING"),
      at("O2", "ING", [8.65, 50.1], "office=company", "ING"),
      at("O3", "ING", [6.13, 49.6], "office=company", "ING"),
    ];
    expect(nearStores(ing, [11.575, 48.137]).map((p) => p.id)).toEqual(["O1"]);
  });

  it("keeps the chain's other places and its buildings with names of their own", () => {
    const munich = { center: [11.575, 48.137] as LngLat, radiusKm: 10 };
    // ING: its stores are offices, its cash machines near by stay
    const office = {
      ...at("O1", "ING", [11.08, 49.45], "office=company", "ING"),
      address: "Nürnberg",
    };
    const atm = { ...at("A1", "ING", [11.57, 48.14], "amenity=atm", "ING"), address: "München" };
    expect(mergeResults([atm], [], "ing", 8, munich, [], [], [office]).map((p) => p.id)).toEqual([
      "O1",
      "A1",
    ]);
    // BMW: the headquarters is a building to go to, not one beside a dealer; a building named
    // just "BMW" is the dealer's
    const dealer = at("B1", "BMW", [11.6, 48.15], "shop=car", "BMW");
    const textSearch = [
      at("H1", "BMW Headquarters", [11.556, 48.177], "building=office"),
      { ...at("H2", "BMW", [11.601, 48.151], "building=retail"), address: "Frankfurter Ring" },
    ];
    expect(
      mergeResults(textSearch, [], "bmw", 8, munich, [], [], [dealer]).map((p) => p.id),
    ).toEqual(["B1", "H1"]);
  });
});

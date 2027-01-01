import { describe, expect, it } from "vitest";
import type { PhotonFeature, PhotonProperties, Query } from "./common.ts";
import { normalizeName } from "./common.ts";
import type { DumpPlace } from "./dump.ts";
import { nameHash, prefixOf, streetVariant, tagName, typeableName, typo } from "./gen.ts";
import {
  isExpectedPlace,
  normalizeHousenumber,
  sameStreet,
  score,
  scoreNearby,
  scoreNearestNamed,
  scorePostcode,
  scoreReverse,
} from "./rules.ts";

const feature = (lon: number, lat: number, p: PhotonProperties): PhotonFeature => ({
  properties: p,
  geometry: { coordinates: [lon, lat] },
});

describe("normalization", () => {
  it("lower-cases, drops diacritics and spells ß as ss", () => {
    expect(normalizeName("Straße")).toBe("strasse");
    expect(normalizeName("  Rue  de l'Église ")).toBe("rue de l'eglise");
    expect(normalizeName("Köln")).toBe(normalizeName("Koln"));
  });
  it("house numbers ignore case and spaces", () => {
    expect(normalizeHousenumber("12 A")).toBe("12a");
  });
  it("bilingual Brussels streets match either side", () => {
    expect(sameStreet("Rue Neuve - Nieuwstraat", "Nieuwstraat")).toBe(true);
    expect(sameStreet("Rue Neuve", "rue neuve")).toBe(true);
    expect(sameStreet("Rue Neuve", "Rue Haute")).toBe(false);
  });
});

describe("known place", () => {
  const place = {
    osm_type: "W" as const,
    osm_id: 42,
    osm_key: "highway",
    osm_value: "residential",
    name: "Hauptstraße",
    lon: 13.4,
    lat: 52.5,
  };
  it("matches an object listed as also right", () => {
    const q: Query = {
      id: "landmark-1",
      category: "landmark",
      country: "nl",
      path: "/api",
      params: { q: "Amsterdam Centraal" },
      expect: { kind: "item", place, also: [{ osm_type: "N", osm_id: 7 }] },
    };
    expect(score(q, [feature(4.9, 52.38, { osm_type: "N", osm_id: 7 })]).at1).toBe(1);
    expect(score(q, [feature(4.9, 52.38, { osm_type: "N", osm_id: 8 })]).rank).toBe(-1);
  });
  it("matches only the place itself or what is listed as also right when exact", () => {
    const q: Query = {
      id: "landmark-2",
      category: "landmark",
      country: "be",
      path: "/api",
      params: { q: "Gravensteen" },
      expect: { kind: "item", place, exact: true },
    };
    const namesake = feature(13.4005, 52.5, {
      osm_type: "N",
      osm_id: 9,
      osm_key: "highway",
      name: "Hauptstraße",
    });
    expect(isExpectedPlace(namesake, place)).toBe(true);
    expect(score(q, [namesake]).rank).toBe(-1);
    expect(score(q, [namesake, feature(13.4, 52.5, { osm_type: "W", osm_id: 42 })]).rank).toBe(1);
  });
  it("matches the same OSM object anywhere", () => {
    expect(isExpectedPlace(feature(10, 50, { osm_type: "W", osm_id: 42 }), place)).toBe(true);
    expect(isExpectedPlace(feature(13.4, 52.5, { osm_type: "N", osm_id: 42 }), place)).toBe(false);
  });
  it("matches another way of the same street within 1 km", () => {
    const near = feature(13.405, 52.5, {
      osm_type: "W",
      osm_id: 7,
      osm_key: "highway",
      name: "Hauptstrasse",
    });
    const far = feature(13.5, 52.5, {
      osm_type: "W",
      osm_id: 7,
      osm_key: "highway",
      name: "Hauptstraße",
    });
    const other = feature(13.4, 52.5, {
      osm_type: "N",
      osm_id: 8,
      osm_key: "amenity",
      name: "Hauptstraße",
    });
    expect(isExpectedPlace(near, place)).toBe(true);
    expect(isExpectedPlace(far, place)).toBe(false);
    expect(isExpectedPlace(other, { ...place, lon: 13.42 })).toBe(false);
    // another kind of object of that name on the same spot
    expect(isExpectedPlace(other, place)).toBe(true);
  });
  it("matches a merged street whose extent covers the expected way", () => {
    // [minLon, maxLat, maxLon, minLat]
    const merged = feature(13.45, 52.5, {
      osm_type: "W",
      osm_id: 7,
      osm_key: "highway",
      name: "Hauptstraße",
      extent: [13.39, 52.51, 13.46, 52.49],
    });
    const elsewhere = feature(13.45, 52.5, {
      osm_type: "W",
      osm_id: 7,
      osm_key: "highway",
      name: "Hauptstraße",
      extent: [13.42, 52.51, 13.46, 52.49],
    });
    expect(isExpectedPlace(merged, place)).toBe(true);
    expect(isExpectedPlace(elsewhere, place)).toBe(false);
  });
  it("a town's place node and boundary are the same place", () => {
    const town = {
      osm_type: "N" as const,
      osm_id: 1,
      osm_key: "place",
      name: "Kortrijk",
      names: ["Courtrai"],
      lon: 3.26,
      lat: 50.83,
    };
    const boundary = feature(3.28, 50.82, {
      osm_type: "R",
      osm_id: 2,
      osm_key: "boundary",
      name: "Courtrai",
    });
    expect(isExpectedPlace(boundary, town)).toBe(true);
  });
  it("matches addresses by street and house number within 300 m", () => {
    const addr = {
      ...place,
      osm_type: "N" as const,
      osm_id: 1,
      name: undefined,
      street: "Damrak",
      housenumber: "1a",
    };
    const q: Query = {
      id: "a",
      category: "address",
      country: "nl",
      path: "/api",
      params: { q: "Damrak 1a" },
      expect: { kind: "item", place: addr, address: true },
    };
    const hit = feature(13.401, 52.5, {
      osm_type: "W",
      osm_id: 9,
      street: "Damrak",
      housenumber: "1 A",
    });
    const wrongNumber = feature(13.4, 52.5, {
      osm_type: "W",
      osm_id: 9,
      street: "Damrak",
      housenumber: "1",
    });
    const tooFar = feature(13.41, 52.5, {
      osm_type: "W",
      osm_id: 9,
      street: "Damrak",
      housenumber: "1a",
    });
    expect(score(q, [wrongNumber, hit])).toMatchObject({ at1: 0, at5: 1, rank: 1 });
    expect(score(q, [tooFar])).toMatchObject({ at1: 0, at5: 0, rank: -1 });
    expect(score(q, [])).toMatchObject({ at5: 0, empty: true });
  });
});

describe("postcode", () => {
  const e = { kind: "postcode" as const, postcode: "1012 AB", lon: 4.9, lat: 52.37 };
  it("needs a postcode result of that postcode within 5 km", () => {
    const pc = feature(4.91, 52.37, { osm_key: "place", osm_value: "postcode", name: "1012AB" });
    const street = feature(4.9, 52.37, { osm_key: "highway", name: "1012 AB" });
    const far = feature(5.1, 52.37, { osm_key: "place", osm_value: "postcode", name: "1012 AB" });
    expect(scorePostcode([street, pc], e)).toMatchObject({ rank: 1, at1: 0, at5: 1 });
    expect(scorePostcode([far], e).rank).toBe(-1);
  });

  it("takes the village typed with its postcode, and nothing else there", () => {
    const e = { kind: "postcode" as const, postcode: "35750", lon: -2.06, lat: 48.11 };
    const place = (name: string, postcode?: string, key = "place") =>
      feature(-2.06, 48.12, { osm_key: key, osm_value: "village", name, postcode });
    const at1 = (f: PhotonFeature, typed: string) => scorePostcode([f], e, typed).at1;
    expect(at1(place("Saint-Gonlay", "35750"), "35750 Saint-Gonlay")).toBe(1);
    expect(at1(place("Saint-Gonlay", "35750", "boundary"), "35750 Saint-Gonlay")).toBe(1);
    // another postcode or none, a village near it, something else of that name, the postcode alone
    expect(at1(place("Saint-Gonlay", "35360"), "35750 Saint-Gonlay")).toBe(0);
    const farm = { ...place("Saint-Gonlay", "35750") };
    farm.properties = { ...farm.properties, osm_value: "farm" };
    expect(at1(farm, "35750 Saint-Gonlay")).toBe(0);
    expect(at1(place("Saint-Gonlay"), "35750 Saint-Gonlay")).toBe(0);
    expect(at1(place("Iffendic", "35750"), "35750 Saint-Gonlay")).toBe(0);
    expect(at1(place("Saint-Gonlay", "35750", "amenity"), "35750 Saint-Gonlay")).toBe(0);
    expect(at1(place("Saint-Gonlay", "35750"), "35750")).toBe(0);
  });
});

describe("category_near", () => {
  const nearest = [
    { osm_type: "N" as const, osm_id: 1, lon: 6.0, lat: 50.0, dist: 10 },
    { osm_type: "N" as const, osm_id: 2, lon: 6.001, lat: 50.0, dist: 60 },
    { osm_type: "N" as const, osm_id: 3, lon: 6.002, lat: 50.0, dist: 130 },
  ];
  const e = { kind: "nearby" as const, nearest, count: 3 };
  const point = { lon: 6.0, lat: 50.0001 };
  it("@1 is the true nearest, @5 the share of the true nearest found", () => {
    const r = scoreNearby(
      [
        feature(6.0, 50.0, { osm_type: "N", osm_id: 1 }),
        feature(6.002, 50.0, { osm_type: "N", osm_id: 3 }),
        feature(7, 50, { osm_type: "N", osm_id: 99 }),
      ],
      e,
      point,
    );
    expect(r.at1).toBe(1);
    expect(r.at5).toBeCloseTo(2 / 3);
  });
  it("a result within 15 m of the nearest counts as it", () => {
    const r = scoreNearby([feature(6.0001, 50.0, { osm_type: "W", osm_id: 5 })], e, point);
    expect(r.at1).toBe(1);
  });
  it("the second nearest first is a miss", () => {
    const r = scoreNearby([feature(6.001, 50.0, { osm_type: "N", osm_id: 2 })], e, point);
    expect(r.at1).toBe(0);
  });
});

describe("reverse", () => {
  const want = {
    osm_type: "N" as const,
    osm_id: 1,
    street: "Hauptstraße",
    housenumber: "5",
    lon: 6.0,
    lat: 50.0,
    dist: 8,
  };
  const point = { lon: 6.0, lat: 50.00007 };
  it("is right for the nearest, its address or a tie", () => {
    const e = { kind: "reverse" as const, nearest: want, second_dist: 9 };
    expect(scoreReverse([feature(6, 50, { osm_type: "N", osm_id: 1 })], e, point).at1).toBe(1);
    const sameAddr = feature(6.0002, 50, {
      osm_type: "W",
      osm_id: 3,
      street: "Hauptstrasse",
      housenumber: "5",
    });
    expect(scoreReverse([sameAddr], e, point).at1).toBe(1);
    const tie = feature(6.0, 50.00014, { osm_type: "W", osm_id: 4 });
    expect(scoreReverse([tie], e, point).at1).toBe(1);
    const farther = feature(6.001, 50.0, { osm_type: "W", osm_id: 4 });
    expect(scoreReverse([farther], e, point).at1).toBe(0);
    expect(scoreReverse([], e, point)).toMatchObject({ at1: 0, empty: true });
  });
  it("an expected empty answer is right when empty", () => {
    expect(scoreReverse([], { kind: "reverse" }, point).at1).toBe(1);
  });
});

describe("common_near", () => {
  // the nearest Bahnhofstraße is ~1.1 km from the map point
  const point = { lon: 6.0, lat: 50.0 };
  const near = { osm_type: "W" as const, osm_id: 1, osm_key: "highway", name: "Bahnhofstraße" };
  const e = {
    kind: "nearest_named" as const,
    name: "Bahnhofstraße",
    nearest: [
      { ...near, lon: 6.0, lat: 50.01, dist: 1112 },
      { ...near, osm_id: 2, lon: 6.0, lat: 50.05, dist: 5560 },
    ],
  };
  const street = (lon: number, lat: number, id: number, name = "Bahnhofstrasse") =>
    feature(lon, lat, { osm_type: "W", osm_id: id, osm_key: "highway", name });
  it("is right for the nearest instances, within the tolerance", () => {
    expect(scoreNearestNamed([street(6.0, 50.01, 1)], e, point).at1).toBe(1);
    // another way of it, or an instance about as near
    expect(scoreNearestNamed([street(6.0, 49.986, 9)], e, point).at1).toBe(1);
    expect(scoreNearestNamed([street(6.0, 50.0105, 1)], e, point).at1).toBe(1);
  });
  it("is wrong for far instances and other names", () => {
    expect(scoreNearestNamed([street(6.0, 50.05, 2)], e, point).at1).toBe(0);
    const s = scoreNearestNamed(
      [street(6.0, 50.01, 7, "Bahnhofsplatz"), street(6, 50.01, 1)],
      e,
      point,
    );
    expect(s).toMatchObject({ at1: 0, at5: 1, rank: 1 });
  });
});

describe("generator helpers", () => {
  it("hashes names to safe integers", () => {
    const h = nameHash("bahnhofstrasse");
    expect(Number.isSafeInteger(h)).toBe(true);
    expect(h).toBe(nameHash("bahnhofstrasse"));
    expect(h).not.toBe(nameHash("bahnhofstrasze"));
  });
  it("prefixes only names longer than the prefix", () => {
    expect(prefixOf("Köln", 3)).toBe("Köl");
    expect(prefixOf("Köln", 5)).toBeUndefined();
    expect(prefixOf("Am Ring", 3)).toBe("Am");
  });
  it("abbreviates German street names", () => {
    expect(streetVariant("Hauptstraße", "dot")).toBe("Hauptstr.");
    expect(streetVariant("Lange Straße", "nodot")).toBe("Lange Str");
    expect(streetVariant("Hauptstraße", "ss")).toBe("Hauptstrasse");
  });
  it("makes one edit after the second character", () => {
    let seed = 1;
    const rng = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 50; i++) {
      const t = typo("Amsterdam", rng);
      expect(t).toBeDefined();
      expect(t?.slice(0, 2)).toBe("Am");
      expect(t).not.toBe("Amsterdam");
      expect(Math.abs((t?.length ?? 0) - 9)).toBeLessThanOrEqual(1);
    }
  });
  it("takes a short name only where the names don't have it", () => {
    const place = (name: string, short_name: string): DumpPlace => ({
      osm_key: "shop",
      osm_value: "yes",
      centroid: [0, 0],
      name: { name },
      extra: { short_name },
    });
    expect(tagName(place("Kaufhaus des Westens", "KaDeWe"), "short_name")).toBe("KaDeWe");
    expect(tagName(place("Takko Fashion", "Takko"), "short_name")).toBeUndefined();
    expect(tagName(place("A.T.U", "ATU"), "short_name")).toBe("ATU");
    expect(tagName(place("Kaufhaus des Westens", "KaDeWe"), "official_name")).toBeUndefined();
  });
  it("skips untypeable names", () => {
    expect(typeableName("A;B")).toBe(false);
    expect(typeableName("12")).toBe(false);
    expect(typeableName("Dom")).toBe(true);
  });
});

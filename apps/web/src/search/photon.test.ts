import { describe, expect, it } from "vitest";
import { mergeResults, type Place } from "./photon.ts";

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
    };
    const merged = mergeResults([street, restaurant], [famous], "Brandenburger Tor", 8);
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
});

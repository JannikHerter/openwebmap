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
    expect(merged.filter((p) => p.name === "Amsterdamer Straße")).toHaveLength(3);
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
});

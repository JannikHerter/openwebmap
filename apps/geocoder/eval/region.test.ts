import { describe, expect, it } from "vitest";
import { distanceM } from "./common.ts";
import { DumpLine, type DumpPlace } from "./dump.ts";
import { regionSampler } from "./region.ts";

function row(i: number, country: string, lon: number, tags: Partial<DumpPlace> = {}) {
  const d = {
    object_type: "N",
    object_id: i,
    osm_key: "amenity",
    osm_value: "cafe",
    name: { name: `Пекара ${i}` },
    ...tags,
    ...(tags.housenumber ? { country_code: country } : {}),
    address: { street: "Rue du Lac", city: "Genève" },
    ...(!tags.housenumber ? { country_code: country } : {}),
    centroid: [lon, 47],
    geometry: {},
  };
  const line = new DumpLine();
  line.set(Buffer.from(JSON.stringify({ type: "Place", content: [d] })), i);
  return line;
}

describe("regional search samples", () => {
  it("keeps a small country in a shared dump and filters by country and box", () => {
    const sampler = regionSampler(["ch", "li", "nl"], "-1,45,11,54", 2, 42);
    for (let i = 1; i < 80; i++) sampler.add(row(i, "ch", 7, { housenumber: String(i) }), 1);
    sampler.add(row(81, "li", 9.5, { housenumber: "81" }), 1);
    sampler.add(row(82, "li", 12), 1);
    sampler.add(row(1, "de", 10), 2);
    const postcode = { osm_key: "place", osm_value: "postcode", name: { name: "1012 AB" } };
    sampler.add(row(1, "nl", 5, postcode), 3);
    sampler.add(row(2, "nl", 5, { name: { name: "Utrecht" } }), 3);
    const cases = sampler.queries();
    expect(new Set(cases.map((q) => q.id)).size).toBe(11);
    const nl = cases.filter((q) => q.country === "nl");
    expect(nl.map((q) => q.params.q)).toEqual(["Utrecht", "Utrec"]);
    const li = cases.filter((q) => q.country === "li");
    expect(li.map((q) => q.params.q)).toEqual(["Пекара 81", "Пекар", "Rue du Lac 81 Genève"]);
    expect(li[2]?.expect).toMatchObject({ kind: "item", address: true, place: { osm_id: 81 } });
    const biased = cases.find((q) => q.id === "ch-full_name-1");
    expect(distanceM(7, 47, Number(biased?.params.lon), Number(biased?.params.lat))).toBeCloseTo(
      2000,
      -1,
    );
  });

  it("produces repeatable queries regardless of dump order, including zero longitude", () => {
    const sample = (files: number[]) => {
      const sampler = regionSampler(["fr"], "-1,45,11,48", 4, 123);
      for (const file of files)
        for (let i = 1; i < 20; i++) sampler.add(row(i, "fr", file - 1), file);
      return sampler.queries();
    };
    const cases = sample([1, 2]);
    expect(cases).toEqual(sample([2, 1]));
    expect(cases).toHaveLength(8);
    const longitudes = cases.map((q) => q.expect.kind === "item" && q.expect.place.lon);
    expect(new Set(longitudes)).toEqual(new Set([0, 1]));
    expect(() => sample([])).toThrow(/No usable places for fr/);
  });
});

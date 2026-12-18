import { describe, expect, it } from "vitest";
import { distanceM } from "./common.ts";
import { DumpLine } from "./dump.ts";
import { regionSampler } from "./region.ts";

function row(i: number, country: string, lon: number, house = false) {
  const d = {
    object_type: "N",
    object_id: i,
    osm_key: "amenity",
    osm_value: "cafe",
    name: { name: `Пекара ${i}` },
    housenumber: house ? String(i) : undefined,
    ...(house ? { country_code: country } : {}),
    address: { street: "Rue du Lac", city: "Genève" },
    ...(!house ? { country_code: country } : {}),
    centroid: [lon, 47],
    geometry: {},
  };
  const line = new DumpLine();
  line.set(Buffer.from(JSON.stringify({ type: "Place", content: [d] })), i);
  return line;
}

describe("regional search samples", () => {
  it("keeps a small country in a shared dump and filters by country and box", () => {
    const sampler = regionSampler(["ch", "li"], "-1,45,11,48", 2, 42);
    for (let i = 1; i < 80; i++) sampler.add(row(i, "ch", 7, i % 2 === 0), 1);
    sampler.add(row(80, "li", 9.5), 1);
    sampler.add(row(81, "li", 9.5, true), 1);
    sampler.add(row(82, "li", 12), 1);
    sampler.add(row(1, "de", 10), 2);
    const cases = sampler.queries();
    expect(new Set(cases.map((q) => q.id)).size).toBe(9);
    const li = cases.filter((q) => q.country === "li");
    expect(li.map((q) => q.params.q)).toEqual(["Пекара 80", "Пекар", "Rue du Lac 81 Genève"]);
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
      for (const file of files) for (let i = 1; i < 20; i++) sampler.add(row(i, "fr", 0), file);
      return sampler.queries();
    };
    expect(sample([1, 2])).toEqual(sample([2, 1]));
    expect(sample([1, 2])).toHaveLength(8);
    expect(() => sample([])).toThrow(/No usable places for fr/);
  });
});

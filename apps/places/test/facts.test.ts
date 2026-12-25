import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type FactsItem,
  factKind,
  itemsToName,
  named,
  needsNearItem,
  parseFacts,
} from "../src/facts.ts";

type Items = Record<string, { label: string; claims: Record<string, unknown> }>;
// real items of December 2026, trimmed to the statements the facts read
const items = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures/wikidata-facts.json"), "utf8"),
) as Items;
const item = (claims: Record<string, unknown>): FactsItem => ({ entities: { Q1: { claims } } });
const facts = (label: string, category: string) => {
  const found = Object.values(items).find((i) => i.label === label);
  return parseFacts(item(found?.claims ?? {}), factKind(category) ?? "", 2026);
};

const quantity = (amount: string, unit: string, more: object = {}) => ({
  rank: "normal",
  mainsnak: { datavalue: { value: { amount, unit } } },
  ...more,
});
const METRE = "http://www.wikidata.org/entity/Q11573";
const time = (year: string, precision = 9, more: object = {}) => ({
  rank: "normal",
  mainsnak: { datavalue: { value: { time: `${year}-00-00T00:00:00Z`, precision } } },
  ...more,
});
const is = (id: string) => [{ datavalue: { value: { id } } }];
const at = (year: string) => [{ datavalue: { value: { time: `${year}-00-00T00:00:00Z` } } }];

describe("facts of a place's Wikidata item", () => {
  it("answers how high, how old and by whom for a sight", () => {
    // the height with today's antenna; begun and opened within ten years: one date
    expect(facts("Eiffel Tower", "man_made=tower")).toEqual([
      { id: "height", value: 330 },
      { id: "opened", value: 1889 },
      { id: "architect", items: ["Q778243"] },
    ]);
    // begun 632 years before it was opened: both. A list of architects is no answer
    expect(facts("Cologne Cathedral", "amenity=place_of_worship")).toEqual([
      { id: "height", value: 157 },
      { id: "began", value: 1248 },
      { id: "opened", value: 1880 },
      { id: "style", items: ["Q176483"] },
    ]);
    expect(facts("Allianz Arena", "leisure=stadium").slice(0, 2)).toEqual([
      { id: "capacity", value: 75024 },
      { id: "opened", value: 2005 },
    ]);
  });

  it("answers how many people and how high for towns, peaks and lakes", () => {
    const [population, ...rest] = facts("Cologne", "boundary=administrative");
    expect(population?.id).toBe("population");
    expect(population?.year).toBeGreaterThan(2015);
    expect(rest).toEqual([
      { id: "area", value: 405.01e6 },
      { id: "elevation", value: 59 },
    ]);
    expect(facts("Zugspitze", "natural=peak")).toEqual([
      { id: "elevation", value: 2962.06 },
      { id: "prominence", value: 1746 },
    ]);
    // the greatest depth, not the mean one; the preferred elevation
    expect(facts("Lake Constance", "natural=water")).toEqual([
      { id: "area", value: 536e6 },
      { id: "depth", value: 251.14 },
      { id: "elevation", value: 395.23 },
      { id: "length", value: 63_000 },
    ]);
  });

  it("says how high a very large lake is, not a very large area", () => {
    const large = item({
      P2044: [quantity("+44", METRE)],
      P2046: [quantity("+5650", "http://www.wikidata.org/entity/Q712226")],
    });
    const ids = (kind: string) => parseFacts(large, kind, 2026).map((f) => f.id);
    expect(ids(factKind("natural=water") ?? "")).toEqual(["area", "elevation"]);
    expect(ids(factKind("boundary=administrative") ?? "")).toEqual(["area"]);
  });

  it("leaves out what Wikidata isn't sure about", () => {
    const of = (kind: string, claims: Record<string, unknown>) =>
      parseFacts(item(claims), kind, 2026);
    // four elevations of one town, 600 m and 6 m of one bridge
    expect(
      of("town", { P2044: ["316", "321", "228", "820"].map((m) => quantity(`+${m}`, METRE)) }),
    ).toEqual([]);
    // no unit, an unknown one, a slip of the unit
    for (const [amount, unit] of [
      ["+30", "1"],
      ["+30", "http://www.wikidata.org/entity/Q1"],
      ["+3000", METRE],
    ] as const)
      expect(of("building", { P2048: [quantity(amount, unit)] })).toEqual([]);
    // residents without a year, or of 1987
    const people = (qualifiers: object) => ({ P1082: [quantity("+412", "1", { qualifiers })] });
    expect(of("town", people({}))).toEqual([]);
    expect(of("town", people({ P585: at("+1987") }))).toEqual([]);
    expect(of("town", people({ P585: at("+2022") }))).toEqual([
      { id: "population", value: 412, year: 2022 },
    ]);
    // "about 1200", two different years, a year to come, the start of the works on a part
    for (const P571 of [
      [time("+1200", 9, { qualifiers: { P1480: is("Q5727902") } })],
      [time("+1200"), time("+1350")],
      [time("+1200", 9, { rank: "preferred", qualifiers: { P1480: is("Q1") } }), time("+1350")],
      [time("+2031")],
      [time("+1200", 9, { qualifiers: { P518: is("Q27136782") } })],
    ])
      expect(of("building", { P571 })).toEqual([]);
  });

  it("knows a decade and a century from a year", () => {
    const began = (year: string, precision: number) =>
      parseFacts(item({ P571: [time(year, precision)] }), "building", 2026);
    expect(began("+1870", 8)).toEqual([{ id: "began", value: 1870, precision: "decade" }]);
    // Wikidata writes the 13th century as 1201 or as 1300
    expect(began("+1201", 7)).toEqual([{ id: "began", value: 13, precision: "century" }]);
    expect(began("+1300", 7)).toEqual([{ id: "began", value: 13, precision: "century" }]);
    expect(began("+1500", 6)).toEqual([]);
  });

  it("doesn't take the facts of another thing for the place's", () => {
    const old = { P571: [time("+1975")] };
    // a town hall tagged with its municipality, a memorial with the person it is for
    expect(parseFacts(item({ ...old, P1082: [{}] }), "building", 2026)).toEqual([]);
    expect(
      parseFacts(item({ P569: [{}], P2048: [quantity("+1.75", METRE)] }), "art", 2026),
    ).toEqual([]);
    // a memorial's museum with the item of the camp, or of an institution that ended
    const camp = { P1619: [time("+1943")], P31: [{ mainsnak: is("Q328468")[0] }] };
    for (const kind of ["museum", "art", "building"])
      expect(parseFacts(item(camp), kind, 2026)).toEqual([]);
    expect(parseFacts(item({ ...old, P576: [time("+1990")] }), "museum", 2026)).toEqual([]);
    expect(parseFacts(item(old), "museum", 2026)).toEqual([{ id: "founded", value: 1975 }]);
    // a hamlet with the item of the town 12 km away; a district's middle may be far from ours
    expect(needsNearItem(factKind("place=hamlet") ?? "")).toBe(true);
    expect(needsNearItem(factKind("boundary=administrative") ?? "")).toBe(false);
    expect(factKind("amenity=restaurant")).toBeUndefined();
    expect(factKind("man_made=bridge")).toBe("bridge");
    expect(factKind("building=yes")).toBe("building");
  });

  it("names people in any language, a style only in the user's, four facts at most", () => {
    const raw = facts("Eiffel Tower", "man_made=tower").concat({ id: "style", items: ["Q2"] });
    expect(itemsToName(raw)).toEqual(["Q778243", "Q2"]);
    const labels = {
      entities: {
        Q778243: { labels: { mul: { value: "Stephen Sauvestre" } } },
        Q2: { labels: { en: { value: "lattice tower" } } },
      },
    };
    expect(named(raw, labels, "de").map((f) => f.text ?? f.value)).toEqual([
      330,
      1889,
      "Stephen Sauvestre",
    ]);
    expect(named(raw, labels, "en").at(-1)?.text).toBe("lattice tower");
    // the names didn't come: the rest
    expect(named(raw, undefined, "en").map((f) => f.id)).toEqual(["height", "opened"]);
  });
});

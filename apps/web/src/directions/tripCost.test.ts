import type { FuelResponse, FuelStation } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import {
  boxAtStart,
  costOf,
  currencyFor,
  formatCost,
  formatUnitPrice,
  isOld,
  openPrice,
  ownPrice,
  peopleOf,
  type TripPrices,
} from "./tripCost.ts";

/** The same cases as Android's TripCostTest. The prices are made up. */
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
const cost = (span: [number, number], price: number, currency: string, lang: string, people = 1) =>
  plain(formatCost(costOf(span, price, people), currency, lang));

describe("costOf and formatCost", () => {
  it("keeps two digits that count, and a range stays one", () => {
    expect(costOf([6.1, 6.1], 1.789)).toEqual([11, 11]);
    expect(costOf([17, 23], 0.4)).toEqual([6.8, 9.2]);
    expect(costOf([54, 61], 1.96)).toEqual([110, 120]);
    // both as exact as the higher one: not €9.60–12
    expect(costOf([24, 30], 0.4)).toEqual([10, 12]);
    expect(costOf([5.55, 5.55], 1.789)).toEqual([9.9, 9.9]);
    expect(costOf([5.57, 5.57], 1.789)).toEqual([10, 10]);
    expect(costOf([0.02, 0.02], 1.789)).toEqual([0.04, 0.04]);
    // shared from the exact cost, not from the rounded one
    expect(costOf([6.1, 6.1], 1.789, 3)).toEqual([3.6, 3.6]);
  });

  it("writes the price's currency in the language's format", () => {
    expect(cost([6.1, 6.1], 1.789, "EUR", "en")).toBe("€11");
    expect(cost([6.1, 6.1], 1.789, "EUR", "de")).toBe("11 €");
    expect(cost([17, 23], 0.4, "EUR", "en")).toBe("€6.80–9.20");
    expect(cost([17, 23], 0.4, "EUR", "de")).toBe("6,80–9,20 €");
    expect(cost([24, 30], 0.4, "GBP", "en")).toBe("£10–12");
    expect(cost([7.6, 7.6], 598.9, "HUF", "de")).toBe("4.600 HUF");
    expect(cost([6.1, 6.1], 1.71, "CHF", "de", 2)).toBe("5,20 CHF");
    expect(plain(formatUnitPrice(1.789, "EUR", "de"))).toBe("1,789 €");
    expect(plain(formatUnitPrice(0.35, "EUR", "en"))).toBe("€0.35");
  });
});

describe("saved prices", () => {
  const saved = { price: 1.7, currency: "CHF", at: Date.parse("2026-03-01") };
  it("ignores what can't be a price", () => {
    expect(ownPrice({ petrol: saved }, "petrol")).toEqual(saved);
    expect(ownPrice({ petrol: saved }, "diesel")).toBeUndefined();
    for (const wrong of [{ price: 0 }, { currency: "€" }, { at: null }, { at: -1e300 }]) {
      const prices = { petrol: { ...saved, ...wrong } } as TripPrices;
      expect(ownPrice(prices, "petrol")).toBeUndefined();
    }
    expect([undefined, 0, 2.5, 4, 10].map((people) => peopleOf({ people }))).toEqual([
      1, 1, 1, 4, 1,
    ]);
  });

  it("knows an old price", () => {
    expect(isOld(saved, Date.parse("2026-08-27"))).toBe(false);
    expect(isOld(saved, Date.parse("2026-08-29"))).toBe(true);
  });

  it("offers the currency used before, else the country's", () => {
    expect(currencyFor({ petrol: saved }, "electric", "de")).toBe("CHF");
    expect(currencyFor({}, "petrol", "gb")).toBe("GBP");
    expect(currencyFor({}, "petrol", "ge")).toBe("GEL");
    expect(currencyFor({}, "petrol", "bg")).toBe("EUR");
    expect(currencyFor({}, "petrol")).toBe("EUR");
  });
});

describe("openPrice", () => {
  const station = (id: string, prices: FuelStation["prices"], more: Partial<FuelStation> = {}) => ({
    ...{ id, name: "", lngLat: [2.3, 48.9] as [number, number], country: "fr", source: "fr" },
    ...{ prices, ...more },
  });
  const answer: FuelResponse = {
    stations: [
      station("a", { e10: 2.1, e5: 2.2, diesel: 1.9 }),
      station("b", { e10: 1.8, diesel: 1.7 }),
      station("c", { e10: 1.9 }),
      station("d", { e10: 1.2 }, { served: ["e10"] }),
      station("e", { e10: 1.1 }, { country: "it", source: "it" }),
      // MTS-K's: no publisher in the answer
      station("f", { e10: 1 }, { country: undefined, source: "mtsk" }),
    ],
    sources: { fr: { name: "A", url: "" }, it: { name: "B", url: "" } },
    max: [{ country: "be", prices: { e10: 1.8, diesel: 2 }, validFrom: "", source: "statbel" }],
  };

  it("takes the middle price of the country's stations", () => {
    expect(openPrice(answer, "petrol", "fr")).toMatchObject({ price: 1.9, station: { id: "c" } });
    // of two the lower one: a price somebody really asks
    expect(openPrice(answer, "diesel", "fr")).toMatchObject({ price: 1.7, station: { id: "b" } });
    expect(openPrice(answer, "petrol", "it")).toMatchObject({ price: 1.1 });
  });

  it("falls back to E5, then to the maximum price, and knows none elsewhere", () => {
    const e5 = { ...answer, stations: [station("a", { e5: 2.2, diesel: 1.9 })] };
    expect(openPrice(e5, "petrol", "fr")).toMatchObject({ price: 2.2, kind: "e5" });
    expect(openPrice(answer, "diesel", "be")).toMatchObject({ price: 2, max: { country: "be" } });
    expect(openPrice(answer, "petrol", "de")).toBeUndefined();
    expect(openPrice(answer, "petrol", undefined)).toBeUndefined();
    expect(openPrice(answer, "electric", "fr")).toBeUndefined();
    // an older server names no publishers
    expect(openPrice({ ...answer, sources: undefined }, "petrol", "fr")).toBeUndefined();
  });

  it("never takes pounds for euros", () => {
    const uk = station("g", { e10: 1.4 }, { country: "gb", source: "gb" });
    const pounds = { ...answer, stations: [uk], sources: { gb: { name: "C", url: "" } } };
    expect(openPrice(pounds, "petrol", "gb")).toBeUndefined();
    pounds.stations.push({ ...uk, id: "h", currency: "GBP", prices: { e10: 1.539 } });
    expect(openPrice(pounds, "petrol", "gb")).toMatchObject({ price: 1.539, currency: "GBP" });
    expect(openPrice(pounds, "petrol", "fr")).toBeUndefined();
  });

  it("asks for a rounded box around the start", () => {
    const box = boxAtStart([2.3522, 48.8566]);
    expect(box).toEqual(boxAtStart([2.4449, 48.9]));
    expect(box.map((v) => Number(v.toFixed(5)))).toEqual([2.25, 48.75, 2.55, 49.05]);
  });
});

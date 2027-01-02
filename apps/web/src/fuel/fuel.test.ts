import type { FuelMaxPrices, FuelStation } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { parsePumpPrice } from "./FuelComplaintDialog.tsx";
import {
  assignStations,
  formatFuelPrice,
  fuelLabel,
  maxPricesAt,
  placeFromStation,
  reportedAt,
  sortByPrice,
} from "./fuel.ts";

const station = (id: string, lngLat: [number, number], extra: Partial<FuelStation> = {}) =>
  ({ id, name: id, lngLat, prices: { e10: 1.7 }, source: "mtsk", ...extra }) as FuelStation;

describe("fuel", () => {
  // OSM's Esso in Gneisenaustraße and the MTS-K station ~35 m away (by its address)
  const esso = { id: "osm:1", name: "Esso", lngLat: [13.39037, 52.49275] as [number, number] };
  const jet = { id: "osm:2", name: "JET", lngLat: [13.37447, 52.48929] as [number, number] };

  it("pairs each OSM station with the feed station at it", () => {
    const a = station("mtsk:a", [13.39012, 52.49287], { brand: "ESSO" });
    const b = station("mtsk:b", [13.37462, 52.48941], { brand: "JET" });
    const pairs = assignStations([esso, jet], [b, a]);
    expect(pairs.get("osm:1")?.id).toBe("mtsk:a");
    expect(pairs.get("osm:2")?.id).toBe("mtsk:b");
  });

  it("reaches further for the same brand, not for another one", () => {
    // ~110 m away
    const far: [number, number] = [13.39037, 52.49374];
    expect(assignStations([esso], [station("mtsk:a", far, { brand: "ESSO" })]).size).toBe(1);
    expect(assignStations([esso], [station("mtsk:a", far, { brand: "Shell" })]).size).toBe(0);
  });

  it("reaches 100 m for a feed that names no stations (France)", () => {
    const at = (m: number) =>
      station("fuel:fr:1", [13.39037, 52.49275 + m / 111_200], { name: "", source: "fr" });
    expect(assignStations([esso], [at(95)]).size).toBe(1);
    expect(assignStations([esso], [at(105)]).size).toBe(0);
  });

  it("names a fuel and a price's time as at the station", () => {
    const source = { name: "MIMIT", url: "", names: { e5: "Benzina" }, served: "servito" };
    const s = station("fuel:it:1", [12.5, 41.9], {
      updated: "2026-12-22T07:51+01:00",
      times: { lpg: "2026-07-01T23:05+02:00" },
      served: ["lpg"],
    });
    expect(fuelLabel("e5", s, source)).toBe("Benzina");
    expect(fuelLabel("lpg", s, source)).toBe("LPG (servito)");
    expect(fuelLabel("e5", s)).toBe("Super E5");
    expect(reportedAt(s, "e5")).toBe("Dec 22, 7:51 AM");
    expect(reportedAt(s, "lpg")).toBe("Jul 1, 11:05 PM");
    expect(reportedAt(station("mtsk:a", [0, 0]), "e5")).toBe("");
  });

  it("gives a feed station to one OSM station only (two forecourts of one station)", () => {
    const twin = { ...esso, id: "osm:3", lngLat: [13.39047, 52.49278] as [number, number] };
    const pairs = assignStations([esso, twin], [station("mtsk:a", [13.39037, 52.49276])]);
    expect(pairs.size).toBe(1);
    expect(pairs.get("osm:1")?.id).toBe("mtsk:a");
  });

  it("sorts by the chosen fuel, stations without it last", () => {
    const list = [{ id: "x" }, { id: "y" }, { id: "z" }, { id: "w" }];
    const prices = new Map([
      ["x", station("x", [0, 0], { prices: { e10: 1.759, diesel: 1.6 } })],
      ["y", station("y", [0, 0], { prices: { diesel: 1.599 } })],
      ["z", station("z", [0, 0], { prices: { e10: 1.689 } })],
    ]);
    expect(sortByPrice(list, prices, "e10").map((p) => p.id)).toEqual(["z", "x", "y", "w"]);
    expect(sortByPrice(list, prices, "diesel").map((p) => p.id)).toEqual(["y", "x", "z", "w"]);
  });

  it("keeps distance order for unlike currencies, even when cheapest first was saved", () => {
    const prices = new Map([
      [esso.id, station("a", esso.lngLat, { currency: "RON", prices: { diesel: 10.19 } })],
      [jet.id, station("b", jet.lngLat, { currency: "GBP", prices: { diesel: 1.639 } })],
    ]);
    expect(sortByPrice([esso, jet], prices, "diesel")).toEqual([esso, jet]);
    expect(formatFuelPrice(1.639, "GBP")).toBe("163.9p");
    expect(formatFuelPrice(1.455)).toBe("1.455 €");
  });

  it("rejects a matching brand across a known border", () => {
    const uk = station("fuel:gb:a", esso.lngLat, { brand: "Esso", country: "gb" });
    expect(assignStations([{ ...esso, country: "ie" }], [uk]).size).toBe(0);
    expect(assignStations([{ ...esso, country: "gb" }], [uk]).size).toBe(1);
  });

  it("keeps conflicting forecourt brands separate even at the same point", () => {
    const pump = station("fuel:is:ob_010", esso.lngLat, { brand: "ÓB", country: "is" });
    const place = { ...esso, name: "ÓB", tags: { brand: "Olís" } };
    expect(assignStations([place], [pump]).size).toBe(0);
    expect(assignStations([{ ...place, tags: { brand: "OB" } }], [pump]).size).toBe(1);
    const italian = station("fuel:it:1", esso.lngLat, { brand: "Agip Eni", country: "it" });
    expect(assignStations([{ ...esso, name: "Eni", tags: { brand: "Eni" } }], [italian]).size).toBe(
      1,
    );
  });

  it("picks the country's caps", () => {
    const max: FuelMaxPrices[] = [
      { country: "be", prices: { e10: 1.825 }, validFrom: "2026-12-05", source: "statbel" },
      { country: "lu", prices: { e10: 1.604 }, validFrom: "2026-12-04", source: "statec" },
    ];
    expect(maxPricesAt({ country: "be" }, max)?.country).toBe("be");
    expect(maxPricesAt({ country: "lu" }, max)?.country).toBe("lu");
    expect(maxPricesAt({ country: "de" }, max)).toBeUndefined();
    expect(maxPricesAt({}, max)).toBeUndefined();
  });

  it("lists a feed station the index doesn't know", () => {
    const p = placeFromStation(
      station("mtsk:d", [13.38072, 52.49668], {
        name: "Freie Tankstelle Hornstraße",
        address: "Hornstraße 3, 10963 Berlin",
      }),
    );
    expect(p).toEqual({
      id: "mtsk:d",
      name: "Freie Tankstelle Hornstraße",
      lngLat: [13.38072, 52.49668],
      category: "amenity=fuel",
      country: "de",
      address: "Hornstraße 3, 10963 Berlin",
    });
    // France's have no name, and are in France
    expect(
      placeFromStation(station("fuel:fr:1", [7.6, 48.6], { name: "", country: "fr" })),
    ).toMatchObject({ name: "Gas station", country: "fr" });
  });

  it("reads a pump price typed with a comma or a point", () => {
    expect(parsePumpPrice("1,639")).toBe(1.639);
    expect(parsePumpPrice(" 1.7 ")).toBe(1.7);
    expect(parsePumpPrice("")).toBeUndefined();
    expect(parsePumpPrice("16,39")).toBeUndefined();
    expect(parsePumpPrice("abc")).toBeUndefined();
  });
});

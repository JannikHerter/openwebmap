import { KNOWN_COUNTRIES } from "@openwebmap/shared/countries";
import { REGION_CODES } from "@openwebmap/shared/region";
import { expect, it } from "vitest";
import { currencyAt, currencyIn, holidaysAt, moneysOn } from "../src/area.ts";
import { openThen } from "../src/time.ts";

const LEIPZIG = [12.3747, 51.3402] as const;
const LUZERN = [8.3093, 47.0502] as const;
const BRNO = [16.6068, 49.1951] as const;

it("knows a point's money and holidays", () => {
  expect(currencyAt(...LEIPZIG)).toBe("EUR");
  expect(currencyAt(...LUZERN)).toBe("CHF");
  expect(currencyAt(...BRNO)).toBe("CZK");
  const holidays = holidaysAt("de/DE-SN");
  expect(holidays(...LEIPZIG)).toEqual({ country: "de", state: "DE-SN" });
  expect(holidays(...BRNO)).toEqual({ country: "cz" });
});

it("knows what every country of the map pays with, and guesses nowhere", () => {
  expect(REGION_CODES.filter((country) => !currencyIn(country))).toEqual([]);
  // (these aren't on our map)
  const others = ["by", "ua"];
  expect([...KNOWN_COUNTRIES].filter((country) => !currencyIn(country)).sort()).toEqual(others);
  expect(currencyAt(-0.12, 51.5)).toBe("GBP");
  expect(currencyAt(21.01, 52.23)).toBe("PLN");
  expect(currencyAt(32.85, 39.93)).toBe("TRY");
  expect(currencyAt(30.52, 50.45)).toBeUndefined();
  expect(moneysOn("Pizza 12,50 €, CHF 13")).toEqual(["EUR", "CHF"]);
  expect(moneysOn("Szarlotka 14 zł")).toEqual(["PLN"]);
  expect(moneysOn("RON ZACAPA 9,50, BAM BAM BURGER 12")).toEqual([]);
  expect(moneysOn("TRY our GEL nails, pide 250 TL")).toEqual(["TRY"]);
  expect(moneysOn("ALL DAY breakfast 9.50, Euroschnitzel")).toEqual([]);
});

it("isn't sure on a day that is a holiday only in some states", () => {
  // All Saints' Day 2027 is a Monday
  const now = new Date(2027, 9, 30, 12);
  const open = (value: string, holidays: { country: string; state?: string }) =>
    openThen(value, { day: "mo", at: "11:00" }, now, { lon: 10, lat: 50 }, holidays).verdict;
  expect(open("Mo-Fr 09:00-18:00; PH off", { country: "de" })).toBe("unknown");
  expect(open("Mo-Fr 09:00-18:00", { country: "de" })).toBe("yes");
  expect(open("Mo-Fr 09:00-18:00; PH off", { country: "de", state: "DE-BY" })).toBe("no");
  expect(open("Mo-Fr 09:00-18:00; PH off", { country: "de", state: "DE-HH" })).toBe("yes");
  expect(open("Mo-Fr 09:00-18:00; PH off", { country: "fr" })).toBe("no");
});

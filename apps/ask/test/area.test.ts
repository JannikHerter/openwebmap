import { expect, it } from "vitest";
import { currencyAt, holidaysAt } from "../src/area.ts";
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

import type { ForecastHour } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { hoursAhead, isWet } from "./hours.ts";

// the same cases as Android's ForecastHoursTest

const hour = (time: string, rest: Partial<ForecastHour> = {}): ForecastHour => ({
  time: `2026-03-10T${time}:00Z`,
  tempC: 8,
  sky: "cloudy",
  ...rest,
});
const at = (time: string) => Date.parse(`2026-03-10T${time}:00Z`);

test("a shower from three to four stands at three, with the temperature and wind of three", () => {
  expect(
    hoursAhead(
      [
        hour("15:00", { tempC: 9, windKph: 10, precipMm: 0 }),
        hour("16:00", { tempC: 7, windKph: 30, precipMm: 1.4, sky: "showers" }),
      ],
      at("14:30"),
    ),
  ).toEqual([
    // the hour that has begun: its beginning is over, so what its end says
    { start: at("14:00"), tempC: 9, windKph: 10, precipMm: 0, sky: "cloudy" },
    { start: at("15:00"), tempC: 9, windKph: 10, precipMm: 1.4, sky: "showers" },
  ]);
});

test("as an hour ends the next takes its own values even from a cached answer", () => {
  const hours = [
    hour("15:00", { tempC: 9, windKph: 10 }),
    hour("16:00", { tempC: 7, windKph: 30, precipMm: 1.4, sky: "showers" }),
  ];
  expect(hoursAhead(hours, at("15:00"))).toEqual([
    { start: at("15:00"), tempC: 7, windKph: 30, precipMm: 1.4, sky: "showers" },
  ]);
  expect(hoursAhead(hours, at("16:00"))).toEqual([]);
});

test("after a missing hour the temperature isn't taken from hours before", () => {
  const [, late] = hoursAhead(
    [hour("15:00", { tempC: 9 }), hour("18:00", { tempC: 2 })],
    at("14:30"),
  );
  expect(late).toEqual({ start: at("17:00"), tempC: 2, sky: "cloudy" });
});

test("a value the publisher doesn't have stays unknown, it isn't 0", () => {
  const [now, next] = hoursAhead([hour("15:00"), hour("16:00", { windKph: 12 })], at("14:30"));
  expect(now).not.toHaveProperty("precipMm");
  expect(next).not.toHaveProperty("precipMm");
  expect(next).not.toHaveProperty("windKph");
});

test("an amount that rounds to 0 mm is a dry hour", () => {
  const hours = [{}, { precipMm: 0.04 }, { precipMm: 0.1 }].map((h) => hour("15:00", h));
  expect(hoursAhead(hours, at("14:30")).map(isWet)).toEqual([false, false, true]);
});

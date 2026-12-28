import OpeningHours from "opening_hours";
import { expect, it } from "vitest";
import { openNights, withoutNights } from "./nights.ts";

const ULM = { lat: "48.4", lon: "10", address: { country_code: "de", "ISO3166-2-lvl4": "DE-BW" } };
const read = (value: string) => new OpeningHours(value, ULM as never, { mode: 0 } as never);
/** Monday. Wednesday the 6th is a holiday in Baden-Württemberg. */
const monday = new Date(2027, 0, 4);
const nights = (value: string) => openNights(read(value), read, monday, 7);

const time = (d: Date) =>
  `${["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"][d.getDay()]} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const text = (value: string) =>
  nights(value)?.map(([a, b, unknown]) => `${time(a)}-${time(b).slice(3)}${unknown ? "?" : ""}`);

it.each([
  [
    "Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00",
    "Tu 18:00-01:00 We 18:00-01:00 Th 18:00-01:00 Fr 18:00-02:00 Sa 18:00-02:00",
  ],
  // no Tuesday night, so nobody is there on Wednesday at one; Monday's lasts until two
  [
    "Mo-Su 18:00-02:00; Tu off",
    "Mo 00:00-02:00 Mo 18:00-02:00 We 18:00-02:00 Th 18:00-02:00 Fr 18:00-02:00 Sa 18:00-02:00 Su 18:00-00:00",
  ],
  [
    "Mo-Su 18:00-02:00, Tu off",
    "Mo 00:00-02:00 Mo 18:00-02:00 We 18:00-02:00 Th 18:00-02:00 Fr 18:00-02:00 Sa 18:00-02:00 Su 18:00-00:00",
  ],
  ["Tu-Fr 18:00-02:00; PH off", "Tu 18:00-02:00 Th 18:00-02:00 Fr 18:00-02:00"],
  ["Th 18:00-26:00; Fr 18:00-24:00", "Th 18:00-02:00 Fr 18:00-00:00"],
  // nobody says when it closes: the library's guess, as on any other night
  ["Th 20:00+; Fr 21:00+", "Th 20:00-06:00? Fr 21:00-07:00?"],
  ["Th 18:00-22:00+; Fr 10:00-12:00", "Th 18:00-22:00 Th 22:00-06:00? Fr 10:00-12:00"],
  ["Th sunset-02:00; Fr 10:00-12:00", `Th ${time(sunset()).slice(3)}-02:00 Fr 10:00-12:00`],
  // the shorter night counts, not the general rule's
  ["Fr-Sa 18:00-05:00; Fr 18:00-01:00", "Fr 18:00-01:00 Sa 18:00-05:00"],
  // days round the clock
  [
    "Fr 00:00-24:00; Sa 10:00-02:00; Su 12:00-20:00",
    "Fr 00:00-00:00 Sa 10:00-02:00 Su 12:00-20:00",
  ],
  ["Th 18:00-02:00; Fr 00:00-24:00", "Th 18:00-00:00"],
  // hours of its own after midnight are the day's
  ["Th 18:00-02:00; Fr 00:00-04:00,20:00-22:00", "Th 18:00-04:00 Fr 20:00-22:00"],
  // a fallback is for the rest of the time
  [
    'Th 18:00-02:00; Fr 10:00-12:00 || "ask"',
    "Mo 00:00-18:00? Th 18:00-02:00 Fr 02:00-10:00? Fr 10:00-12:00 Fr 12:00-00:00?",
  ],
  ["Th-Fr 18:00-02:00; Fr 00:00-02:00 off", "Th 18:00-00:00 Fr 18:00-02:00"],
])("%s", (value, expected) => {
  expect(text(value)?.join(" ")).toBe(expected);
});

function sunset() {
  return read("Th sunset-24:00").getOpenIntervals(monday, new Date(2027, 0, 11))[0]?.[0] as Date;
}

it("leaves to the library what no other rule can cut off", () => {
  for (const value of [
    "Mo-Fr 09:00-18:00; Sa 09:00-14:00",
    "Mo-Fr 09:00-18:00; PH off",
    "Mo-Th 00:00-24:00; Fr 00:00-20:00",
    "24/7; Tu off",
    "sunrise-sunset; Tu off",
    "Mo-Su 18:00-02:00",
    "Tu-Th 18:00-01:00, Fr-Sa 18:00-02:00",
    'Mo-Fr 09:00-18:00; Sa "18:00-02:00"',
    '07:00-24:00 open "Restaurant" || 07:00-01:00; Fr,Sa 07:00-03:00 open "Drive-in"',
  ])
    expect(nights(value), value).toBeUndefined();
});

it("cuts spans at midnight", () => {
  expect(withoutNights("Fr 12:00-14:00,18:00-02:00; Sa 20:00+; Su 10:00-12:00")).toBe(
    "Fr 12:00-14:00,18:00-24:00; Sa 20:00-24:00; Su 10:00-12:00",
  );
  expect(withoutNights("(sunset+01:00)-sunrise; Sa 19:00-sunset")).toBe(
    "(sunset+01:00)-24:00; Sa 19:00-sunset",
  );
});

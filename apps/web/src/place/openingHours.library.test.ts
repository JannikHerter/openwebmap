import OpeningHours from "opening_hours";
import { beforeAll, expect, it } from "vitest";
import { type Core, loadCore } from "../engine/core.ts";
import { askHours } from "./openingHours.ts";

/*
 * The npm package `opening_hours` read these values in the app until the Rust code did
 * (engine/crates/owm-core/src/hours). It stays here as the second opinion: also on the holidays,
 * which scripts/data/holidays.ts takes from it.
 */

let core: Core;
beforeAll(async () => {
  core = await loadCore();
});

const place = {
  de: { lngLat: [10, 51], state: "", timeZone: "Europe/Berlin" },
  "de-by": { lngLat: [11.6, 48.1], state: "Bayern", timeZone: "Europe/Berlin" },
  "de-nw": { lngLat: [7, 51.2], state: "North Rhine-Westphalia", timeZone: "Europe/Berlin" },
  nl: { lngLat: [5, 52.2], state: "", timeZone: "Europe/Amsterdam" },
  at: { lngLat: [14, 47.6], state: "", timeZone: "Europe/Vienna" },
  ch: { lngLat: [8.2, 46.9], state: "", timeZone: "Europe/Zurich" },
  pl: { lngLat: [19, 52], state: "", timeZone: "Europe/Warsaw" },
  gr: { lngLat: [23.7, 38], state: "", timeZone: "Europe/Athens" },
} satisfies Record<string, { lngLat: [number, number]; state: string; timeZone: string }>;
type Region = keyof typeof place;

const MINUTE = 60_000;
const DAY = 86_400_000;

/** State, next change and the week, at this time of the place's clock. */
function ours(value: string, region: Region, local: number) {
  const { lngLat, state, timeZone } = place[region];
  const country = region.slice(0, 2);
  const at = [60, 120, 180]
    .map((ahead) => new Date(local - ahead * MINUTE))
    .find((instant) => {
      const text = instant.toLocaleString("sv", { timeZone });
      return text === new Date(local).toISOString().slice(0, 19).replace("T", " ");
    });
  if (!at) return undefined; // the hour the clocks skip
  const hours = { value, lngLat, region: { country, state }, timeZone };
  const [answer] = askHours(core, [hours], at, true);
  return (
    answer && {
      state: answer.state,
      next: answer.next,
      week: answer.week.map((day) => day.map((r) => `${r.from}-${r.to}${r.sure ? "" : "?"}`)),
    }
  );
}

function library(value: string, region: Region, local: number) {
  const { lngLat } = place[region];
  const [country, state] = region.split("-");
  const address = {
    country_code: country,
    ...(state && { "ISO3166-2-lvl4": region.toUpperCase() }),
  };
  const where = { lat: String(lngLat[1]), lon: String(lngLat[0]), address };
  const hours = new OpeningHours(value, where as never, { locale: "en", mode: 0 } as never);
  // its times are those of this computer's zone: the tests run in one without summer time
  const midnight = Math.floor(local / DAY) * DAY;
  const next = hours.getNextChange(new Date(local), new Date(local + 8 * DAY));
  const week = Array.from({ length: 7 }, (_, d) => {
    const from = midnight + d * DAY;
    const merged: Array<{ from: number; to: number; sure: boolean }> = [];
    for (const [a, b, unknown] of hours.getOpenIntervals(new Date(from), new Date(from + DAY))) {
      const last = merged.at(-1);
      const range = { from: +a - from, to: +b - from, sure: !unknown };
      if (last && last.to === range.from && last.sure === range.sure) last.to = range.to;
      else merged.push(range);
    }
    return merged.map((r) => `${r.from / MINUTE}-${r.to / MINUTE}${r.sure ? "" : "?"}`);
  });
  return {
    state: hours.getStateString(new Date(local), true),
    next: next && (+next - midnight) / MINUTE,
    week,
  };
}

/** Compares at 41 minutes past every 7th hour of so many days. `theirs`: what the library is asked. */
function compare(value: string, region: Region, from: string, days: number, theirs = value) {
  const zone = process.env.TZ;
  process.env.TZ = "UTC";
  try {
    const start = Date.parse(`${from}T00:41Z`);
    let compared = 0;
    for (let at = start; at < start + days * DAY; at += 7 * 60 * MINUTE) {
      const own = ours(value, region, at);
      if (!own) continue;
      expect(own, `${value} at ${new Date(at)}`).toEqual(library(theirs, region, at));
      compared++;
    }
    expect(compared).toBeGreaterThan(3 * days);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
}

it.each([
  "24/7",
  "Mo-Fr 08:00-18:00",
  "Mo-Fr 08:00-12:00,13:00-17:30; Sa 09:00-14:00",
  "Mo-Sa 10:00-20:00; Su off",
  "Mo-Su 00:00-24:00",
  "Tu-Th 11:30-14:00,17:30-22:00; Fr-Su 11:30-23:00",
  "Fr-Mo 09:00-17:00",
  "Mo,We,Fr 09:00-12:00",
  "Mo-Fr 07:00-19:00; We 07:00-13:00",
  "10:00-18:00",
  "Sa 10:00-14:00; Fr 18:00-02:00",
  "Th-Fr 18:00-02:00; Fr 00:00-02:00 off",
  "open; Mo-We 23:00-06:00 off",
  '07:00-24:00 open "Restaurant" || 07:00-01:00 open "Drive-in"',
  "Mo-Fr 10:00-25:30",
  "Mo 10:00-12:00, Tu 10:00-12:00",
  "Mo-Fr 08:00-18:00 || closed",
  'Mo-Fr 08:00-12:00 || "by appointment"',
  "Mo-Fr 08:00-18:00; PH off",
  "Mo-Sa,PH 09:00-20:00",
  "PH,Su off; Mo-Sa 10:00-14:00",
  "Mo-Sa 09:00-20:00, PH off",
  "Mo[1],We[-1] 10:00-12:00; Sa[2-3] 14:00-16:00",
  "Jan,Mar-Apr Sa[2] 10:00-12:00; Dec Su[1] 14:00-16:00",
  "Mar Su[-1]-Oct Su[-1] 10:00-18:00",
  "week 1-53/2 Mo 08:00-12:00; week 2-52/2 Tu 08:00-12:00",
  "Mar 20-Apr 10 Mo-Su 10:00-18:00; easter 12:00-15:00",
  "Apr-Oct Mo-Su 09:00-20:00; Nov-Mar Sa,Su 10:00-16:00; Apr 5 off",
])(
  "reads %s as the library does",
  // over Easter and the change to summer time
  (value) => compare(value, "de", "2027-03-20", 18),
  60_000,
);

// The one wanted difference: to us a night belongs to the day it begins on, the library ends it at
// midnight if the next day has a rule after a ";" (docs/data-sources/opening-hours.md). It is asked
// the same hours written so that no rule replaces another.
it.each([
  ["Tu-Th 18:00-01:00; Fr-Sa 18:00-02:00", "Tu-Th 18:00-01:00, Fr-Sa 18:00-02:00"],
  ["Mo-Su 18:00-02:00; Tu off", "Mo,We-Su 18:00-02:00"],
  ["Mo-Su 18:00-02:00; Fr 10:00-12:00", "Mo-Th,Sa-Su 18:00-02:00, Fr 10:00-12:00"],
  ["Fr-Sa 18:00-05:00; Fr 18:00-01:00", "Sa 18:00-05:00, Fr 18:00-01:00"],
  ["Mo-Su 18:00-02:00; Apr 1 off", "Jan 1-Mar 31 18:00-02:00, Apr 2-Dec 31 18:00-02:00"],
])(
  "reads the nights of %s as the library reads %s",
  (value, theirs) => {
    compare(value, "de", "2027-03-20", 18, theirs);
    expect(() => compare(value, "de", "2027-03-20", 18)).toThrow();
  },
  60_000,
);

it.each(Object.keys(place) as Region[])(
  "knows the holidays of %s in 2027",
  (region) => {
    const zone = process.env.TZ;
    process.env.TZ = "UTC";
    try {
      const differ: string[] = [];
      for (let day = Date.UTC(2027, 0, 4, 12); day < Date.UTC(2028, 0, 1); day += 7 * DAY) {
        const own = ours("off; PH open", region, day)?.week;
        const theirs = library("off; PH open", region, day).week;
        if (JSON.stringify(own) !== JSON.stringify(theirs))
          differ.push(`${new Date(day).toISOString()}: ${own} | ${theirs}`);
      }
      expect(differ).toEqual([]);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  },
  60_000,
);

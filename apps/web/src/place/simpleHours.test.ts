import OpeningHours from "opening_hours";
import { describe, expect, it } from "vitest";
import { nextChange, openAt, simpleSchedule } from "./simpleHours.ts";

const SIMPLE = [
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
];
const COMPLEX = [
  "Mo-Fr 08:00-18:00; PH off",
  "Mo-Fr 22:00-02:00",
  "Jan-Mar Mo-Fr 10:00-16:00",
  'Mo-Fr 08:00-18:00 "by appointment"',
  "Mo-Fr 08:00+",
  "Mo 10:00-12:00, Tu 10:00-12:00",
  "sunrise-sunset",
  "Mo-Fr 08:00-18:00 || closed",
];

describe("simple opening hours", () => {
  it("leaves everything it can't read exactly to the library", () => {
    for (const v of COMPLEX) expect(simpleSchedule(v), v).toBeUndefined();
    for (const v of SIMPLE) expect(simpleSchedule(v), v).toBeDefined();
  });

  it("agrees with the opening_hours library on state and next change", () => {
    // every 37 minutes over two weeks, across a DST change (end of March 2026)
    const start = new Date(2026, 2, 23, 0, 0).getTime();
    for (const value of SIMPLE) {
      const week = simpleSchedule(value);
      if (!week) throw new Error(value);
      const oh = new OpeningHours(value, null as never, { mode: 0 } as never);
      for (let t = start; t < start + 14 * 86_400_000; t += 37 * 60_000) {
        const at = new Date(t);
        expect(openAt(week, at), `${value} @ ${at.toString()}`).toBe(oh.getState(at));
        const horizon = new Date(t + 8 * 86_400_000);
        expect(nextChange(week, at)?.getTime(), `${value} next @ ${at.toString()}`).toBe(
          oh.getNextChange(at, horizon)?.getTime(),
        );
      }
    }
  }, 60_000);
});

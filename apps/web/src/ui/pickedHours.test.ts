import { readFileSync } from "node:fs";
import { join } from "node:path";
import OpeningHours from "opening_hours";
import { describe, expect, it } from "vitest";
import { simpleSchedule } from "../place/simpleHours.ts";
import {
  blocksOf,
  HOLIDAYS,
  pickedHours,
  readHours,
  type Span,
  type Week,
  withBlock,
  withBreak,
  withDays,
  withoutBreak,
  writeHours,
} from "./pickedHours.ts";

/**
 * Also read by the Android port's test. "=": written like this and read back, "<": only read,
 * "x": the picker can't show it. The week: Monday to Sunday and public holidays, "?" unknown.
 */
const cases = readFileSync(
  join(import.meta.dirname, "../../../../packages/shared/src/fixtures/picked-hours.tsv"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line) => line.split("\t") as [string, string, string?]);

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const weekOf = (text: string): Week =>
  text.split(" ").map((day) => {
    if (day === "?") return undefined;
    if (day === "off") return [];
    return day.split(",").map((span) => span.split("-").map(minutes) as Span);
  });

const ULM = { lat: "48.4", lon: "10", address: { country_code: "de", "ISO3166-2-lvl4": "DE-BW" } };
const library = (value: string) => new OpeningHours(value, ULM as never, { mode: 0 } as never);

/** When the library of the place cards says it's open, as minutes from `from` on. */
const read = (value: string, from: Date, days: number) =>
  library(value)
    .getOpenIntervals(from, new Date(from.getFullYear(), from.getMonth(), from.getDate() + days))
    .map(([a, b]) => [(+a - +from) / 60_000, (+b - +from) / 60_000]);

/** The same of a picked week, from the Monday on, nights of the Sunday before included. */
function open(week: Week, days: number): number[][] {
  const all: number[][] = [];
  for (let d = -1; d < days; d++)
    for (const [a, b] of week[(d + 7) % 7] ?? []) {
      const from = Math.max(0, d * 1440 + a);
      const to = Math.min(days * 1440, d * 1440 + b);
      if (to <= from) continue;
      const last = all.at(-1);
      if (last && from <= (last[1] ?? 0)) last[1] = to;
      else all.push([from, to]);
    }
  return all;
}

/** Two weeks without a holiday in Baden-Württemberg, and without a change of the clocks. */
const MONDAY = new Date(2027, 1, 1);

describe("the value of picked hours", () => {
  it.each(cases.filter(([kind]) => kind === "="))("%s %s", (_, value, week = "") => {
    expect(writeHours(weekOf(week))).toBe(value);
    expect(readHours(value)).toEqual(weekOf(week));
    expect(read(value, MONDAY, 7)).toEqual(open(weekOf(week), 7));
    // (it warns that a holiday's hours end the night before at midnight: no other way to say it)
    if (!value.endsWith("PH 18:00-02:00")) expect(library(value).getWarnings()).toEqual([]);
    // the reader of simple values, where it takes them
    const simple = simpleSchedule(value);
    if (simple)
      expect(simple).toEqual(
        weekOf(week)
          .slice(0, 7)
          .map((day) => day ?? []),
      );
  });

  it.each(cases.filter(([kind]) => kind === "<"))("%s %s", (_, value, week = "") => {
    expect(readHours(value)).toEqual(weekOf(week));
  });

  it.each(cases.filter(([kind]) => kind === "x"))("%s %s", (_, value) => {
    expect(readHours(value)).toBeUndefined();
  });

  it("means the same week to the library, whatever is picked", () => {
    const hours: Array<Span[] | undefined> = [
      undefined,
      [],
      [[0, 1440]],
      [[480, 1080]],
      [
        [480, 720],
        [780, 1050],
      ],
      [[1080, 1500]],
      [
        [690, 840],
        [1080, 1560],
      ],
      [[1200, 1440]],
    ];
    let seed = 1;
    const random = () => {
      seed = (seed * 48_271) % 2_147_483_647;
      return hours[seed % hours.length];
    };
    for (let n = 0; n < 400; n++) {
      const week: Week = Array.from({ length: 8 }, random);
      if (!week.some(Boolean)) continue;
      const value = writeHours(week);
      const again = readHours(value);
      if (!again) {
        // a night into a day that is open round the clock: the picker calls it an overlap
        expect(
          week.some(
            (day, d) => day?.[0]?.[0] === 0 && (week[(d + 6) % 7]?.at(-1)?.[1] ?? 0) > 1440,
          ),
          value,
        ).toBe(true);
        continue;
      }
      expect(again.slice(0, 7), value).toEqual(week.slice(0, 7));
      if (value !== "24/7") expect(again[HOLIDAYS], value).toEqual(week[HOLIDAYS]);
      expect(read(value, MONDAY, 7), value).toEqual(open(week, 7));
      // Wednesday, 6 January 2027 is a holiday there. A night of the day before ends at
      // midnight for the library, which no way of writing it changes.
      const holiday = week[HOLIDAYS] ?? week[2] ?? [];
      const night = week[HOLIDAYS] ? 0 : (week[1]?.at(-1)?.[1] ?? 0) - 1440;
      const first = read(value, new Date(2027, 0, 6), 1).filter(([, to]) => (to ?? 0) > night);
      expect(first, `${value} on a holiday`).toEqual(
        holiday.map(([a, b]) => [a, Math.min(b, 1440)]),
      );
    }
  }, 60_000);
});

describe("picking", () => {
  const [first] = withBlock([]);
  if (!first) throw new Error("no block");

  it("says nothing before something is picked, and what is missing after", () => {
    expect(pickedHours([first])).toEqual({ value: "", unknown: [] });
    expect(pickedHours([{ ...first, days: [0] }]).problem).toBe("incomplete");
    expect(pickedHours([{ ...first, spans: [[480, undefined]] }]).problem).toBe("incomplete");
    expect(pickedHours([{ ...first, kind: "closed" }]).problem).toBe("incomplete");
    const at = (from: number, to: number) =>
      pickedHours([{ ...first, days: [0, 1], spans: [[from, to]] }]);
    expect(at(480, 1080)).toEqual({ value: "Mo-Tu 08:00-18:00", unknown: [2, 3, 4, 5, 6] });
    expect(at(1080, 0).value).toBe("Mo-Tu 18:00-24:00");
    expect(at(1080, 120).value).toBe("Mo-Tu 18:00-02:00");
    expect(at(0, 0).value).toBe("Mo-Tu 00:00-24:00");
    expect(at(480, 480).problem).toBe("overlap");
    // until just before it opens again
    expect(at(540, 535).value).toBe("Mo-Tu 09:00-08:55");
  });

  it("starts from the hours the map has, and tells whether they changed", () => {
    const before = "Fr-Sa 18:00-02:00; Mo-Th 18:00-01:00; Su off";
    const blocks = blocksOf(before);
    expect(blocks.map(({ days, kind, spans }) => ({ days, kind, spans }))).toEqual([
      { days: [0, 1, 2, 3], kind: "open", spans: [[1080, 60]] },
      { days: [4, 5], kind: "open", spans: [[1080, 120]] },
      { days: [6], kind: "closed", spans: [[undefined, undefined]] },
    ]);
    // the same hours, written in another way
    expect(pickedHours(blocks, before).value).toBe("");
    expect(pickedHours(withDays(blocks, 3, [0, 6]), before)).toEqual({
      value: "Mo,Su off; Tu-Th 18:00-01:00, Fr-Sa 18:00-02:00",
      unknown: [],
    });
    // too complicated to show: nothing of it is taken over
    expect(blocksOf("Apr-Oct Mo-Fr 08:00-18:00")).toEqual([first]);
  });

  it("gives a day to one block at a time", () => {
    const blocks = blocksOf("Mo-Fr 08:00-18:00; Sa 09:00-13:00");
    expect(withDays(blocks, 1, [0, 1, 2, 3, 4, 5]).map((b) => b.days)).toEqual([
      [0, 1, 2, 3, 4, 5],
    ]);
    // a new, still empty one stays
    expect(withDays(withBlock(blocks), 1, [0]).map((b) => b.days)).toEqual([[0], [5], []]);
  });

  it("puts a break into the hours and takes it out again", () => {
    expect(withBreak([[480, 1080]])).toEqual([
      [480, undefined],
      [undefined, 1080],
    ]);
    expect(
      withoutBreak(
        [
          [480, 720],
          [780, 1080],
        ],
        1,
      ),
    ).toEqual([[480, 1080]]);
  });
});

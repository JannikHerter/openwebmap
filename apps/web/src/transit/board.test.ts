import { describe, expect, it } from "vitest";
import { type BoardLine, boardRows, kindsOf, nextLimit, rowsToAsk, withLines } from "./board.ts";
import type { Departure, VehicleKind } from "./motis.ts";

// Android: core/api/BoardTest.kt has the same cases.

const MIN = 60_000;
const NOW = Date.parse("2026-12-28T16:00:00Z");

const row = (vehicle: VehicleKind, service: string, inMin = 0) =>
  ({ vehicle, service, expected: NOW + inMin * MIN }) as Departure;

const names = (rows: BoardLine[]) => rows.map((l) => l.service);

describe("a stop's board", () => {
  it("collects the lines of every answer, by kind and number", () => {
    const first = withLines([], [row("bus", "601"), row("train", "S 11"), row("train", "S 2")]);
    expect(names(first)).toEqual(["S 2", "S 11", "601"]);
    // an answer with only trams, one line of them twice, one without a name
    const trams = [row("tram", "61"), row("tram", "61"), row("tram", "")];
    const all = withLines(first, trams);
    expect(names(all)).toEqual(["S 2", "S 11", "61", "601"]);
    expect(kindsOf(all)).toEqual(["train", "tram", "bus"]);
    expect(withLines(all, trams)).toBe(all);
    // bus 61 isn't tram 61
    expect(withLines(all, [row("bus", "61")])).toHaveLength(5);
  });

  it("shows only the kind and line chosen", () => {
    const rows = [row("train", "ICE"), row("tram", "61"), row("bus", "61"), row("bus", "601")];
    expect(boardRows(rows, { kind: "bus" }, NOW)).toEqual([rows[2], rows[3]]);
    expect(boardRows(rows, { line: { vehicle: "tram", service: "61" } }, NOW)).toEqual([rows[1]]);
    expect(boardRows(rows, {}, NOW)).toEqual(rows);
  });

  it("drops what has left, unless a time was chosen", () => {
    const rows = [row("bus", "1", -5), row("bus", "2", -1), row("bus", "3", 4)];
    expect(names(boardRows(rows, {}, NOW))).toEqual(["2", "3"]);
    expect(names(boardRows(rows, { time: NOW - 10 * MIN }, NOW))).toEqual(["1", "2", "3"]);
  });

  it("asks for more rows once those it has are shown, and for one line", () => {
    expect(rowsToAsk(12, {})).toBe(60);
    expect(rowsToAsk(60, { kind: "train" })).toBe(60);
    expect(rowsToAsk(84, {})).toBe(150);
    expect(rowsToAsk(12, { line: { vehicle: "bus", service: "601" } })).toBe(150);
  });

  it("offers more while there is more", () => {
    expect(nextLimit(12, 58, 58, 60)).toBe(36);
    // all shown: more has to be asked for
    expect(nextLimit(60, 58, 58, 60)).toBe(84);
    // the end of the timetable, and the most the server gives
    expect(nextLimit(12, 9, 9, 60)).toBeUndefined();
    expect(nextLimit(156, 150, 150, 150)).toBeUndefined();
  });
});

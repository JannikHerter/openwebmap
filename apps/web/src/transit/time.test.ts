import { describe, expect, it } from "vitest";
import { fromLocalInput, minutesBetween, toLocalInput } from "./time.ts";

describe("datetime-local helpers", () => {
  it("round-trips a local time", () => {
    const ms = new Date(2026, 10, 20, 8, 15).getTime();
    expect(toLocalInput(ms)).toBe("2026-11-20T08:15");
    expect(fromLocalInput("2026-11-20T08:15")).toBe(ms);
  });

  it("ignores seconds and rejects invalid input", () => {
    expect(fromLocalInput("2026-11-20T08:15:42")).toBe(new Date(2026, 10, 20, 8, 15).getTime());
    expect(fromLocalInput("")).toBeUndefined();
    expect(fromLocalInput("tomorrow")).toBeUndefined();
  });

  it("reads and writes the clocks of a zone", () => {
    const at = Date.parse("2026-11-20T08:15Z");
    for (const [zone, local] of [
      ["Europe/Lisbon", "2026-11-20T08:15"],
      ["Europe/Berlin", "2026-11-20T09:15"],
      ["Europe/Helsinki", "2026-11-20T10:15"],
    ] as const) {
      expect(toLocalInput(at, zone)).toBe(local);
      expect(fromLocalInput(local, zone)).toBe(at);
    }
    expect(fromLocalInput("tomorrow", "Europe/Lisbon")).toBeUndefined();
    // typing 2026
    expect(fromLocalInput("0202-11-20T08:15", "Europe/Berlin")).toBeUndefined();
  });

  it("knows the days the clocks change", () => {
    const at = (value: string, zone: string) =>
      new Date(fromLocalInput(value, zone) ?? 0).toISOString().slice(0, 16);
    // spring: around the hour that is skipped, and in it (an hour later, like Date)
    expect(at("2027-03-28T01:59", "Europe/Berlin")).toBe("2027-03-28T00:59");
    expect(at("2027-03-28T02:30", "Europe/Berlin")).toBe("2027-03-28T01:30");
    expect(at("2027-03-28T03:00", "Europe/Berlin")).toBe("2027-03-28T01:00");
    expect(at("2027-03-28T04:00", "Europe/Helsinki")).toBe("2027-03-28T01:00");
    // autumn: the first of the two hours
    expect(at("2027-10-31T02:30", "Europe/Berlin")).toBe("2027-10-31T00:30");
    expect(at("2027-10-31T03:00", "Europe/Berlin")).toBe("2027-10-31T02:00");
    expect(at("2027-10-31T01:30", "Europe/Lisbon")).toBe("2027-10-31T00:30");
    expect(toLocalInput(Date.parse("2027-10-31T01:30Z"), "Europe/Berlin")).toBe("2027-10-31T02:30");
  });

  it("counts whole minutes, never negative", () => {
    expect(minutesBetween(0, 6.4 * 60_000)).toBe(6);
    expect(minutesBetween(60_000, 0)).toBe(0);
  });
});

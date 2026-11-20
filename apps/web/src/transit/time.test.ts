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

  it("counts whole minutes, never negative", () => {
    expect(minutesBetween(0, 6.4 * 60_000)).toBe(6);
    expect(minutesBetween(60_000, 0)).toBe(0);
  });
});

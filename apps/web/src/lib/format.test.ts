import { describe, expect, it } from "vitest";
import { formatAgo, formatDateTime } from "./format.ts";

describe("formatAgo", () => {
  const now = Date.parse("2026-11-25T12:00:00Z");
  const ago = (ms: number) => formatAgo(new Date(now - ms).toISOString(), now);
  it("goes from minutes to hours to days", () => {
    expect(ago(5 * 60_000)).toMatch(/5 min/);
    expect(ago(5 * 3600_000)).toMatch(/5 h/);
    expect(ago(28 * 3600_000)).toMatch(/28 h/);
    expect(ago(40 * 3600_000)).toMatch(/2 days/);
    expect(ago(687 * 3600_000)).toMatch(/29 days/);
  });
});

describe("formatDateTime", () => {
  it("adds the year only for another year", () => {
    const now = new Date("2026-11-25T12:00:00Z");
    expect(formatDateTime("2026-12-01T09:00:00Z", now)).not.toMatch(/2026/);
    expect(formatDateTime("2029-11-12T09:00:00Z", now)).toMatch(/2029/);
  });
});

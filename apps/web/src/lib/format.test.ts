import { describe, expect, it } from "vitest";
import { formatAgo, formatDateTime, formatDistance, formatManeuverDistance } from "./format.ts";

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

describe("formatDistance", () => {
  it("rounds metres and switches to km before showing '1000 m'", () => {
    expect(formatDistance(64)).toBe("60 m");
    expect(formatDistance(940)).toBe("950 m");
    expect(formatDistance(980)).toBe("1 km");
    expect(formatDistance(12_400)).toBe("12 km");
  });
});

describe("formatManeuverDistance", () => {
  it("keeps single metres between close turns and rounds longer stretches as usual", () => {
    expect(formatManeuverDistance(2)).toBe("2 m");
    expect(formatManeuverDistance(4)).toBe("4 m");
    expect(formatManeuverDistance(9)).toBe("9 m");
    expect(formatManeuverDistance(16)).toBe("20 m");
  });
});

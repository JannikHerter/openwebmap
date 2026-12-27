import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatAgo,
  formatDateTime,
  formatDateTimeAt,
  formatSpan,
  formatTimeAt,
  isElsewhere,
  kilometres,
  miles,
  minutesAhead,
  sameDay,
} from "./format.ts";

const { formatDistance, formatManeuverDistance } = kilometres;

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

describe("times elsewhere", () => {
  const at = Date.parse("2026-12-01T22:30:00Z");
  afterEach(() => vi.unstubAllEnvs());
  // the machine's English may say "11:30 PM"
  const h24 = (text: string) =>
    text.replace(
      /(\d+):(\d\d)\s([AP])M/g,
      (_, h, m, half) =>
        `${String((Number(h) % 12) + (half === "P" ? 12 : 0)).padStart(2, "0")}:${m}`,
    );

  it("are marked only where the device's clock shows another time", () => {
    vi.stubEnv("TZ", "Europe/Vienna");
    expect(isElsewhere(at, "Europe/Berlin")).toBe(false);
    expect(isElsewhere(at, "Europe/Lisbon")).toBe(true);
    expect(h24(formatTimeAt(at, "Europe/Berlin"))).toBe("23:30");
    expect(h24(formatTimeAt(at, "Europe/Lisbon"))).toBe("22:30 local time");
    expect(h24(formatTimeAt(at, "Europe/Helsinki"))).toBe("00:30 local time");
    expect(h24(formatDateTimeAt(at, "Europe/Helsinki"))).toMatch(/Dec.* 2.*00:30 local time$/);
    expect(h24(formatDateTimeAt(at))).toMatch(/Dec.* 1.*23:30$/);
  });

  it("know how far a zone's clocks are ahead of the device's", () => {
    vi.stubEnv("TZ", "Europe/Vienna");
    expect(minutesAhead(at, "Europe/Berlin")).toBe(0);
    expect(minutesAhead(at, "Europe/Lisbon")).toBe(-60);
    // already the next day there
    expect(minutesAhead(at, "Europe/Helsinki")).toBe(60);
    // the hour that Vienna's clocks skip in spring: Reykjavik keeps UTC all year
    expect(minutesAhead(Date.parse("2026-03-29T00:59:00Z"), "Atlantic/Reykjavik")).toBe(-60);
    expect(minutesAhead(Date.parse("2026-03-29T01:01:00Z"), "Atlantic/Reykjavik")).toBe(-120);
    vi.stubEnv("TZ", "Asia/Kolkata");
    expect(minutesAhead(at, "Europe/Berlin")).toBe(-270);
  });

  it("follow the device into another zone", () => {
    vi.stubEnv("TZ", "Europe/Berlin");
    expect(h24(formatTimeAt(at, "Europe/Helsinki"))).toBe("00:30 local time");
    vi.stubEnv("TZ", "Europe/Helsinki");
    expect(h24(formatTimeAt(at, "Europe/Helsinki"))).toBe("00:30");
    expect(h24(formatTimeAt(at, "Europe/Berlin"))).toBe("23:30 local time");
  });

  it("read each on the clock of its place", () => {
    const [berlin, lisbon, helsinki] = ["Europe/Berlin", "Europe/Lisbon", "Europe/Helsinki"];
    vi.stubEnv("TZ", "Europe/Berlin");
    expect(h24(formatSpan([at - 3_600_000, berlin], [at, berlin]))).toBe("22:30 – 23:30");
    expect(h24(formatSpan([at - 3_600_000, berlin], [at, lisbon], "–"))).toBe(
      "22:30–22:30 local time",
    );
    expect(sameDay([at, berlin], [at, lisbon])).toBe(true);
    expect(sameDay([at, berlin], [at, helsinki])).toBe(false);
  });
});

describe("formatDistance", () => {
  it("measures to the metre or foot", () => {
    expect(kilometres.formatMeasuredDistance(249.6)).toBe("250 m");
    expect(kilometres.formatMeasuredDistance(999.6)).toBe("1.000 km");
    expect(kilometres.formatMeasuredDistance(1000.5)).toBe("1.001 km");
    expect(kilometres.formatMeasuredDistance(12_345.6)).toBe("12.346 km");
    expect(miles.formatMeasuredDistance(400)).toBe("1312 ft");
    expect(miles.formatMeasuredDistance(402.336)).toBe("0.250 mi");
  });

  it("uses feet up to a quarter mile, then tenths and whole miles", () => {
    expect(miles.formatDistance(400)).toBe("1300 ft");
    expect(miles.formatDistance(402.336)).toBe("0.3 mi");
    expect(miles.formatDistance(173_100)).toBe("108 mi");
    expect(miles.formatManeuverDistance(2)).toBe("7 ft");
    expect(miles.formatSpokenDistance(1609.344)).toBe("1 mile");
    expect(miles.formatSpokenDistance(2414.016)).toBe("1.5 miles");
  });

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

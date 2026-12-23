import type { ParkingSite } from "@openwebmap/shared";
import { weekHour } from "@openwebmap/shared/week";
import { describe, expect, it } from "vitest";
import { MIN_DAYS, OccupancyHistory, shareTaken } from "../src/occupancy-history.ts";
import { ParkingStore } from "../src/parking.ts";
import { createApp } from "../src/server.ts";

const site = (free: number, extra: Partial<ParkingSite> = {}): ParkingSite => ({
  id: "rdw:forum",
  name: "Forum",
  lngLat: [6.57, 53.22],
  source: "rdw",
  capacity: 200,
  free,
  ...extra,
});

// Saturday 2026-12-05 14:10 in Berlin (13:10 UTC); a week has 7 * 86_400_000 ms
const SAT_14 = Date.UTC(2026, 11, 5, 13, 10);
const BERLIN = "Europe/Berlin";
const DAY = 86_400_000;
const WEEK = 7 * DAY;

describe("weekHour", () => {
  it("uses the region's local time, Monday first", () => {
    expect(weekHour(SAT_14, BERLIN)).toEqual({ day: 5, hour: 14, date: "2026-12-05" });
    // summer time: 12:00 UTC is 14:00 in Berlin
    expect(weekHour(Date.UTC(2026, 6, 6, 12, 0), BERLIN)).toEqual({
      day: 0,
      hour: 14,
      date: "2026-07-06",
    });
    // just after midnight on a Monday
    expect(weekHour(Date.UTC(2026, 11, 6, 23, 30), BERLIN).day).toBe(0);
  });
});

describe("occupancy history", () => {
  it("reads a live count as the share taken", () => {
    expect(shareTaken(site(50))).toBe(0.75);
    expect(shareTaken(site(0, { full: true }))).toBe(1);
    // closed or without a count or capacity: not an "empty" hour
    expect(shareTaken(site(200, { open: false }))).toBeUndefined();
    expect(shareTaken(site(10, { capacity: undefined }))).toBeUndefined();
    expect(shareTaken({ ...site(0), free: undefined })).toBeUndefined();
    // a feed reporting more free than total isn't below 0
    expect(shareTaken(site(250))).toBe(0);
  });

  it("shows an hour only after it was counted on enough days", () => {
    const h = new OccupancyHistory();
    h.record([site(100)], SAT_14);
    expect(h.typical("rdw:forum", BERLIN)).toBeUndefined();
    h.record([site(20)], SAT_14 + WEEK);
    expect(MIN_DAYS).toBe(2);
    // today's count isn't part of "usual" yet: the live count is compared with it
    expect(h.typical("rdw:forum", BERLIN, SAT_14 + WEEK)).toBeUndefined();
    const t = h.typical("rdw:forum", BERLIN, SAT_14 + WEEK + DAY);
    expect(t?.since).toBe("2026-12-05");
    // Saturday 14:00 known, everything else not
    const known = t?.week.flatMap((d, day) =>
      d.flatMap((v, hr) => (v === null ? [] : [[day, hr]])),
    );
    expect(known).toEqual([[5, 14]]);
    // (0.5 * 0.85 + 0.9) / (0.85 + 1): the newer week weighs more
    expect(t?.week[5]?.[14]).toBe(72);
  });

  it("averages a day's samples before it joins the pattern", () => {
    const h = new OccupancyHistory();
    // day 1: one sample at 50 %; day 2: twelve samples at 90 % (polled every 5 minutes)
    h.record([site(100)], SAT_14);
    for (let i = 0; i < 12; i++) h.record([site(20)], SAT_14 + WEEK + i * 60_000);
    // the busy day counts as one day, not as twelve
    expect(h.typical("rdw:forum", BERLIN, SAT_14 + WEEK + DAY)?.week[5]?.[14]).toBe(72);
  });

  it("says when it can't save", () => {
    const logged: string[] = [];
    const h = new OccupancyHistory("/nonexistent-dir/parking-history.json");
    h.start((msg) => logged.push(msg));
    h.record([site(100)], SAT_14);
    h.save();
    expect(logged).toEqual([expect.stringMatching(/^parking history not saved: .*ENOENT/)]);
  });

  it("survives a restart", () => {
    const h = new OccupancyHistory();
    h.record([site(100)], SAT_14);
    h.record([site(20)], SAT_14 + WEEK);
    const again = new OccupancyHistory();
    again.load(h.serialize());
    const sunday = SAT_14 + WEEK + DAY;
    expect(again.typical("rdw:forum", BERLIN, sunday)).toEqual(
      h.typical("rdw:forum", BERLIN, sunday),
    );
    // and keeps learning from there
    again.record([site(20)], SAT_14 + 2 * WEEK);
    expect(again.typical("rdw:forum", BERLIN, sunday + WEEK)?.week[5]?.[14]).toBeGreaterThan(72);
  });

  it("is served at /v1/parking/typical", async () => {
    const history = new OccupancyHistory();
    // three Saturdays: two of them are over whatever day the test runs on
    for (const week of [0, 1, 2]) history.record([site(20)], SAT_14 + week * WEEK);
    const parking = new ParkingStore("test", fetch, undefined, history);
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      parking,
    });
    const ok = await app.request("/v1/parking/typical?id=rdw:forum");
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { week: unknown[] }).week).toHaveLength(7);
    expect((await app.request("/v1/parking/typical?id=rdw:other")).status).toBe(404);
    expect((await app.request("/v1/parking/typical?id=gent:parking-reep")).status).toBe(404);
    expect((await app.request("/v1/parking/typical?id=<script>")).status).toBe(400);
  });
});

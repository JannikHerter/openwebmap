import { decodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { stopShapeIndices } from "./routeDetails.ts";
import { congestionLevel, congestionSpans, departure, fetchLiveTimeS } from "./routeTraffic.ts";
import { DEFAULT_ROUTE_OPTIONS } from "./travelOptions.ts";

describe("congestionLevel", () => {
  it("compares the live speed with the usual one", () => {
    expect(congestionLevel(80, 100)).toBeUndefined();
    expect(congestionLevel(60, 100)).toBe("moderate");
    expect(congestionLevel(30, 100)).toBe("slow");
    expect(congestionLevel(10, 100)).toBe("jam");
    expect(congestionLevel(10, 0)).toBeUndefined();
  });
});

describe("congestionSpans", () => {
  // the values of a real trace_attributes answer on the A27 near Breda (2026-11-27)
  const shape: LngLat[] = Array.from({ length: 8 }, (_, i) => [4.8 + i * 0.001, 51.6]);
  it("merges neighbouring edges of one level and skips those without live data", () => {
    const spans = congestionSpans(
      [
        { begin_shape_index: 0, end_shape_index: 1, speeds_non_faded: { no_flow: 94 } },
        {
          begin_shape_index: 1,
          end_shape_index: 3,
          speeds_non_faded: { current_flow: 12, no_flow: 36 },
        },
        {
          begin_shape_index: 3,
          end_shape_index: 5,
          speeds_non_faded: { current_flow: 14, no_flow: 40 },
        },
        {
          begin_shape_index: 5,
          end_shape_index: 7,
          speeds_non_faded: { current_flow: 56, no_flow: 85 },
        },
      ],
      shape,
    );
    expect(spans.map((s) => [s.level, s.coordinates.length])).toEqual([
      ["slow", 5],
      ["moderate", 3],
    ]);
  });
});

describe("fetchLiveTimeS", () => {
  afterEach(() => vi.unstubAllGlobals());

  // 08:00 in Germany
  const now = Date.parse("2026-12-03T07:00:00Z");
  // ~111 km per degree of latitude: 222 km, two pieces of at most 150 km
  const longShape: LngLat[] = Array.from({ length: 201 }, (_, i) => [7, 50 + i * 0.01]);

  /** Answers trace_route with the given times, one per request; records the bodies. */
  function answer(times: Array<number | undefined>) {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (_input: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      const time = times[bodies.length - 1];
      if (time === undefined) return new Response("{}", { status: 500 });
      return new Response(JSON.stringify({ trip: { summary: { time } } }));
    });
    return bodies;
  }

  it("times a short shape with the traffic of now", async () => {
    const bodies = answer([600]);
    const shape: LngLat[] = [
      [6.9, 50.9],
      [6.95, 50.95],
    ];
    expect(await fetchLiveTimeS(shape, "auto", DEFAULT_ROUTE_OPTIONS, [], undefined, now)).toBe(
      600,
    );
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.date_time).toEqual({ type: 0 });
  });

  it("times both sides of a turnaround after driving past an earlier stop", async () => {
    const bodies = answer([600, 900]);
    const shape: LngLat[] = [
      [7, 52],
      [7.01, 52],
      [7.02, 52],
      [7.01, 52],
      [7, 52],
    ];
    // The remaining shape starts at index 3 of the original route.
    const stops = stopShapeIndices(
      [{ stop: 1, beginShapeIndex: 1 }, { beginShapeIndex: 4 }, { stop: 2, beginShapeIndex: 5 }],
      3,
    );
    expect(await fetchLiveTimeS(shape, "auto", DEFAULT_ROUTE_OPTIONS, stops, undefined, now)).toBe(
      1500,
    );
    expect(bodies.map((b) => decodePolyline(b.encoded_polyline as string, 6))).toEqual([
      shape.slice(0, 3),
      shape.slice(2),
    ]);
    expect(bodies[1]?.date_time).toEqual({ type: 1, value: "2026-12-03T08:10" });
    // after an hour at the stop the second piece departs an hour later, the drive takes as long
    const later = answer([600, 900]);
    const options = DEFAULT_ROUTE_OPTIONS;
    expect(await fetchLiveTimeS(shape, "auto", options, stops, undefined, now, true, [3600])).toBe(
      1500,
    );
    expect(later[1]?.date_time).toEqual({ type: 1, value: "2026-12-03T09:10" });
  });

  it("discards a trace that still split the trip into alternates", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        trip: { summary: { time: 1801 } },
        alternates: [{ trip: { summary: { time: 2005 } } }],
      }),
    );
    expect(await fetchLiveTimeS(longShape, "auto", DEFAULT_ROUTE_OPTIONS, [])).toBeUndefined();
  });

  it("times each piece of a long shape from when the car gets there", async () => {
    // the first piece takes 66 min 40 s: the second one departs at 09:06:40, so 09:07
    const bodies = answer([4000, 3000]);
    expect(await fetchLiveTimeS(longShape, "auto", DEFAULT_ROUTE_OPTIONS, [], undefined, now)).toBe(
      7000,
    );
    expect(bodies.map((b) => b.date_time)).toEqual([
      { type: 0 },
      { type: 1, value: "2026-12-03T09:07" },
    ]);
    const pieces = bodies.map((b) => decodePolyline(b.encoded_polyline as string, 6));
    expect(pieces[0]?.[0]).toEqual(longShape[0]);
    expect(pieces[1]?.at(-1)).toEqual(longShape.at(-1));
  });

  it("has no time when a piece can't be timed, and asks no further", async () => {
    const bodies = answer([undefined, 3000]);
    expect(
      await fetchLiveTimeS(longShape, "auto", DEFAULT_ROUTE_OPTIONS, [], undefined, now),
    ).toBeUndefined();
    expect(bodies).toHaveLength(1);
    expect(await fetchLiveTimeS([], "auto", DEFAULT_ROUTE_OPTIONS, [])).toBeUndefined();
  });
});

describe("departure", () => {
  const now = Date.parse("2026-12-03T07:00:00Z");
  const COLOGNE: LngLat = [6.96, 50.94];
  it("is now within the first half minute, else the minute the car gets there", async () => {
    expect(await departure(now, 0, COLOGNE)).toEqual({ type: 0 });
    expect(await departure(now, 29, COLOGNE)).toEqual({ type: 0 });
    expect(await departure(now, 30, COLOGNE)).toEqual({ type: 1, value: "2026-12-03T08:01" });
    expect(await departure(now, 89, COLOGNE)).toEqual({ type: 1, value: "2026-12-03T08:01" });
    // German local time, also across midnight
    expect(await departure(now, 17 * 3600, COLOGNE)).toEqual({
      type: 1,
      value: "2026-12-04T01:00",
    });
  });
  it("is on the clock where the piece begins", async () => {
    expect(await departure(now, 3600, [-9.14, 38.72])).toMatchObject({ value: "2026-12-03T08:00" });
    expect(await departure(now, 3600, [24.94, 60.17])).toMatchObject({ value: "2026-12-03T10:00" });
  });
});

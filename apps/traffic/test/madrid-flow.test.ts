import { readFileSync } from "node:fs";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, expect, it, vi } from "vitest";
import { createMadridFlowSource, madridEdge } from "../src/sources/madrid-flow.ts";
import type { LocatedEdge } from "../src/valhalla.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const xml = readFileSync(new URL("./fixtures/madrid-flow.xml", import.meta.url), "utf8");
const now = "2026-12-26T09:00:00Z";
const road: LocatedEdge = {
  id: 1,
  wayId: 10,
  distanceM: 1,
  percentAlong: 0.5,
  forward: true,
  bridge: false,
  names: ["M-30"],
  heading: 175,
  use: "road",
  speedKph: 85,
  speedLimitKph: 90,
  lengthM: 220,
  polyline: encodePolyline(
    [
      [-3.6744, 40.477],
      [-3.6744, 40.475],
    ],
    6,
  ),
};
afterEach(() => vi.unstubAllGlobals());

it("locates just the two main carriageways, requiring their own direction and fresh speeds", async () => {
  const { ctx } = pollContext(now);
  stubFetch(() => new Response(xml));
  const locate = vi.fn<typeof ctx.matcher.locate>(async () => [road]);
  ctx.matcher.locate = locate;
  const snapshot = await createMadridFlowSource().poll(ctx);
  // Four in each direction. The fixture also has a feeder, a parallel road and a broken detector.
  expect(snapshot).toMatchObject({ itemCount: 8, matchedCount: 4 });
  expect(snapshot.flow.every((s) => s.id.startsWith("madrid-flow:PM1"))).toBe(true);
  expect(snapshot.flow.find((s) => s.id.endsWith("PM10091"))).toMatchObject({
    measuredAt: "2026-12-26T08:55:02.000Z",
    speedKph: 100,
    freeFlowKph: 90,
    level: "free",
  });
  const point = locate.mock.calls[0]?.[0];
  expect(point?.[0]).toBeCloseTo(-3.6743945, 5);
  expect(point?.[1]).toBeCloseTo(40.476038, 5);
  expect(snapshot.edgeSpeeds.size).toBe(0);
});

it("slows only the measured edge and clears a stale report", async () => {
  const { ctx, advance } = pollContext(now);
  stubFetch(() => new Response(xml.replace("<velocidad>100", "<velocidad>45")));
  ctx.matcher.locate = async () => [road];
  const source = createMadridFlowSource();
  const result = await source.poll(ctx);
  expect([...result.edgeSpeeds]).toEqual([
    [1, { origin: "madrid-flow:PM10091", speedKph: 45, freeFlowKph: 90 }],
  ]);
  ctx.matcher.locate = async () => [{ ...road, lengthM: 2000 }];
  expect((await source.poll(ctx)).edgeSpeeds.size).toBe(0);
  advance(15 * 60_000);
  expect((await source.poll(ctx)).flow).toEqual([]);
});

it("never guesses between close roads, or uses a ramp, a crossing road or the other direction", () => {
  const south = (over: Partial<LocatedEdge>) => madridEdge([0, -1], [{ ...road, ...over }]);
  expect(south({})?.id).toBe(1);
  expect(south({ distanceM: 7 })).toBeUndefined();
  expect(south({ names: ["A-1"] })).toBeUndefined();
  expect(south({ use: "ramp" })).toBeUndefined();
  expect(south({ heading: 0 })).toBeUndefined();
  expect(madridEdge([0, -1], [road, { ...road, id: 2, distanceM: 5 }])).toBeUndefined();
});

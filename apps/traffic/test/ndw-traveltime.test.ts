import { readFileSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { packMatch } from "../src/packed-match.ts";
import { createNdwTravelTimeSource } from "../src/sources/ndw.ts";
import type { MatchResult } from "../src/valhalla.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const sites = gzipSync(readFileSync(new URL("./fixtures/ndw-sites.xml", import.meta.url)));
const now = "2026-11-19T14:32:00Z";
// Several batches of measurements on the same road. The time identifies each one in
// the flow list, the first and last disagree on what to write for the shared edge.
const times = Array.from({ length: 2050 }, (_, i) => new Date(Date.parse(now) - i).toISOString());
const timesFeed = gzipSync(
  `<data>${times
    .map(
      (time, i) => `<siteMeasurements>
        <measurementSiteReference id="PFR02_0050a"/>
        <measurementTimeDefault>${time}</measurementTimeDefault>
        <measuredValue><measuredValue>
          <basicData><travelTime><duration>${i ? 1000 : 2000}</duration></travelTime></basicData>
          <measuredValueExtension><measuredValueExtended><basicDataReferenceValue>
            <travelTimeData><travelTime><duration>500</duration></travelTime></travelTimeData>
          </basicDataReferenceValue></measuredValueExtended></measuredValueExtension>
        </measuredValue></measuredValue>
      </siteMeasurements>`,
    )
    .join("")}</data>`,
);
const edge = { id: 1, wayId: 2, lengthM: 500, speedKph: 80, beginShapeIndex: 0, endShapeIndex: 1 };
const match: MatchResult = {
  edges: [edge],
  shape: [
    [5.7, 53.2],
    [5.71, 53.2],
  ],
  lengthM: 500,
};

function setup() {
  stubFetch((url) => new Response(url.endsWith("measurement_current.xml.gz") ? sites : timesFeed));
  const { ctx, graph } = pollContext(now);
  return { ctx, graph, poll: () => createNdwTravelTimeSource().poll(ctx) };
}

afterEach(() => vi.unstubAllGlobals());

it("lets I/O through during a cached poll without reordering overlapping measurements", async () => {
  const { ctx, poll } = setup();
  const packed = packMatch(match);
  if (!packed) throw Error("expected a packed match");
  let hits = 0;
  let atFirstTurn = 0;
  ctx.matcher.cached = (_, decode) => {
    if (++hits === 1) setImmediate(() => (atFirstTurn = hits));
    return decode ? decode(packed) : match;
  };
  const snapshot = await poll();
  expect(atFirstTurn).toBeGreaterThan(0);
  expect(atFirstTurn).toBeLessThan(times.length);
  expect(snapshot.flow.map((s) => s.measuredAt)).toEqual(times);
  expect(snapshot.edgeSpeeds.get(1)?.speedKph).toBe(40);
});

it("doesn't let an outstanding miss finish ahead of the cached sites", async () => {
  const { ctx, poll } = setup();
  let first = true;
  ctx.matcher.cached = () => {
    if (!first) return match;
    first = false;
    return null;
  };
  ctx.matcher.match = () => nextTurn(match);
  const snapshot = await poll();
  expect(snapshot.flow.map((s) => s.measuredAt)).toEqual([...times.slice(1), times[0]]);
  expect(snapshot.edgeSpeeds.get(1)?.speedKph).toBe(20);
});

it("still splits a road whose edges reach both ends of the shape but leave a gap", async () => {
  const { ctx, poll } = setup();
  const gapped: MatchResult = {
    ...match,
    shape: [...match.shape, [5.72, 53.2], [5.73, 53.2]],
    edges: [edge, { ...edge, id: 2, beginShapeIndex: 2, endShapeIndex: 3 }],
  };
  const packed = packMatch(gapped);
  if (!packed) throw Error("expected a packed match");
  let hits = 0;
  ctx.matcher.cached = (_, decode) => {
    if (++hits > 1) return undefined;
    return decode ? decode(packed) : gapped;
  };
  const snapshot = await poll();
  expect(snapshot.flow.map((s) => Array.from(s.coords))).toEqual([
    [5.7, 53.2, 5.71, 53.2],
    [5.72, 53.2, 5.73, 53.2],
  ]);
});

it("abandons the snapshot if the graph is replaced during a yield", async () => {
  const { ctx, graph, poll } = setup();
  let hits = 0;
  ctx.matcher.cached = () => {
    if (++hits === 1) setImmediate(() => graph.abort());
    return match;
  };
  await expect(poll()).rejects.toMatchObject({ name: "AbortError" });
  expect(hits).toBeLessThan(times.length);
});

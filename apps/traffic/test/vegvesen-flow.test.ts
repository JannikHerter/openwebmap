import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createVegvesenFlowSource,
  parseVegvesenTimes,
  vegvesenSnapshot,
} from "../src/sources/vegvesen-flow.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const json = JSON.parse(
  readFileSync(new URL("./fixtures/vegvesen-times.json", import.meta.url), "utf8"),
);
const now = Date.parse("2026-12-27T09:16Z");
const times = parseVegvesenTimes(json, now);
afterEach(() => vi.unstubAllGlobals());

describe("Vegvesen travel times", () => {
  it("uses the directed reference and seconds, rejecting missing, contradictory or stale reports", () => {
    expect(times.map((t) => t.id)).toEqual(["100275", "100289", "100290"]);
    expect(times[0]).toMatchObject({
      actual: 240,
      expected: 120,
      at: Date.parse("2026-12-27T09:15:15Z"),
    });
    expect(parseVegvesenTimes(json, now - 60000)).toEqual([]);
    expect(parseVegvesenTimes(json, now + 600000)).toEqual([]);
    for (const change of [
      { MISSING_DATA: "1" },
      { ACTUAL_TIME: 0 },
      { TRAFFIC_STATUS_VALUE: "unknown" },
      { TRAFFIC_STATUS_VALUE: "freeFlow" },
      { DELAYED_TIME: 40 },
    ]) {
      const feature = structuredClone(json.features[0]);
      Object.assign(feature.properties, change);
      expect(parseVegvesenTimes({ features: [feature] }, now)).toEqual([]);
    }
  });
  it("scales only interior edges by the delay, and skips a reversed or diverted match", async () => {
    const t = times[0];
    if (!t) throw new Error("Missing travel time");
    const edges = [1, 2, 3].map((id) => ({
      id,
      wayId: id,
      lengthM: t.lengthM / 3,
      speedKph: 80,
      beginShapeIndex: id - 1,
      endShapeIndex: id === 3 ? t.coords.length - 1 : id,
    }));
    const read = (shape = t.coords) =>
      vegvesenSnapshot([t], { match: async () => ({ edges, shape, lengthM: t.lengthM }) });
    const result = await read();
    expect(result.flow[0]?.level).toBe("slow");
    expect([...result.edgeSpeeds]).toEqual([
      [2, { origin: "vegvesen-flow:100275", speedKph: 40, freeFlowKph: 80 }],
    ]);
    expect((await read(t.coords.toReversed())).flow).toHaveLength(0);
    const detour = t.coords.slice();
    detour[1] = [10, 60];
    expect((await read(detour)).edgeSpeeds.size).toBe(0);
  });
  it("doesn't refresh a frozen journey simply because the publication advanced", async () => {
    const source = createVegvesenFlowSource();
    const { ctx, advance } = pollContext("2026-12-27T09:16Z");
    const sample = structuredClone(json);
    stubFetch(() => Response.json(sample));
    expect((await source.poll(ctx)).itemCount).toBe(2);
    advance(300000);
    for (const f of sample.features)
      f.properties.VALID_AT_TIME = f.properties.PUBLICATION_TIME = "2026-12-27T10:20:15+01:00";
    sample.features[0].properties.ACTUAL_TIME += 30;
    sample.features[0].properties.DELAYED_TIME += 30;
    expect((await source.poll(ctx)).unmatched).toEqual(["vegvesen-flow:100275"]);
    expect((await source.poll(ctx)).unmatched).toEqual(["vegvesen-flow:100275"]);
    advance(15 * 60000);
    for (const f of sample.features)
      f.properties.VALID_AT_TIME = f.properties.PUBLICATION_TIME = "2026-12-27T10:35:15+01:00";
    expect((await source.poll(ctx)).itemCount).toBe(0);
  });
});

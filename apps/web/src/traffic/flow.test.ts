import type { FlowShapesResponse, FlowSpeedsResponse } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { flowChange, joinFlow, needsNewShapes } from "./flow.ts";

const line = {
  type: "LineString" as const,
  coordinates: [[6, 50] as [number, number], [6.1, 50.1] as [number, number]],
};
const shapes: FlowShapesResponse = {
  type: "FeatureCollection",
  epoch: "e1",
  features: [1, 2, 3].map((id) => ({
    type: "Feature" as const,
    id,
    geometry: line,
    properties: { source: "ndw-speed" as const },
  })),
};
const speeds: FlowSpeedsResponse = {
  epoch: "e1",
  speeds: [
    [1, 95, 100, 0],
    [3, 20, 0, 3],
  ],
  measuredAt: { "ndw-speed": "2026-11-25T08:00:00Z" },
};

describe("joinFlow", () => {
  it("puts speeds on the shapes and leaves out shapes without one", () => {
    const data = joinFlow(shapes, speeds);
    expect(data.features.map((f) => [f.id, f.properties])).toEqual([
      [
        1,
        {
          source: "ndw-speed",
          speedKph: 95,
          freeFlowKph: 100,
          level: "free",
          measuredAt: "2026-11-25T08:00:00Z",
        },
      ],
      [3, { source: "ndw-speed", speedKph: 20, level: "jam", measuredAt: "2026-11-25T08:00:00Z" }],
    ]);
  });
  it("draws nothing when the ids come from another run of the service", () => {
    expect(joinFlow(shapes, { ...speeds, epoch: "e2" }).features).toEqual([]);
  });
});

describe("needsNewShapes", () => {
  it("asks for new shapes after a restart or when many segments are new", () => {
    expect(needsNewShapes(shapes, speeds)).toBe(false);
    expect(needsNewShapes(shapes, { ...speeds, epoch: "e2" })).toBe(true);
    const many = Array.from(
      { length: 30 },
      (_, i) => [100 + i, 50, 0, 2] as [number, number, number, number],
    );
    expect(needsNewShapes(shapes, { ...speeds, speeds: [...speeds.speeds, ...many] })).toBe(true);
  });
});

describe("flowChange", () => {
  const roads: FlowShapesResponse = {
    ...shapes,
    features: Array.from({ length: 20 }, (_, id) => ({
      type: "Feature",
      id,
      geometry: {
        type: "LineString",
        coordinates: Array.from({ length: 30 }, (_, j) => [6 + j * 0.001, 50 + id * 0.001]),
      },
      properties: { source: "ndw-speed" },
    })),
  };
  const full: FlowSpeedsResponse = {
    ...speeds,
    speeds: roads.features.map((_, i) => [i, 35, 40, 0]),
  };
  const before = joinFlow(roads, full);
  it("skips unchanged measurements and replaces new shapes even with matching ids", () => {
    expect(flowChange(before, joinFlow(roads, structuredClone(full)))).toBe("same");
    expect(flowChange(before, joinFlow(structuredClone(roads), full))).toBe("replace");
  });
  it("sends changed properties without the road geometry and keeps crossing order", () => {
    const after = joinFlow(roads, {
      ...full,
      speeds: [[0, 10, 40, 3], ...full.speeds.slice(1, -1)],
    });
    const diff = flowChange(before, after);
    if (typeof diff === "string") throw new Error(diff);
    expect(diff.remove).toEqual([19]);
    expect(diff.add).toEqual([]);
    expect(diff.update?.map((u) => u.id)).toEqual(after.features.map((f) => f.id));
    expect(diff.update?.[0]).toEqual({
      id: 0,
      addOrUpdateProperties: [
        { key: "speedKph", value: 10 },
        { key: "level", value: "jam" },
      ],
    });
    expect(diff.update?.every((u) => u.addOrUpdateProperties?.length && !u.newGeometry)).toBe(true);
    expect(flowChange(after, before)).toMatchObject({ add: [before.features[19]], remove: [] });
  });
  it("doesn't leave out timestamp changes or keep stale optional fields", () => {
    const after = joinFlow(roads, { ...full, measuredAt: { "ndw-speed": "2026-11-25T08:02:00Z" } });
    expect(flowChange(before, after)).toMatchObject({
      update: after.features.map((f) => ({
        id: f.id,
        addOrUpdateProperties: [{ key: "measuredAt", value: f.properties.measuredAt }],
      })),
    });
    expect(flowChange(before, joinFlow(roads, { ...full, measuredAt: {} }))).toBe("replace");
    expect(
      flowChange(
        before,
        joinFlow(roads, { ...full, speeds: [[0, 35, 0, 0], ...full.speeds.slice(1)] }),
      ),
    ).toBe("replace");
  });
  it("uses a full replacement for repeated ids or short lines", () => {
    const duplicate = { ...before, features: [...before.features, ...before.features.slice(-1)] };
    expect(flowChange(before, duplicate)).toBe("replace");
    expect(flowChange(duplicate, before)).toBe("replace");
    const short = joinFlow(shapes, speeds);
    expect(
      flowChange(
        short,
        joinFlow(shapes, {
          ...speeds,
          speeds: [
            [1, 50, 100, 0],
            [3, 20, 0, 3],
          ],
        }),
      ),
    ).toBe("replace");
  });
});

import type { FlowShapesResponse, FlowSpeedsResponse } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { joinFlow, needsNewShapes } from "./flow.ts";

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

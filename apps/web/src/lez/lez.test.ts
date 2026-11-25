import type { LezFeature } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { zonesOnRoute } from "./lez.ts";

const zone = (
  name: string,
  x0: number,
  props: Partial<LezFeature["properties"]> = {},
): LezFeature => ({
  type: "Feature",
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [x0, 0],
        [x0 + 1, 0],
        [x0 + 1, 1],
        [x0, 1],
        [x0, 0],
      ],
    ],
  },
  properties: { name, kind: "environmental", vehicles: "all", source: "osm", ...props },
});

const route: LngLat[] = Array.from({ length: 41 }, (_, i) => [i * 0.1, 0.5]);

describe("zonesOnRoute", () => {
  const zones = [
    zone("B", 2.2, { sticker: "green" }),
    zone("A", 0.2),
    zone("ZE", 3.2, { kind: "zero_emission", vehicles: "goods" }),
    zone("Later", 1.2, { validFrom: "2030-01-01" }),
    zone("Off route", 10),
  ];

  it("doesn't count motorway stretches through a German Umweltzone", () => {
    // points 20–36 (x 2.0–3.6) are motorway: zone B (x 2.2–3.2) only on the motorway
    const maneuvers = [
      { beginShapeIndex: 0, endShapeIndex: 20 },
      { beginShapeIndex: 20, endShapeIndex: 36, highway: true },
      { beginShapeIndex: 36, endShapeIndex: 40 },
    ];
    expect(zonesOnRoute(route, zones, "car", "2026-11-20", maneuvers).map((z) => z.name)).toEqual([
      "A",
    ]);
  });

  it("lists active zones on the route in route order for cars", () => {
    expect(zonesOnRoute(route, zones, "car", "2026-11-20").map((z) => z.name)).toEqual(["A", "B"]);
  });

  it("adds goods-vehicle zones for trucks and skips German sticker zones for motorcycles", () => {
    expect(zonesOnRoute(route, zones, "truck", "2026-11-20").map((z) => z.name)).toEqual([
      "A",
      "B",
      "ZE",
    ]);
    expect(zonesOnRoute(route, zones, "motorcycle", "2026-11-20").map((z) => z.name)).toEqual([
      "A",
    ]);
  });
});

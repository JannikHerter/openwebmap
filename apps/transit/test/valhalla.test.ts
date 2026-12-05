import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import { Valhalla } from "../src/valhalla.ts";

describe("stepsOn", () => {
  it("places a spot in the middle of each edge with steps, as { lat, lon }", async () => {
    // [lon, lat]: Cologne cathedral's steps, then a flat edge
    const shape = encodePolyline(
      [
        [6.958, 50.941],
        [6.96, 50.943],
        [6.962, 50.944],
      ],
      6,
    );
    const valhalla = new Valhalla({
      baseUrl: "http://valhalla",
      walkSpeed: 1.2,
      bikeSpeed: 4.2,
      fetch: async () =>
        Response.json({
          shape,
          edges: [
            { use: "steps", begin_shape_index: 0, end_shape_index: 1 },
            { use: "footway", begin_shape_index: 1, end_shape_index: 2 },
          ],
        }),
    });
    const spots = await valhalla.stepsOn("walk");
    expect(spots).toHaveLength(1);
    expect(spots?.[0]?.lat).toBeCloseTo(50.942, 6);
    expect(spots?.[0]?.lon).toBeCloseTo(6.959, 6);
  });
});

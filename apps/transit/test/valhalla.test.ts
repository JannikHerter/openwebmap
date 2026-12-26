import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import { Limiter, Valhalla } from "../src/valhalla.ts";

describe("Limiter", () => {
  it("never runs more than its maximum, whenever a call comes in", async () => {
    const limiter = new Limiter(1);
    let running = 0;
    let most = 0;
    let done = 0;
    const job = async () => {
      most = Math.max(most, ++running);
      await Promise.resolve();
      running--;
      done++;
    };
    const calls = [limiter.run(job), limiter.run(job)];
    // A new call at every step of the others: also between the end of one and the start of the next.
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      calls.push(limiter.run(job));
    }
    await Promise.all(calls);
    expect(most).toBe(1);
    expect(done).toBe(22);
  });

  it("gives the place of a failed call to the next, and is free again at the end", async () => {
    const limiter = new Limiter(1);
    const failed = limiter.run(() => Promise.reject(new Error("no answer")));
    const next = limiter.run(async () => "next");
    await expect(failed).rejects.toThrow("no answer");
    expect(await next).toBe("next");
    expect(await limiter.run(async () => "later")).toBe("later");
  });
});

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

describe("streetDistances", () => {
  it("measures to the street itself, not to a junction near by", async () => {
    let asked: { locations: Record<string, number>[] } | undefined;
    const valhalla = new Valhalla({
      baseUrl: "http://valhalla",
      walkSpeed: 1.2,
      bikeSpeed: 4.2,
      fetch: async (_url, init) => {
        asked = JSON.parse(String(init?.body));
        const edges = [{ correlated_lat: 50, correlated_lon: 7.001 }];
        return Response.json([{ edges }, { edges: null }]);
      },
    });
    const far = await valhalla.streetDistances([
      { lat: 50, lon: 7 },
      { lat: 51, lon: 7 },
    ]);
    expect(asked?.locations.map((l) => l.node_snap_tolerance)).toEqual([0, 0]);
    expect(far[0]).toBeCloseTo(71.55, 1);
    expect(far[1]).toBeUndefined();
  });
});

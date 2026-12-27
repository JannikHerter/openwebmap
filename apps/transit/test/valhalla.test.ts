import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import type { LatLon } from "../src/geo.ts";
import { type Costing, Limiter, Valhalla } from "../src/valhalla.ts";
import { type ExpansionGeoJson, expansionPbf, inPieces, starGeoJson } from "./fakes.ts";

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

describe("a walk from footways that are joined to nothing", () => {
  const east = (m: number): LatLon => ({ lat: 0, lon: m / 111_195 });
  const from = east(0);
  // a street of 60 m at the point, and one of 3 km that begins 200 m farther on, in pieces of 20 m
  const piece = inPieces(starGeoJson(from, [east(60)], 1.2), 20);
  const street = inPieces(starGeoJson(east(200), [east(3200)], 1.2), 20);
  const both: ExpansionGeoJson = {
    features: [
      ...piece.features,
      ...street.features.map((f) => ({
        ...f,
        properties: {
          ...f.properties,
          edge_id: f.properties.edge_id + 1000,
          pred_edge_id:
            f.properties.pred_edge_id < 1000
              ? f.properties.pred_edge_id + 1000
              : f.properties.pred_edge_id,
        },
      })),
    ],
  };

  async function tree(answers: (ExpansionGeoJson | undefined)[], costing: Costing = "pedestrian") {
    const asked: Record<string, unknown>[] = [];
    const valhalla = new Valhalla({
      baseUrl: "http://valhalla",
      walkSpeed: 1.2,
      bikeSpeed: 4.2,
      fetch: async (_url, init) => {
        asked.push(JSON.parse(String(init?.body)).locations[0]);
        const answer = answers[asked.length - 1];
        return answer ? new Response(expansionPbf(answer)) : new Response("{}", { status: 400 });
      },
    });
    return { tree: await valhalla.expansion(from, costing, 900, false, undefined, [false]), asked };
  }

  it("goes on to the nearest street that is, and takes the time to get there", async () => {
    const { tree: t, asked } = await tree([piece, both]);
    expect(asked).toEqual([
      { ...from },
      {
        ...from,
        minimum_reachability: 100,
        search_cutoff: 300,
        search_filter: { exclude_ferry: true },
      },
    ]);
    // 200 m to the street, and along it: on its first edge and on a later one
    for (const m of [210, 500]) {
      const reach = t?.snap(0, east(m).lon);
      expect(reach?.distM).toBeGreaterThan(m - 3);
      expect(reach?.distM).toBeLessThan(m + 3);
      expect(Math.abs((reach?.timeS ?? 0) - m / 1.2)).toBeLessThan(5);
    }
    // the piece itself is as near as before
    expect(Math.abs((t?.snap(0, east(50).lon)?.timeS ?? 0) - 50 / 1.2)).toBeLessThan(3);
  });

  it("stays on a small island", async () => {
    for (const second of [piece, undefined]) {
      const { tree: t, asked } = await tree([piece, second]);
      expect(asked).toHaveLength(2);
      expect(t?.n).toBe(piece.features.length);
    }
  });

  it("asks once where enough is reached, and for a ride", async () => {
    expect((await tree([street])).asked).toHaveLength(1);
    expect((await tree([piece], "bicycle")).asked).toEqual([{ ...from }]);
  });
});

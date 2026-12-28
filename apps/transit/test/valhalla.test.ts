import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import type { LatLon } from "../src/geo.ts";
import type { ExpansionTree } from "../src/tree.ts";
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
  /** A street between two points of the parallel, walked from `a`, in pieces of 20 m. */
  const street = (a: number, b: number, id: number): ExpansionGeoJson => ({
    features: inPieces(starGeoJson(east(a), [east(b)], 1.2), 20).features.map((f) => {
      const { edge_id, pred_edge_id } = f.properties;
      const pred = pred_edge_id < 1000 ? pred_edge_id + id : pred_edge_id;
      return { ...f, properties: { ...f.properties, edge_id: edge_id + id, pred_edge_id: pred } };
    }),
  });
  const both = (a: ExpansionGeoJson, b: ExpansionGeoJson) => ({
    features: [...b.features, ...a.features],
  });
  const piece = street(0, 60, 0);
  const joined = street(200, 3200, 1000);

  async function tree(
    answers: (ExpansionGeoJson | number)[],
    {
      costing = "pedestrian" as Costing,
      reverse = false,
      signal = undefined as AbortSignal | undefined,
    } = {},
  ) {
    const asked: Record<string, unknown>[] = [];
    const valhalla = new Valhalla({
      baseUrl: "http://valhalla",
      walkSpeed: 1.2,
      bikeSpeed: 4.2,
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        asked.push(body.locations[0]);
        expect(body.reverse).toBe(reverse);
        const answer = answers[asked.length - 1] as ExpansionGeoJson | number;
        return typeof answer === "number"
          ? new Response("{}", { status: answer })
          : new Response(expansionPbf(answer));
      },
    });
    const t = await valhalla.expansion(from, costing, 900, reverse, signal, [false]);
    if (!t) throw new Error("no tree");
    return { tree: t, asked };
  }
  /** Metres and seconds to a point `m` east. */
  const walk = (t: ExpansionTree, m: number) => {
    const reach = t.snap(0, east(m).lon);
    if (!reach) throw new Error(`nothing at ${m} m`);
    return { m: reach.distM, s: reach.timeS };
  };

  it("goes on to the nearest street that is, and counts the way there", async () => {
    for (const reverse of [false, true]) {
      const { tree: t, asked } = await tree([piece, both(piece, joined)], { reverse });
      expect(asked).toEqual([
        { ...from },
        {
          ...from,
          minimum_reachability: 100,
          search_cutoff: 300,
          search_filter: { exclude_ferry: true },
        },
      ]);
      // on the street's first piece and on a later one
      for (const m of [210, 500]) {
        expect(Math.abs(walk(t, m).m - m)).toBeLessThan(3);
        expect(Math.abs(walk(t, m).s - m / 1.2)).toBeLessThan(3);
      }
      const reach = t.snap(0, east(500).lon);
      const path = reach ? t.path(reach, east(500)) : [];
      expect(path.at(reverse ? -1 : 0)).toEqual([0, 0]);
      expect(path.at(reverse ? 0 : -1)).toEqual([0, east(500).lon]);
    }
  });

  it("counts all of it where the piece is far from the point too", async () => {
    const west = street(-150, -210, 0);
    const { tree: t } = await tree([west, both(west, street(155, 3000, 1000))]);
    expect(Math.abs(walk(t, 156).m - 156)).toBeLessThan(3);
  });

  it("keeps every walk that was there, also to a stop beside the new street", async () => {
    const { tree: before } = await tree([piece, 400]);
    // the new street passes the stop at 120 m, a long way round
    const { tree: after } = await tree([piece, both(piece, street(250, 100, 1000))]);
    for (const m of [10, 50, 90, 120]) expect(walk(after, m)).toEqual(walk(before, m));
  });

  it("stays on a small island, and as it was when the second answer fails", async () => {
    for (const second of [piece, 400, 503]) {
      const { tree: t, asked } = await tree([piece, second]);
      expect(asked).toHaveLength(2);
      expect(t.n).toBe(piece.features.length);
    }
  });

  it("asks once where enough is reached, and for a ride", async () => {
    expect((await tree([joined])).asked).toHaveLength(1);
    expect((await tree([piece], { costing: "bicycle" })).asked).toEqual([{ ...from }]);
  });
});

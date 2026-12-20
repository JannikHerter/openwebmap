import { afterEach, describe, expect, it, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { fetchRouteDetails, laneIcon } from "./routeDetails.ts";
import { fetchLiveTimeS } from "./routeTraffic.ts";
import { DEFAULT_ROUTE_OPTIONS } from "./valhalla.ts";

describe("lane requests", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks for just lanes on the OSRM trace and its retry, never on a speed or live time request", async () => {
    const calls: Array<[string, string, string | null]> = [];
    const shape: LngLat[] = [
      [7, 50],
      [7, 50.001],
    ];
    const lanes = [
      { indications: ["left"], valid: false },
      { indications: ["straight", "right"], valid: true, valid_indication: "right" },
    ];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push([path, body.shape_match, new Headers(init.headers).get("prefer")]);
      if (path.endsWith("trace_attributes")) return Response.json({ edges: [] });
      if (!body.format) return Response.json({ trip: { summary: { time: 37 } } });
      if (body.shape_match === "walk_or_snap")
        return Response.json({ error_code: 443 }, { status: 400 });
      const steps = [{ intersections: [{ location: shape[1], lanes }] }];
      return Response.json({ code: "Ok", matchings: [{ legs: [{ steps }] }] });
    });
    const details = await fetchRouteDetails({
      shape,
      costing: "auto",
      maneuvers: [
        {
          type: 10,
          instruction: "",
          streetNames: [],
          lengthM: 0,
          timeS: 0,
          beginShapeIndex: 1,
          endShapeIndex: 1,
        },
      ],
    });
    expect(details.lanes.get(0)?.map(laneIcon)).toEqual(["arrow-left", "arrow-right"]);
    expect(await fetchLiveTimeS(shape, "auto", DEFAULT_ROUTE_OPTIONS, [])).toBe(37);
    expect(calls.filter(([path]) => path.endsWith("trace_route"))).toEqual([
      ["/api/route/trace_route", "walk_or_snap", "owm-lanes"],
      ["/api/route/trace_route", "map_snap", "owm-lanes"],
      ["/api/route/trace_route", "walk_or_snap", null],
    ]);
    expect(calls.filter(([path]) => path.endsWith("trace_attributes"))).toEqual([
      ["/api/route/trace_attributes", "walk_or_snap", null],
    ]);
  });
});

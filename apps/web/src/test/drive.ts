import { encodePolyline } from "@openwebmap/shared/polyline";
import { onTestFinished, vi } from "vitest";
import recorded from "../directions/fixtures/alternatives-geisingen-reutlingen.json" with {
  type: "json",
};
import { later, type Routes } from "./app.tsx";

/**
 * A recorded drive (Geisingen → Reutlingen, 40 min) for the app tests about routes and
 * navigation: Valhalla's answers without a Valhalla.
 */
export const START: [number, number] = [9.402225, 48.234986];
export const DRIVE =
  "/?dir=9.402225,48.234986;9.211414,48.491951&names=Geisingen|Reutlingen&mode=auto";
/** The same from the device's position, once Start is "Your location": navigation can begin. */
export const DRIVE_FROM_HERE = "/?dir=;9.211414,48.491951&names=|Reutlingen&mode=auto";
export { recorded };

/** What the app sends to a routing endpoint, parsed. */
// biome-ignore lint/suspicious/noExplicitAny: Valhalla's request, as the test reads it
export const bodyOf = (request: Request): Promise<any> => request.clone().json();

/** Every question a drive raises, answered. A test's own go after it: `{ ...driveRoutes, … }`. */
export const driveRoutes: Routes = {
  "/api/route/route": async (request) => {
    const body = await bodyOf(request);
    // the comparison without live traffic, and the search around closures: nothing better
    if (body.exclude_locations) return Response.json({ error_code: 442 }, { status: 400 });
    return { trip: recorded.trip };
  },
  "/api/route/trace_route": { matchings: [] },
  "/api/route/trace_attributes": { edges: [{ length: 38, road_class: "primary" }] },
  "/api/transit/v6/plan": { itineraries: [], direct: [] },
  "/api/traffic/v1/events/along": { type: "FeatureCollection", features: [] },
  "/api/traffic/v1/events": { type: "FeatureCollection", features: [] },
  "/api/traffic/v1/sources": { sources: [] },
};

/** A pin's name as the geocoder answers it, for the place it was asked about. */
export const named = (name: string, at: URL) => ({
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { name },
      geometry: {
        type: "Point",
        coordinates: ["lon", "lat"].map((k) => Number(at.searchParams.get(k))),
      },
    },
  ],
});

/**
 * The drive with a record of what the router was asked, in order: "main" is the drive itself,
 * a costing the time of another tab, the rest its details. What a route shows late (the
 * walking time, the "via" label, lanes) comes only after `extras.resolve()`.
 */
export function recordDrive({ baseline }: { baseline?: string } = {}) {
  const asked: string[] = [];
  /** Longitudes the drives start from. */
  const starts: number[] = [];
  const extras = later<void>();
  const router = { bikeOffline: false, reroute: undefined as Promise<void> | undefined };
  const count = (kind: string) => asked.filter((k) => k === kind).length;
  const routes: Routes = {
    ...driveRoutes,
    "/api/transit/v6/plan": () => {
      asked.push("transit");
      return { itineraries: [], direct: [] };
    },
    "/api/traffic/v1/events/along": () => {
      asked.push("reports");
      return { type: "FeatureCollection", features: [] };
    },
    "/api/route/route": async (request) => {
      const body = await bodyOf(request);
      if (body.exclude_locations) return Response.json({ error_code: 442 }, { status: 400 });
      const { costing } = body;
      // the Bike tab's time comes with its alternatives too
      const main = body.alternates && costing === "auto";
      asked.push(main ? "main" : costing);
      if (main && starts.push(body.locations[0].lon) > 1) await router.reroute;
      if (costing === "bicycle" && router.bikeOffline) return new Response("", { status: 503 });
      if (costing === "pedestrian") await extras.promise;
      if (costing !== "auto") return { trip: { legs: [], summary: { time: 600 } } };
      const { trip } = recorded;
      return baseline && !main
        ? { trip: { ...trip, legs: [{ ...trip.legs[0], shape: baseline }] } }
        : { trip };
    },
    "/api/route/trace_route": async () => {
      asked.push("lanes");
      if (starts.length > 1) return { matchings: [] };
      await extras.promise;
      const intersection = {
        location: [9.40294, 48.234266], // the first turn, onto Im Brünnle
        lanes: [
          { indications: ["left"], valid: false },
          { indications: ["right"], valid: true },
        ],
      };
      return { matchings: [{ legs: [{ steps: [{ intersections: [intersection] }] }] }] };
    },
    "/api/route/trace_attributes": async (request) => {
      const wanted: string[] = (await bodyOf(request)).filters.attributes;
      if (wanted.includes("edge.speed_limit")) {
        asked.push("limits");
        return { edges: [{ speed_limit: starts.length > 1 ? 30 : 75, length: 38 }] };
      }
      if (wanted.includes("edge.names")) {
        await extras.promise;
        return { edges: [{ names: ["B 777"], length: 38 }] };
      }
      asked.push(wanted.includes("edge.speeds_non_faded") ? "traffic" : "breakdown");
      return { edges: [{ length: 38, road_class: "primary" }] };
    },
  };
  return { asked, count, starts, extras, router, routes };
}

/** A route the comparison without live traffic takes: the drive's closures are then checked. */
export const OTHER_WAY = encodePolyline(
  [
    [9.402225, 48.234986],
    [9.26, 48.31],
    [9.211414, 48.491951],
  ],
  6,
);

/** From now on the rules shared with the Android app fail. */
export async function breakRules(rule: "moved" | "route" = "moved") {
  const { Drive } = await import("../nav/drive.ts");
  const failed = vi.spyOn(Drive.prototype, rule).mockImplementation(() => {
    throw new Error("unreachable");
  });
  const told = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => void [failed, told].map((spy) => spy.mockRestore()));
  return failed;
}

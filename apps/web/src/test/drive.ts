import recorded from "../directions/fixtures/alternatives-geisingen-reutlingen.json" with {
  type: "json",
};
import type { Routes } from "./app.tsx";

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

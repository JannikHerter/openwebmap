import { encodePolyline } from "@openwebmap/shared/polyline";
import { ceilMinutes } from "./access.ts";
import { TtlCache } from "./cache.ts";
import { type LatLon, nearDistanceM, swapLatLon } from "./geo.ts";
import type { PlanOffset } from "./motis.ts";
import { type AccessSide, type PlanDeps, raceAbort } from "./plan.ts";

/** One nearby search in our own OSM index. A rack nearby is a hint, not a reservation. */
export async function bikeParkingNear(base: string, from: LatLon): Promise<LatLon[]> {
  const url = new URL("/reverse", base);
  url.search = new URLSearchParams({
    lat: String(from.lat),
    lon: String(from.lon),
    radius: "4",
    limit: "100",
    osm_tag: "amenity:bicycle_parking",
  }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(500) });
  if (!response.ok) return [];
  const { features } = (await response.json()) as {
    features: {
      geometry: { coordinates: [number, number] };
      properties: { osm_value?: string; extra?: { access?: string } };
    }[];
  };
  return features.flatMap(({ properties, geometry }) => {
    const [lon, lat] = geometry.coordinates;
    const access = properties.extra?.access;
    return properties.osm_value === "bicycle_parking" &&
      (!access || ["public", "yes", "permissive"].includes(access))
      ? [{ lat, lon }]
      : [];
  });
}

const RIDE_S = 12 * 60;

/** A single tree for all stops. Only the rides MOTIS chose need a geometry. */
async function rides(
  { motis, valhalla, bikeParking }: PlanDeps,
  from: LatLon,
  maxS: number,
): Promise<AccessSide | undefined> {
  const rideS = Math.min(RIDE_S, maxS - 180);
  if (rideS <= 0) return;
  const [tree, stops, parking] = await Promise.all([
    valhalla.expansion(from, "bicycle", rideS),
    motis.stopsNear(from, valhalla.bikeSpeed * rideS),
    bikeParking?.(from).catch(() => []) ?? [],
  ]);
  if (!tree) return;
  const offsets: PlanOffset[] = [];
  for (const stop of stops) {
    const reach = tree.snap(stop.lat, stop.lon);
    if (!reach || reach.timeS > rideS) continue;
    // Lock up and walk onto the platform. Allow two more minutes to find a spot
    // where we don't know one. Never claim that a particular rack is available.
    const parkS = parking.some((p) => nearDistanceM(stop, p) <= 150) ? 180 : 300;
    const duration = ceilMinutes(reach.timeS) + parkS;
    if (duration <= maxS) offsets.push({ stopId: stop.stopId, duration, mode: "BIKE" });
  }
  return {
    offsets,
    legsFor(leg) {
      if (leg.mode !== "BIKE") return;
      // As for walks, a parent station's offset can come back as one of its platforms.
      const reach = tree.snap(leg.to.lat, leg.to.lon);
      if (!reach) return [leg];
      const shape = tree.path(reach, leg.to);
      return [
        {
          ...leg,
          distance: Math.round(reach.distM),
          legGeometry: {
            points: encodePolyline(shape.map(swapLatLon), 6),
            precision: 6,
            length: shape.length,
          },
        },
      ];
    },
  };
}

// A cancelled preview can hand its work to the full plan. These trees are larger
// than walks, so keep just two and never start a queue of abandoned searches.
const recent = new TtlCache<Promise<AccessSide | undefined>>(2, 60_000);
let running = 0;

export async function bikeAccess(deps: PlanDeps, from: LatLon, maxS: number, signal?: AbortSignal) {
  const key = `${from.lat},${from.lon},${maxS}`;
  let job = recent.get(key);
  if (!job) {
    if (running >= 2) return;
    running++;
    job = rides(deps, from, maxS)
      .catch(() => {
        recent.delete(key);
        return undefined;
      })
      .finally(() => {
        running--;
      });
    recent.set(key, job);
  }
  return signal ? raceAbort(job, signal) : job;
}

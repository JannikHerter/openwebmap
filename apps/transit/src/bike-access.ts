import { readFile } from "node:fs/promises";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { ceilMinutes } from "./access.ts";
import { TtlCache } from "./cache.ts";
import { type LatLon, METRES_PER_DEG_LAT, nearDistanceM, swapLatLon } from "./geo.ts";
import type { PlanOffset } from "./motis.ts";
import { type AccessSide, type PlanDeps, raceAbort } from "./plan.ts";

/** Sorted by latitude in transit-carparks.py. Eight bytes per rack, no JS object per point. */
export async function loadBikeParking(path: string) {
  try {
    const data = await readFile(path);
    if (data.length !== 4 + 8 * data.readUInt32LE())
      throw new Error("Incomplete bike parking file");
    return data.subarray(4);
  } catch (e) {
    console.error("Bike parking unavailable:", e instanceof Error ? e.message : e);
    return undefined;
  }
}

function hasParking(data: Buffer | undefined, stop: LatLon) {
  if (!data) return false;
  const delta = 150 / METRES_PER_DEG_LAT;
  let lo = 0;
  let hi = data.length / 8;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (data.readFloatLE(mid * 8) < stop.lat - delta) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo * 8; i < data.length; i += 8) {
    const lat = data.readFloatLE(i);
    if (lat > stop.lat + delta) break;
    if (nearDistanceM(stop, { lat, lon: data.readFloatLE(i + 4) }) <= 150) return true;
  }
  return false;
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
  const [tree, stops] = await Promise.all([
    valhalla.expansion(from, "bicycle", rideS),
    motis.stopsNear(from, valhalla.bikeSpeed * rideS),
  ]);
  if (!tree) return;
  const offsets: PlanOffset[] = [];
  for (const stop of stops) {
    const reach = tree.snap(stop.lat, stop.lon);
    if (!reach || reach.timeS > rideS) continue;
    // Lock up and walk onto the platform. Allow two more minutes to find a spot
    // where we don't know one. Never claim that a particular rack is available.
    const parkS = hasParking(bikeParking, stop) ? 180 : 300;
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
      .catch((e) => {
        console.error("Bike access failed, planning on foot:", e instanceof Error ? e.message : e);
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

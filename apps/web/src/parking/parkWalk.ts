import type { ParkingSite } from "@openwebmap/shared";
import { weekHour } from "@openwebmap/shared/week";
import { timeTo } from "../directions/detours.ts";
import { type Route, type RouteOptions, travelTimes } from "../directions/valhalla.ts";
import { cumulative, distanceM, type LngLat, pointAlong } from "../lib/geo.ts";
import { loadZones, zoneAt } from "../lib/zone.ts";
import { nearbyBox } from "../place/nearbyFeed.ts";
import { placeNow } from "../place/openingHours.ts";
import { nextChange, openAt, simpleSchedule } from "../place/simpleHours.ts";
import { nearbyPlaces, type Place } from "../search/photon.ts";
import { assignSites, fetchParking, fetchTypical, sameCarPark } from "./parking.ts";

export interface Approach {
  from: LngLat;
  beforeS: number;
  departAt?: number | undefined;
  arriveBy?: number | undefined;
}

/** Keep the chosen drive up to its last 5 km, never leaving it before a stop.
 * A matrix across Europe would be expensive and can exceed the router's limit. */
export function approach(
  route: Pick<Route, "shape" | "maneuvers" | "departAt">,
  stayS: number,
  arriveBy?: number,
): Approach {
  const cum = cumulative(route.shape);
  const lastStop = route.maneuvers.findLast((m) => m.stop !== undefined);
  const at = Math.max(cum[lastStop?.beginShapeIndex ?? 0] ?? 0, (cum.at(-1) ?? 0) - 5000);
  return {
    from: pointAlong(route.shape, cum, at).point,
    beforeS: stayS + timeTo(route, cum, at),
    departAt: route.departAt,
    arriveBy,
  };
}

interface Candidate {
  place: Place;
  site: ParkingSite | undefined;
  height: number | undefined;
}
export interface ParkWalk extends Candidate {
  driveS: number;
  walkS: number;
  at: number;
  usual?: number;
}

const publicAccess = new Set(["yes", "public", "permissive"]);

// The length of a visit isn't known. Don't propose a time-limited, reserved or
// conditional site. A name or an operator count alone doesn't establish public access.
export function candidates(places: Place[], sites: ParkingSite[], planned: boolean): Candidate[] {
  const matches = assignSites(places, sites);
  const out: Candidate[] = [];
  for (const place of places) {
    const tags = place.tags ?? {};
    const site = matches.get(place.id);
    if (
      place.category !== "amenity=parking" ||
      !publicAccess.has(tags.access ?? "") ||
      ["vehicle", "motor_vehicle", "motorcar", "foot"].some(
        (k) => tags[k] && !publicAccess.has(tags[k]),
      ) ||
      ["access", "vehicle", "motor_vehicle", "motorcar", "foot", "maxheight", "maxstay"].some(
        (k) => tags[`${k}:conditional`],
      ) ||
      (tags.maxstay && tags.maxstay !== "no" && tags.maxstay !== "unlimited") ||
      tags.parking_space ||
      (tags.park_ride && tags.park_ride !== "no") ||
      (tags.parking &&
        !["surface", "underground", "multi-storey", "rooftop"].includes(tags.parking)) ||
      /kiss\W*(and|und|n|&|\+)?\W*ride/i.test(place.name) ||
      // A current closure needs positive evidence of opening at the planned hour below.
      (site?.open === false && !(planned && tags.opening_hours)) ||
      (!planned && (site?.full || site?.free === 0))
    )
      continue;
    const heights = [tags.maxheight, tags["maxheight:physical"]].flatMap((h) =>
      h && h !== "none"
        ? [Number(/^(\d+(?:[.,]\d+)?)\s*m?$/.exec(h.trim())?.[1]?.replace(",", "."))]
        : [],
    );
    if (site?.maxHeightM !== undefined) heights.push(site.maxHeightM);
    const height = heights.length ? Math.min(...heights) : undefined;
    if (height !== undefined && !(height >= 2)) continue;
    if (
      out.some(
        (p) =>
          sameCarPark(p.place.name, place.name) && distanceM(p.place.lngLat, place.lngLat) < 120,
      )
    )
      continue;
    out.push({ place, site, height });
    if (out.length === 8) break;
  }
  return out;
}

export function rankParking(
  parks: Candidate[],
  trip: Approach,
  drives: (number | null)[],
  walks: (number | null)[],
  now: number,
): ParkWalk[] {
  return parks
    .flatMap((park, i) => {
      const drive = drives[i],
        walkS = walks[i];
      if (drive == null || !(drive >= 0) || walkS == null || !(walkS >= 0 && walkS <= 1200))
        return [];
      const driveS = trip.beforeS + drive;
      const at =
        trip.arriveBy === undefined
          ? (trip.departAt ?? now) + driveS * 1000
          : trip.arriveBy - walkS * 1000;
      const hours = park.place.tags?.opening_hours;
      if (hours) {
        const week = simpleSchedule(hours);
        const zone = zoneAt(park.place.lngLat);
        const local = placeNow(at, zone);
        if (!week || !openAt(week, local)) return [];
        // The schedule fails to explain a reported closure (works, for example).
        if (park.site?.open === false && openAt(week, placeNow(now, zone))) return [];
        const closes = nextChange(week, local);
        if (closes && +closes - +local <= 2 * walkS * 1000) return [];
      }
      return [{ ...park, driveS, walkS, at }];
    })
    .sort((a, b) => a.driveS + a.walkS - b.driveS - b.walkS)
    .slice(0, 4);
}

export async function parkWalk(
  trip: Approach,
  to: LngLat,
  options: RouteOptions,
  signal: AbortSignal,
) {
  const places = await nearbyPlaces(to, ["amenity:parking"], { signal });
  if (!places.length) return [];
  const { sites } = await fetchParking(nearbyBox(to, 1), signal).catch(() => ({ sites: [] }));
  const parks = candidates(
    places,
    sites,
    trip.departAt !== undefined || trip.arriveBy !== undefined,
  );
  if (!parks.length) return [];
  const points = parks.map((p) => p.place.lngLat);
  const [drive, walk] = await Promise.all([
    travelTimes([trip.from], points, "auto", options, trip.departAt === undefined, signal),
    travelTimes(points, [to], "pedestrian", options, false, signal),
    loadZones(points),
  ]);
  const ranked = rankParking(
    parks,
    trip,
    drive[0] ?? [],
    walk.map((row) => row[0] ?? null),
    Date.now(),
  );
  await Promise.all(
    ranked.map(async (p) => {
      if (!p.site) return;
      const typical = await fetchTypical(p.site.id, signal).catch(() => undefined);
      const { day, hour } = weekHour(p.at, zoneAt(p.site.lngLat));
      const usual = typical?.week[day]?.[hour];
      if (usual != null) p.usual = usual;
    }),
  );
  return ranked;
}

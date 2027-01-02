// Some feeds have a freshly generated station_status even when a station last
// reported weeks ago. Require individual reports where the operator supplies them.
import type { MotisItinerary } from "../motis.ts";
import type { FeedConfig } from "./types.ts";

export function bikeSettings(o: Record<string, unknown>): FeedConfig["bikes"] {
  if (
    typeof o.systemId !== "string" ||
    !o.systemId ||
    typeof o.name !== "string" ||
    !o.name ||
    (o.docks !== true && o.dublinRacks !== true)
  )
    throw new Error("feed list: incomplete bike system");
  const bikes: NonNullable<FeedConfig["bikes"]> = {
    systemId: o.systemId,
    name: o.name,
    dublinRacks: o.dublinRacks === true,
    freeBikes: o.freeBikes === true,
  };
  if (o.opensAt !== undefined) {
    if (
      typeof o.opensAt !== "number" ||
      !Number.isInteger(o.opensAt) ||
      o.opensAt < 1 ||
      o.opensAt > 23 ||
      typeof o.closesAt !== "number" ||
      !Number.isInteger(o.closesAt) ||
      o.closesAt < 0 ||
      o.closesAt >= o.opensAt ||
      typeof o.timeZone !== "string"
    )
      throw new Error("feed list: invalid opening hours");
    bikes.hours = { from: o.opensAt, until: o.closesAt, timeZone: o.timeZone };
  }
  return bikes;
}

/** Check the actual rental leg, which can be hours after the plan's departure. */
export function withinServiceHours(feeds: FeedConfig[]) {
  const hours = new Map<string, (start: number, end: number) => boolean>();
  for (const f of feeds) {
    const opens = f.bikes?.hours;
    if (!opens) continue;
    const clock = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      hourCycle: "h23",
      timeZone: opens.timeZone,
    });
    const inside = (t: number) => {
      const hour = Number(clock.format(t));
      return hour >= opens.from || hour < opens.until;
    };
    hours.set(
      f.id,
      (start, end) =>
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        end >= start &&
        // Verona Bike also limits a rental to two hours.
        end - start <= 2 * 3600_000 &&
        inside(start) &&
        inside(end),
    );
  }
  return (trip: MotisItinerary) =>
    trip.legs.every((leg) => {
      const open = leg.rental && hours.get(String(leg.rental.providerId));
      return !open || open(Date.parse(leg.startTime), Date.parse(leg.endTime));
    });
}

// The GBFS station files for these fleets are empty. This is a fixed, public
// resource, never an address taken from the operator's response.
export const DUBLIN_RACKS =
  "https://data.smartdublin.ie/dataset/eb3c5fcb-5df4-4993-bf3a-c07afea32397/resource/904ebbb4-a6a1-4169-9b8d-c76f3a02e36f/download/public-cycle-parking-dcc.geojson";

export function dublinStations(root: unknown) {
  const features = (root as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) throw new Error("missing public cycle stands");
  const seen = new Set<string>();
  const stations = [];
  for (const f of features) {
    const p = f?.properties;
    const g = f?.geometry;
    if (
      p?.stand_type !== "Sheffield Stand" ||
      p.stands_known !== "Y" ||
      !(Number(p.no_stands) > 0) ||
      p.review ||
      typeof p.location !== "string" ||
      !p.location.trim() ||
      g?.type !== "Point" ||
      !Array.isArray(g.coordinates)
    )
      continue;
    const [lon, lat] = g.coordinates;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const id = `rack-${lat}-${lon}`;
    if (seen.has(id)) continue;
    seen.add(id);
    stations.push({ station_id: id, lat, lon, name: p.location, is_virtual_station: true });
  }
  return { ttl: 86400, data: { stations } };
}

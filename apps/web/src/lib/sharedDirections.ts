import type { TravelMode } from "../directions/valhalla.ts";
import type { Place } from "../search/photon.ts";
import { MAX_TRANSIT_STOPS } from "../transit/motis.ts";

/** Names still need a choice. A missing origin offers the browser's location. */
export interface SharedDirections {
  stops: (Place | string | null)[];
  mode: TravelMode;
}

export type TripImport = SharedDirections | "unsupported";

// Includes /maps/dir/A/B/@lat,lon,14z, which has no documented fields: "unsupported", where the
// map centre it ends with would otherwise pass for the shared spot.
const DIRECTIONS =
  /^https?:\/\/(?:(?:www|maps)\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?\/maps\/dir(?:[/?#]|$)/i;

/** Only explicit directions fields. Never follow a link or silently drop a stop. */
export function sharedDirections(link: string): TripImport | undefined {
  if (!DIRECTIONS.test(link)) return undefined;
  const params = new URL(link).searchParams;
  const modes = new Map<string, TravelMode>([
    ["walking", "pedestrian"],
    ["driving", "auto"],
    ["bicycling", "bicycle"],
    ["transit", "transit"],
  ]);
  const mode = modes.get(params.get("travelmode") ?? "driving");
  const via = params.get("waypoints")?.split("|") ?? [];
  const destination = params.get("destination");
  if (!mode || !destination || via.length > (mode === "transit" ? MAX_TRANSIT_STOPS : 8))
    return "unsupported";
  const stops: SharedDirections["stops"] = [];
  for (const raw of [params.get("origin"), ...via, destination]) {
    if (raw === null) {
      stops.push(null);
      continue;
    }
    const name = raw.trim();
    if (!name || name.length > 200 || /https?:\/\//i.test(name)) return "unsupported";
    const pair = /^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/.exec(name);
    if (!pair) {
      stops.push(name);
      continue;
    }
    const lat = Number(pair[1]);
    const lon = Number(pair[2]);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return "unsupported";
    stops.push({ id: `pin:${lon},${lat}`, name, lngLat: [lon, lat], isPin: true });
  }
  return { stops, mode };
}

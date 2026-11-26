import type { Place } from "../search/photon.ts";

/**
 * OSM values (of railway=*, public_transport=*, highway=*, amenity=* or the basemap's POI
 * kind) that mark a public transport stop or station — their place card shows departures.
 */
const STOP_VALUES = new Set([
  "station",
  "train_station",
  "halt",
  "stop",
  "stop_area",
  "stop_position",
  "platform",
  "tram_stop",
  "bus_stop",
  "bus_station",
  "subway_station",
  "subway_entrance",
  "light_rail_station",
  "ferry_terminal",
]);

const STOP_KEYS = new Set(["railway", "public_transport", "highway", "amenity", "station"]);

export function isTransitStop(place: Pick<Place, "category" | "isPin">): boolean {
  if (place.isPin || !place.category) return false;
  const [key = "", value = ""] = place.category.split("=");
  // highway=platform etc. are fine, but e.g. highway=station doesn't exist; amenity=… covers
  // the basemap POIs (MapInteractions labels their kind as amenity=<kind>)
  // the station building: search often finds it before the station (Utrecht Centraal)
  if (key === "building") return value === "train_station";
  return STOP_KEYS.has(key) && STOP_VALUES.has(value);
}

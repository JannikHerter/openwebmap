import type { LngLat } from "../lib/geo.ts";
import {
  BASE,
  getJson,
  latLon,
  type MotisPlanResponse,
  parseItinerary,
  refuseClosed,
} from "./motis.ts";

/** Empty access modes skip timetable routing. The service still routes both walks. */
export async function directRentals(from: LngLat, to: LngLat, signal: AbortSignal) {
  await refuseClosed(from, to);
  const params = new URLSearchParams({
    fromPlace: latLon(from),
    toPlace: latLon(to),
    preTransitModes: "",
    postTransitModes: "",
    directModes: "RENTAL",
    maxDirectTime: "3600",
    credits: "1",
  });
  const { direct } = await getJson<MotisPlanResponse>(`${BASE}/v6/plan?${params}`, signal, 30_000);
  const types = new Set(["BICYCLE", "CARGO_BICYCLE", "SCOOTER_STANDING", "SCOOTER_SEATED"]);
  return direct
    .filter(({ legs }) => legs.some((l) => types.has(l.rental?.formFactor ?? "")))
    .map(parseItinerary);
}

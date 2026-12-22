import type { OccupancyResponse, VenueOccupancy } from "@openwebmap/shared";
import { weekHour } from "@openwebmap/shared/week";
import { withTimeout } from "../lib/http.ts";
import { hourRange } from "../parking/parking.ts";
import type { Place } from "../search/photon.ts";
import { placeNow } from "./openingHours.ts";
import { openAt, simpleSchedule } from "./simpleHours.ts";

/** Counts are new every few minutes. Which venues have any hardly changes. */
const REUSE_MS = 60_000;
const REUSE_MISSING_MS = 10 * 60_000;
let last: { at: number; venues: OccupancyResponse["venues"] } | undefined;

/**
 * How busy a place is, if its operator publishes counts (the places service's occupancy/).
 * Every card asks for the same list of all venues and picks its own here, so the request
 * doesn't say which place is open. Throws without an answer.
 */
export async function fetchOccupancy(
  osm: NonNullable<Place["osm"]>,
  signal?: AbortSignal,
): Promise<VenueOccupancy | undefined> {
  const key = `${osm.type[0]}${osm.id}`;
  const now = Date.now();
  if (last && now - last.at < (last.venues[key] ? REUSE_MS : REUSE_MISSING_MS))
    return last.venues[key];
  const res = await fetch("/api/places/v1/occupancy", { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const { venues } = (await res.json()) as OccupancyResponse;
  last = { at: now, venues };
  return venues[key];
}

/** Sensors can count outside public hours: known closures are left out, on the venue's clock. */
export function occupancyForCard(venue: VenueOccupancy, hours: string | undefined, now: number) {
  const { timeZone } = venue;
  const schedule = hours ? simpleSchedule(hours) : undefined;
  const open = (at: number) => !schedule || openAt(schedule, placeNow(new Date(at), timeZone));
  const at = Date.parse(venue.live?.updated ?? "");
  const fresh = venue.live && now >= at && now < Date.parse(venue.live.until);
  const live = fresh && open(now) && open(at) ? venue.live : undefined;
  const typical =
    venue.typical && schedule
      ? {
          ...venue.typical,
          week: venue.typical.week.map((row, day) =>
            row.map((value, hour) =>
              schedule[day]?.some(([a, b]) => a < (hour + 1) * 60 && b > hour * 60) ? value : null,
            ),
          ),
        }
      : venue.typical;
  const chart = typical && hourRange(typical) ? typical : undefined;
  if (!live && !chart) return undefined;
  // The latest reading can still be fresh just after the hour changes.
  const thisHour = weekHour(at, timeZone).hour === weekHour(now, timeZone).hour;
  return { live, chart, liveCount: live && thisHour ? live.count : undefined };
}

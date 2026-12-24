import type { OccupancyResponse, VenueOccupancy } from "@openwebmap/shared";
import { weekHour } from "@openwebmap/shared/week";
import { loadedCore } from "../engine/core.ts";
import { withTimeout } from "../lib/http.ts";
import { hourRange } from "../parking/parking.ts";
import type { Place } from "../search/photon.ts";
import { askHours, type PlaceHours } from "./openingHours.ts";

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

/**
 * Sensors can count outside public hours: known closures are left out, on the venue's clock (once
 * `loadCore` has finished).
 */
export function occupancyForCard(
  venue: VenueOccupancy,
  hours: PlaceHours | undefined,
  now: number,
) {
  const { timeZone } = venue;
  const core = hours && loadedCore();
  const ask = (at: number) =>
    core && hours ? askHours(core, [{ ...hours, timeZone }], new Date(at), true)[0] : undefined;
  const today = ask(now);
  const open = (at: number) => (at === now ? today : ask(at))?.state !== "closed";
  const at = Date.parse(venue.live?.updated ?? "");
  const fresh = venue.live && now >= at && now < Date.parse(venue.live.until);
  const live = fresh && open(now) && open(at) ? venue.live : undefined;
  const typical =
    venue.typical && today
      ? {
          ...venue.typical,
          // (Monday first; the hours are those of the week that starts today)
          week: venue.typical.week.map((row, day) => {
            const ranges = today.week[(day - weekHour(now, timeZone).day + 7) % 7];
            return row.map((value, hour) =>
              ranges?.some(({ from, to }) => from < (hour + 1) * 60 && to > hour * 60)
                ? value
                : null,
            );
          }),
        }
      : venue.typical;
  const chart = typical && hourRange(typical) ? typical : undefined;
  if (!live && !chart) return undefined;
  // The latest reading can still be fresh just after the hour changes.
  const thisHour = live && weekHour(at, timeZone).hour === weekHour(now, timeZone).hour;
  return { live, chart, liveCount: thisHour ? live.count : undefined };
}

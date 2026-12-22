import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { MotisPlan } from "./motis.ts";

/** SBB forecasts the section leaving each stop. A single level for the whole ride
 * would be misleading. Match the scheduled departure even if the train is late. */
export function loadOccupancy(path: string, log: (msg: string) => void) {
  if (!existsSync(path)) return;
  let db: DatabaseSync | undefined;
  function disable(error: unknown) {
    log(`Swiss occupancy forecasts unavailable: ${error}`);
    db?.close();
    db = undefined;
  }
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const lookup = db.prepare(`SELECT level FROM forecasts WHERE agency = ? AND train = ?
      AND departure = ? AND origin = ? AND next_stop = ?`);
    return (plan: MotisPlan) => {
      if (!db) return;
      try {
        for (const { legs } of plan.itineraries) {
          for (const leg of legs) {
            if (
              !leg.routeId?.startsWith("ch_") ||
              !leg.agencyId ||
              !leg.tripShortName ||
              leg.cancelled ||
              leg.from.cancelled
            )
              continue;
            const next = leg.intermediateStops?.[0] ?? leg.to;
            const row = lookup.get(
              leg.agencyId,
              leg.tripShortName,
              Date.parse(leg.scheduledStartTime) / 1000,
              leg.from.name,
              next.name,
            );
            if (row?.level) leg.secondClassDepartureForecast = row.level;
          }
        }
      } catch (error) {
        // A broken optional index must never take down journey planning.
        disable(error);
      }
    };
  } catch (error) {
    disable(error);
  }
}

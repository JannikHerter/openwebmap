import type { PoolOccupancy } from "@openwebmap/shared";
import { weekHour } from "@openwebmap/shared/week";
import { hourRange } from "../parking/parking.ts";
import type { Place } from "../search/photon.ts";
import { placeNow } from "./openingHours.ts";
import { openAt, simpleSchedule } from "./simpleHours.ts";

// Exact ways only, as on Android (ZurichPools.kt). The Oerlikon stop shares the pool's name.
const ids = new Map([
  [19844188, "SSD-2"], // Bläsi
  [124012394, "SSD-3"], // Bungertwies
  [10696509, "SSD-4"], // City
  [31579170, "SSD-5"], // Käferberg
  [55700729, "SSD-6"], // Leimbach
  [37919724, "SSD-7"], // Oerlikon
]);

export function zurichPoolId(place: Place) {
  return place.osm?.type === "way" ? ids.get(place.osm.id) : undefined;
}

/** Sensors can count outside public sessions. Mask known closures in Zürich local time. */
export function poolForCard(pool: PoolOccupancy, hours: string | undefined, now: number) {
  const schedule = hours ? simpleSchedule(hours) : undefined;
  const open = (at: number) => !schedule || openAt(schedule, placeNow(new Date(at)));
  const at = Date.parse(pool.live?.updated ?? "");
  const live = now >= at && now - at < 30 * 60_000 && open(now) && open(at) ? pool.live : undefined;
  const typical =
    pool.typical && schedule
      ? {
          ...pool.typical,
          week: pool.typical.week.map((row, day) =>
            row.map((value, hour) =>
              schedule[day]?.some(([a, b]) => a < (hour + 1) * 60 && b > hour * 60) ? value : null,
            ),
          ),
        }
      : pool.typical;
  const chart = typical && hourRange(typical) ? typical : undefined;
  if (!live && !chart) return undefined;
  // The latest reading can still be fresh just after the hour changes.
  const liveCount = live && weekHour(at).hour === weekHour(now).hour ? live.count : undefined;
  return { live, chart, liveCount };
}

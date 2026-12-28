import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { changesOf } from "./changes.ts";
import type { MotisItinerary, MotisLeg, MotisPlan } from "./motis.ts";

// MOTIS prefixes a GTFS trip id with date, departure time and feed. Keep the feed,
// as for routeId and stopId. A trip id itself can have underscores.
const trip = (leg: MotisLeg) => `trip:${String(leg.tripId).replace(/^[^_]+_[^_]+_/, "")}`;
const route = (leg: MotisLeg) => `route:${leg.routeId ?? ""}`;

/** The minutes needed at the changes that are too short, or zero when all are possible. */
export type ShortTransfers = (it: MotisItinerary, query: URLSearchParams) => number;

export function loadShortTransfers(path: string): ShortTransfers | undefined {
  if (!existsSync(path)) return; // a timetable from before transit-short-transfers.py
  const db = new DatabaseSync(path, { readOnly: true });
  const origins = new Set(
    db
      .prepare("SELECT DISTINCT origin FROM rules")
      .all()
      .map((r) => r.origin),
  );
  // GTFS transfers.txt, most specific first: a trip beats even two routes. At most
  // nine choices, even at a stop with thousands of pairs of trips that wait.
  const lookup = db.prepare(`SELECT minutes FROM rules
    WHERE origin = ? AND destination = ?
      AND arriving IN ('', ?, ?) AND leaving IN ('', ?, ?)
    ORDER BY (arriving LIKE 'trip:%') + (leaving LIKE 'trip:%') DESC,
      (arriving != '') + (leaving != '') DESC, minutes LIMIT 1`);
  return (it, query) => {
    let missing = 0;
    for (const { arriving, onward } of changesOf(it)) {
      const a = arriving.to.stopId;
      const b = onward.from.stopId;
      if (!a || !b || !origins.has(a)) continue;
      const row = lookup.get(a, b, trip(arriving), route(arriving), trip(onward), route(onward));
      if (!row) continue;
      // As in nigiri's adjusted_transfer_time. The walk between platforms counts
      // towards the time the publisher gives. Use actual times when a ride is late.
      const minutes = Number(row.minutes);
      const needed = Math.max(
        minutes,
        Math.floor(minutes * Number(query.get("transferTimeFactor") ?? 1)),
      );
      const gap = Date.parse(onward.startTime) - Date.parse(arriving.endTime);
      if (gap < (needed + Number(query.get("additionalTransferTime"))) * 60_000)
        missing = Math.max(missing, needed);
    }
    return missing;
  };
}

/** A too-short change can hide the next departure. Ask once more with more time
 * throughout, keeping all good trips of the first search (including guarantees).
 * When combining pages, stay within the original time window. */
export async function checkTransfers(
  check: ShortTransfers,
  query: URLSearchParams,
  plan: MotisPlan,
  search: (q: URLSearchParams) => Promise<MotisPlan>,
  signal?: AbortSignal,
): Promise<MotisPlan> {
  let minimum = 0;
  const kept = plan.itineraries.filter((it) => {
    const needed = check(it, query);
    minimum = Math.max(minimum, needed);
    return !needed;
  });
  if (!minimum) return plan;
  const retry = new URLSearchParams(query);
  retry.set("minTransferTime", String(Math.max(minimum, Number(query.get("minTransferTime")))));
  const other = await search(retry).catch((error) => {
    signal?.throwIfAborted();
    if (!kept.length) throw error;
    return undefined;
  });
  if (!other) return { ...plan, itineraries: kept };
  const eligible = other.itineraries.filter((it) => !check(it, query));
  // MOTIS extends the search window until it finds enough journeys. When
  // none of the first page works, take the new window and its cursors too.
  if (!kept.length) return { ...other, itineraries: eligible };
  const earlier = Number(plan.previousPageCursor?.split("|")[1]) * 1000;
  const later = Number(plan.nextPageCursor?.split("|")[1]) * 1000;
  const back = eligible.filter((it) => {
    const time = Date.parse(query.get("arriveBy") === "true" ? it.endTime : it.startTime);
    if (time < earlier || time >= later) return false;
    return !kept.some(
      (k) => k.startTime >= it.startTime && k.endTime <= it.endTime && k.transfers <= it.transfers,
    );
  });
  const itineraries = [...kept, ...back].sort(
    (a, b) => Date.parse(a.startTime) - Date.parse(b.startTime),
  );
  return { ...plan, itineraries };
}

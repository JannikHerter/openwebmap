/** Fields of a MOTIS stop time used to recognise two listings of a DELFI train. */
export interface StopTime {
  mode: string;
  routeShortName?: string;
  tripShortName?: string;
  tripFrom?: { stopId?: string };
  tripTo?: { stopId?: string };
  place: {
    parentId?: string;
    stopId?: string;
    scheduledTrack?: string;
    scheduledArrival?: string;
    scheduledDeparture?: string;
    cancelled?: boolean;
    alerts?: unknown[];
  };
  realTime: boolean;
  cancelled?: boolean;
  tripCancelled?: boolean;
  alerts?: unknown[];
}

// DELFI's station id precedes the platform suffix. Some stop ids also end in _G.
function station(id?: string): string | undefined {
  return id?.match(/^(de_de:\d+:\d+)(?::|_G$|$)/)?.[1];
}

function trainCall(s: StopTime): string | undefined {
  if (
    s.mode !== "REGIONAL_RAIL" ||
    !s.routeShortName ||
    !/^0*[1-9]\d*$/.test(s.tripShortName ?? "")
  )
    return;
  const from = station(s.tripFrom?.stopId);
  const to = station(s.tripTo?.stopId);
  const p = s.place;
  const stop = p.parentId || p.stopId;
  if (!from || !to || !stop || !p.scheduledTrack || !p.scheduledArrival || !p.scheduledDeparture)
    return;
  return JSON.stringify([
    s.routeShortName,
    s.tripShortName,
    from,
    to,
    stop,
    p.scheduledTrack,
    p.scheduledArrival,
    p.scheduledDeparture,
  ]);
}

/**
 * DELFI can list one regional train under different trip ids and headsigns. Drop only
 * timetable copies. Keep updates where MOTIS put them (a delayed train may be much later)
 * and never choose between conflicting live reports.
 */
export function departures(rows: StopTime[]): StopTime[] {
  const seen = new Map<string, StopTime>();
  const skip = new Set<StopTime>();
  for (const row of rows) {
    const key = trainCall(row);
    if (!key) continue;
    const previous = seen.get(key);
    if (!previous) seen.set(key, row);
    else if (!updated(row)) skip.add(row);
    else {
      if (!updated(previous)) skip.add(previous);
      seen.set(key, row);
    }
  }
  return rows.filter((s) => !skip.has(s));
}

function updated(s: StopTime): boolean {
  return !!(
    s.realTime ||
    s.cancelled ||
    s.tripCancelled ||
    s.place.cancelled ||
    s.alerts?.length ||
    s.place.alerts?.length
  );
}

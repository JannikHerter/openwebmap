import { decodePolyline } from "@openwebmap/shared/polyline";
import { joinTrips } from "../directions/track.ts";
import { RoutingError, type ValhallaTrip } from "../directions/valhalla.ts";
import { MAX_TRACK_M } from "../importer/gpx.ts";
import { distanceM, type LngLat, lineLength, snapToLine } from "../lib/geo.ts";
import { MAX_JUNCTIONS } from "./junctions.ts";

/** A sign may be on the other side of a junction from the cycle lane. */
const JUNCTION_TOLERANCE_M = 25;

/** Take the first pass within reach. On a loop a later pass can come even closer. */
function visitsJunctions(points: LngLat[], line: LngLat[]): boolean {
  const start = line[0];
  const end = line.at(-1);
  if (!start || !end || line.length < 2) return false;
  if (
    distanceM(start, points[0] as LngLat) > JUNCTION_TOLERANCE_M ||
    distanceM(end, points[points.length - 1] as LngLat) > JUNCTION_TOLERANCE_M
  )
    return false;
  let segment = 0;
  let from = 0;
  for (const point of points.slice(1, -1)) {
    while (segment < line.length - 1) {
      const snap = snapToLine(line.slice(segment, segment + 2), point, 0, from);
      if (snap && snap.distanceM <= JUNCTION_TOLERANCE_M) {
        from = snap.alongM; // another number can be on the same segment
        break;
      }
      segment++;
      from = 0;
    }
    if (segment === line.length - 1) return false;
  }
  return true;
}

type RequestPart = (
  points: LngLat[],
  check: (trip: ValhallaTrip) => void,
) => Promise<{ trip?: ValhallaTrip }>;

async function directions(points: LngLat[], ask: RequestPart) {
  // A walk may get another answer to avoid a busy road. Check each before it can
  // replace the first, and keep the line that goes with the chosen directions.
  const lines = new Map<ValhallaTrip, LngLat[]>();
  const { trip } = await ask(points, (answer) => {
    const leg = answer.legs[0];
    const line = decodePolyline(leg?.shape ?? "", 6);
    if (answer.legs.length !== 1 || !leg?.maneuvers?.length || !visitsJunctions(points, line))
      throw new RoutingError("Missed junction", true);
    lines.set(answer, line);
  });
  const line = trip && lines.get(trip);
  if (!trip || !line) throw new RoutingError("No junction route", true);
  return { trip, line };
}

function joinIssue(before: LngLat[], after: LngLat[]): "gap" | "reversal" | undefined {
  const end = before[before.length - 1] as LngLat;
  const start = after[0] as LngLat;
  if (distanceM(end, start) > 1) return "gap";
  const from = before.findLast((p) => distanceM(p, end) > 1);
  const to = after.find((p) => distanceM(p, start) > 1);
  if (from && to && distanceM(from, to) <= 1) return "reversal";
  return undefined;
}

/** Valhalla takes ten locations at a time, sharing the last with the next request. */
export async function junctionTrip(points: LngLat[], ask: RequestPart): Promise<ValhallaTrip> {
  // A plan restored from session storage hasn't been through the form.
  if (points.length < 2 || points.length > MAX_JUNCTIONS)
    throw new RoutingError("Invalid junction count", true);

  async function plan(avoid: LngLat[]): Promise<ValhallaTrip[]> {
    const requests = [];
    for (let i = 0; i < points.length - 1; ) {
      let end = Math.min(i + 9, points.length - 1);
      // Move a break up to three numbers earlier, at most seven requests for 40 numbers.
      if (end < points.length - 1)
        while (
          end > i + 6 &&
          avoid.some((p) => distanceM(p, points[end] as LngLat) <= JUNCTION_TOLERANCE_M)
        )
          end--;
      requests.push(directions(points.slice(i, end + 1), ask));
      i = end;
    }
    const parts = await Promise.all(requests);
    const issues = parts.map(({ line }, i) => {
      const previous = parts[i - 1];
      return previous && joinIssue(previous.line, line);
    });
    const gap = issues.includes("gap");
    if (!avoid.length && issues.some(Boolean)) {
      // Retry once. Keep the signs on spurs inside a request so they get a U-turn,
      // including reversals the first set of directions already had.
      const breaks = parts.flatMap(({ line }, part) =>
        line.filter((_, i) => {
          const before = line[i - 1];
          const after = line[i + 1];
          if (!after) return part < parts.length - 1;
          return before && distanceM(before, after) <= 1;
        }),
      );
      try {
        return await plan(breaks);
      } catch (error) {
        // A connected ride still has the next section's departure instruction.
        if (gap || !(error instanceof RoutingError)) throw error;
      }
    }
    if (gap) throw new RoutingError("Disconnected junction route", true);
    if (parts.reduce((sum, { line }) => sum + lineLength(line), 0) > MAX_TRACK_M)
      throw new RoutingError(`Junction route exceeds limit: ${MAX_TRACK_M} meters`, false, true);
    return parts.map(({ trip }) => trip);
  }
  return joinTrips(await plan([]));
}

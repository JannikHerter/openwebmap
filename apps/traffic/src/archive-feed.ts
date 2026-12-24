import { encodePolyline } from "@openwebmap/shared/polyline";
import { Hono } from "hono";
import { stream } from "hono/streaming";
import { toPositions } from "./polyline.ts";
import type { SnapshotFlow } from "./sources/types.ts";
import { fullEvent, type TrafficState } from "./state.ts";
import { breathe } from "./turns.ts";

/** Items per line: a few milliseconds of work between two looks at the clock. */
const PER_LINE = 1000;

/**
 * A measurement whose road splits is drawn as several pieces, "id~1", "id~2" (`splitFlow`),
 * which all have its speed.
 */
export const measurementId = (id: string) => id.replace(/~\d+$/, "");

/** The pieces of each measurement (they follow each other). */
function* measurements(
  flow: readonly SnapshotFlow[],
): Generator<[id: string, pieces: [SnapshotFlow, ...SnapshotFlow[]]]> {
  let current: [string, [SnapshotFlow, ...SnapshotFlow[]]] | undefined;
  for (const s of flow) {
    const id = measurementId(s.id);
    if (current?.[0] === id) current[1].push(s);
    else {
      if (current) yield current;
      current = [id, [s]];
    }
  }
  if (current) yield current;
}

/** Lines of JSON, each an array of up to PER_LINE items. */
function* lines<T>(items: Iterable<T>, each: (item: T) => unknown): Generator<string> {
  let out: unknown[] = [];
  for (const item of items) {
    out.push(each(item));
    if (out.length < PER_LINE) continue;
    yield `${JSON.stringify(out)}\n`;
    out = [];
  }
  if (out.length) yield `${JSON.stringify(out)}\n`;
}

function speedLines(flow: readonly SnapshotFlow[], at: number): Generator<string> {
  return lines(measurements(flow), ([id, [s]]) => {
    const ageS = Math.round((at - Date.parse(s.measuredAt)) / 1000);
    return [id, s.speedKph, s.freeFlowKph ?? 0, Number.isFinite(ageS) ? ageS : null];
  });
}

/**
 * Everything the service holds, for the archive (`apps/archive`) alone. The first line has the
 * time of the snapshot, `{"at": <ms>}`; with `?since=` that time, the answer is 204 until the
 * next poll. The last is `{"end": true}`: without it the answer was cut off. Between them are arrays of
 * - `flow`: `[id, km/h, free-flow km/h or 0, age in s]`, one per measurement,
 * - `shapes`: `[id, [[road class or null, polyline (precision 6)], …]]`, the pieces of its road,
 * - `events`: `TrafficEvent`.
 *
 * Written in turns (`breathe`): the 68,000 travel times of the Netherlands would otherwise hold
 * up every request for as long as they take.
 */
export function archiveRoutes(state: TrafficState): Hono {
  const app = new Hono();
  // The gateway hands everything under /api/traffic/ on, with this header set: what comes
  // through it is from outside. (Megabytes per answer, and not limited per client.)
  app.use("*", async (c, next) => {
    if (c.req.header("x-client-ip") !== undefined) return c.json({ error: "not found" }, 404);
    await next();
  });
  app.get("/:what{flow|shapes|events}/:source", (c) => {
    const snapshot = state.snapshot(c.req.param("source"));
    if (!snapshot) return c.json({ error: "no such source, or no data yet" }, 404);
    const { at, flow } = snapshot;
    if (at <= Number(c.req.query("since") ?? 0)) return c.body(null, 204);
    const what = c.req.param("what");
    const body =
      what === "flow"
        ? speedLines(flow, at)
        : what === "shapes"
          ? lines(measurements(flow), ([id, pieces]) => [
              id,
              pieces.map((s) => [s.roadClass ?? null, encodePolyline(toPositions(s.coords), 6)]),
            ])
          : lines(snapshot.events, fullEvent);
    c.header("content-type", "application/x-ndjson");
    return stream(c, async (out) => {
      await out.write(`${JSON.stringify({ at })}\n`);
      for (const line of body) {
        if (out.aborted) return;
        await out.write(line);
        await breathe();
      }
      await out.write('{"end":true}\n');
    });
  });
  return app;
}

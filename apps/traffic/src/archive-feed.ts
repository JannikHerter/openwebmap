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

/** Lines of JSON, each an array of up to PER_LINE items: `each` returns undefined to skip one. */
function* lines<T>(items: readonly T[], each: (item: T) => unknown): Generator<string> {
  for (let i = 0; i < items.length; i += PER_LINE) {
    const out: unknown[] = [];
    for (const item of items.slice(i, i + PER_LINE)) {
      const v = each(item);
      if (v !== undefined) out.push(v);
    }
    yield `${JSON.stringify(out)}\n`;
  }
}

function speedLines(flow: readonly SnapshotFlow[], at: number): Generator<string> {
  let last = "";
  return lines(flow, (s) => {
    const id = measurementId(s.id);
    // (the pieces of a measurement follow each other)
    if (id === last) return undefined;
    last = id;
    const ageS = Math.round((at - Date.parse(s.measuredAt)) / 1000);
    return [id, s.speedKph, s.freeFlowKph ?? 0, Number.isFinite(ageS) ? ageS : null];
  });
}

/**
 * Everything the service holds, for the archive (`apps/archive`) alone. The first line has the
 * time of the snapshot, `{"at": <ms>}`; with `?since=` that time, the answer is 204 until the
 * next poll. The others are arrays of
 * - `flow`: `[id, km/h, free-flow km/h or 0, age in s]`, one per measurement,
 * - `shapes`: `[piece id, road class or null, polyline (precision 6)]`,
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
          ? lines(flow, (s) => [
              s.id,
              s.roadClass ?? null,
              encodePolyline(toPositions(s.coords), 6),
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
    });
  });
  return app;
}

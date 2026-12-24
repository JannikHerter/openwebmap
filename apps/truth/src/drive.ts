import type { Position } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { type Check, judgeTime } from "./check.ts";
import { isTrusted, type MeasuredTime, type Stretch, truthOf } from "./ndw.ts";

/** A stretch of the road network as the router sees it. */
export interface Edge {
  lengthM: number;
  kph: number;
  /** km/h, 0: none tagged. "Unlimited" is 255. */
  limit: number;
  roadClass: string;
  use: string;
  light: boolean;
}

export interface DriveAnswer {
  seconds: number;
  lengthM: number;
  edges: Edge[];
}

/** Asks a Valhalla for the driving time along a given line: the road is fixed, only the time is judged. */
export interface Engine {
  /** Answers with live traffic. */
  live: boolean;
  ask(line: Position[]): Promise<DriveAnswer | undefined>;
}

export function valhalla(url: string, live = false): Engine {
  const ask = async (line: Position[]) => {
    const res = await fetch(`${url}/trace_attributes`, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        encoded_polyline: encodePolyline(line, 6),
        costing: "auto",
        shape_match: "map_snap",
        trace_options: { search_radius: 20 },
        // like the web app (apps/web/src/directions/valhalla.ts)
        costing_options: {
          auto: {
            speed_types: ["freeflow", "constrained", "predicted", ...(live ? ["current"] : [])],
          },
        },
        ...(live && { date_time: { type: 0 } }),
        filters: {
          action: "include",
          attributes: [
            "edge.length",
            "edge.speed",
            "edge.speed_limit",
            "edge.road_class",
            "edge.use",
            "edge.traffic_signal",
            "node.elapsed_time",
          ],
        },
      }),
    });
    if (!res.ok) return undefined;
    return parseTrace(await res.json());
  };
  return { live, ask };
}

interface Trace {
  edges?: Array<{
    length: number;
    speed: number;
    speed_limit?: number | "unlimited";
    road_class: string;
    use: string;
    traffic_signal?: boolean;
    end_node?: { elapsed_time?: number };
  }>;
}

export function parseTrace(json: unknown): DriveAnswer | undefined {
  const edges = (json as Trace).edges;
  const seconds = edges?.at(-1)?.end_node?.elapsed_time;
  if (!edges || !seconds) return undefined;
  // a line that was matched in pieces: the time starts at 0 again with each
  let before = 0;
  for (const { end_node } of edges) {
    const at = end_node?.elapsed_time ?? before;
    if (at < before) return undefined;
    before = at;
  }
  return {
    seconds,
    lengthM: edges.reduce((sum, e) => sum + e.length * 1000, 0),
    edges: edges.map((e) => ({
      lengthM: e.length * 1000,
      kph: e.speed,
      limit: e.speed_limit === "unlimited" ? 255 : (e.speed_limit ?? 0),
      roadClass: e.road_class,
      use: e.use,
      light: e.traffic_signal === true,
    })),
  };
}

/** What most of the way is like. */
function mostly(edges: Edge[], key: (e: Edge) => string | number): string | number {
  const metres = new Map<string | number, number>();
  for (const e of edges) metres.set(key(e), (metres.get(key(e)) ?? 0) + e.lengthM);
  return [...metres].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

export function featuresOf(edges: Edge[], lengthM: number): Check["features"] {
  const lights = edges.filter((e) => e.light).length / (lengthM / 1000);
  return {
    road: mostly(edges, (e) => e.roadClass),
    limit: mostly(edges, (e) => e.limit),
    use: mostly(edges, (e) => e.use),
    lights: lights === 0 ? "none" : lights < 1.5 ? "some" : "many",
    length: lengthM < 1000 ? "under 1 km" : lengthM < 5000 ? "1-5 km" : "over 5 km",
  };
}

export type DriveQuestion = { line: string; name: string };

/**
 * One check per measured stretch: "how long does it take to drive this?". Undefined if the router's
 * map has another road there: a time for another road says nothing about our times.
 */
export async function checkDrive(
  s: Stretch,
  t: MeasuredTime,
  engines: Record<string, Engine>,
): Promise<Check<DriveQuestion> | undefined> {
  if (!isTrusted(s, t)) return undefined;
  // live routes are fed with the car data and the loops: that would grade us with our own input
  if (s.by !== "camera" && Object.values(engines).some((e) => e.live)) return undefined;
  const names = Object.keys(engines);
  const found = await Promise.all(names.map((n) => engines[n]?.ask(s.line)));
  const shown = found.find((a) => a !== undefined);
  if (!shown || found.some((a) => !a || Math.abs(a.lengthM / s.lengthM - 1) > 0.05))
    return undefined;
  const features = featuresOf(shown.edges, shown.lengthM);
  const limit = Number(features.limit);
  const inTown = features.lights !== "none" || (limit > 0 && limit <= 50);
  const truth = truthOf(s, t, inTown);
  const [lon, lat] = s.line[0] as Position;
  const check: Check<DriveQuestion> = {
    id: `ndw:${s.id}`,
    kind: "drive-time",
    at: t.at,
    place: { country: "NL", lon, lat },
    question: { line: encodePolyline(s.line, 6), name: s.name },
    answers: {},
    truth,
    verdict: {},
    error: {},
    features: { ...features, by: s.by, hour: Number(t.at.slice(11, 13)) },
  };
  names.forEach((name, i) => {
    const seconds = (found[i] as DriveAnswer).seconds;
    check.answers[name] = seconds;
    check.error[name] = seconds / truth.value - 1;
    check.verdict[name] = judgeTime(seconds, truth);
  });
  return check;
}

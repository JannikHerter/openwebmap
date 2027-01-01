import type { Position } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { type Area, isInside } from "./area.ts";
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
  /** Its graph has speeds learned from NDW's measurements, except from those that touch this area. */
  learnedOutside?: Area;
  /** Undefined: it has no answer. Rejects with a TimeoutError if it was too slow or too busy. */
  ask(line: Position[]): Promise<DriveAnswer | undefined>;
}

export function valhalla(url: string, live = false, learnedOutside?: Area): Engine {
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
    // the gateway's or a full queue; Valhalla's own 500 is an engine without an answer
    if (res.status > 500) throw new DOMException(`${url}: ${res.status}`, "TimeoutError");
    if (!res.ok) return undefined;
    return parseTrace(await res.json());
  };
  return { live, learnedOutside, ask };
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
  // A line that was matched in pieces: the time starts at 0 again with each. Otherwise it always
  // grows by an edge's length at its speed, or more (500 Dutch stretches, 24 December 2026).
  let before = 0;
  for (const { end_node, length, speed } of edges) {
    const at = end_node?.elapsed_time ?? before;
    if (at - before < 0.9 * ((length * 3600) / speed) - 1) return undefined;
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

/** Is the measurement an input of the engine? That would grade it with its own input. Nobody may read the cameras. */
const knows = (e: Engine, s: Stretch) =>
  s.by !== "camera" && (e.live || (!!e.learnedOutside && !isInside(s.line, e.learnedOutside)));

const isTimeout = (e: unknown) => (e as Error).name === "TimeoutError";

/** The same question once more after a timeout, alone: the first time the machine may have been busy. */
async function askTwice(
  e: Engine,
  line: Position[],
): Promise<DriveAnswer | "timed out" | undefined> {
  for (let last = false; ; last = true)
    try {
      return await e.ask(line);
    } catch (error) {
      if (!isTimeout(error)) throw error;
      if (last) return "timed out";
    }
}

/**
 * One check per measured stretch: "how long does it take to drive this?". An engine whose answer
 * is more than 5 % longer or shorter than the stretch drove another road: that is no answer (a
 * parallel road of the same length isn't noticed). A stretch no engine has an answer for is no check,
 * but the reason why: it says nothing about our times. One that only some have is, or a new engine
 * would be compared only where it works. The same goes for one that is too slow for some roads.
 */
export async function checkDrive(
  s: Stretch,
  t: MeasuredTime,
  engines: Record<string, Engine>,
): Promise<Check<DriveQuestion> | string> {
  if (!isTrusted(s, t)) return "measured too vaguely";
  if (Object.values(engines).some((e) => knows(e, s))) return "an engine knows it";
  const names = Object.keys(engines);
  const asked = await Promise.all(names.map((n) => askTwice(engines[n] as Engine, s.line)));
  const timedOut = names.filter((_, i) => asked[i] === "timed out");
  const all = asked.map((a) => (a === "timed out" ? undefined : a));
  const found = all.map((a) => (a && Math.abs(a.lengthM / s.lengthM - 1) <= 0.05 ? a : undefined));
  const matched = found.filter((a) => a !== undefined);
  const [shown] = matched;
  if (!shown)
    return timedOut.length ? "timed out" : all.some(Boolean) ? "another road" : "no answer";
  // the facts are the first engine's; the truth's range is the wider one if they disagree
  const features = featuresOf(shown.edges, shown.lengthM);
  const inTown = matched.some((a) => {
    const { lights, limit } = featuresOf(a.edges, a.lengthM);
    return lights !== "none" || (Number(limit) > 0 && Number(limit) <= 50);
  });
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
    ...(timedOut.length && { timedOut }),
    features: { ...features, by: s.by, hour: Number(t.at.slice(11, 13)) },
  };
  names.forEach((name, i) => {
    const seconds = found[i]?.seconds ?? null;
    check.answers[name] = seconds;
    if (seconds !== null) check.error[name] = seconds / truth.value - 1;
    check.verdict[name] = judgeTime(seconds, truth);
  });
  return check;
}

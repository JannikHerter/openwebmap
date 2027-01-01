import { flowLevel, type Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import type { Matcher } from "../matcher.ts";
import { distanceToLineM, lineLengthM } from "../polyline.ts";
import { connectedParts, type MatchResult } from "../valhalla.ts";
import { addSlowEdge } from "./detectors.ts";
import { emptySnapshot, flowCompactor, forEachConcurrent, type TrafficSource } from "./types.ts";

const URL =
  "https://ogckart-sn1.atlas.vegvesen.no/datex_3_1/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=datex_3_1%3ATravelTimeSimple_v2&outputFormat=application%2Fjson";

interface Feature {
  geometry?: { type?: string; coordinates?: Position[] };
  properties?: {
    REFERENCE_ID: string;
    VALID_AT_TIME: string;
    PUBLICATION_TIME: string;
    MISSING_DATA: string;
    TRAFFIC_STATUS_VALUE: string;
    TRAVEL_TIME_TYPE: string;
    ACTUAL_TIME: number;
    EXPECTED_TIME: number;
    DELAYED_TIME: number;
  };
}

interface TravelTime {
  id: string;
  coords: Position[];
  lengthM: number;
  actual: number;
  expected: number;
  at: number;
}

function inNorway(p: Position) {
  return (
    Array.isArray(p) &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    p[0] >= 4 &&
    p[0] <= 32 &&
    p[1] >= 57 &&
    p[1] <= 72
  );
}

export function parseVegvesenTimes(json: unknown, now: number): TravelTime[] {
  const features = (json as { features?: Feature[] } | null)?.features;
  if (!Array.isArray(features) || !features.length) throw new Error("Vegvesen: no travel times");
  const times: TravelTime[] = [];
  const ids = new Set<string>();
  for (const { properties: p, geometry: g } of features) {
    if (p?.MISSING_DATA !== "0" || p.TRAVEL_TIME_TYPE !== "estimated") continue;
    const {
      REFERENCE_ID: id,
      VALID_AT_TIME: stamp,
      EXPECTED_TIME: expected,
      ACTUAL_TIME: actual,
    } = p;
    const at = Date.parse(stamp);
    if (
      !/^\d+$/.test(id) ||
      !/(Z|[+-]\d\d:\d\d)$/.test(stamp) ||
      Date.parse(p.PUBLICATION_TIME) !== at ||
      at > now ||
      now - at > 10 * 60_000
    )
      continue;
    if (ids.has(id)) throw new Error("Vegvesen: duplicate travel time");
    ids.add(id);
    if (
      !Number.isInteger(actual) ||
      !Number.isInteger(expected) ||
      expected <= 0 ||
      actual <= 0 ||
      p.DELAYED_TIME !== actual - expected
    )
      continue;
    // Some normal trips take almost twice the reference time (e.g. roadworks or lights).
    // Only the publisher can distinguish those from a real queue. Skip conflicting readings.
    const free = p.TRAFFIC_STATUS_VALUE === "freeFlow";
    if (!free && p.TRAFFIC_STATUS_VALUE !== "slow" && p.TRAFFIC_STATUS_VALUE !== "queueing")
      continue;
    const atFreeSpeed = expected / actual >= 0.8;
    if (free !== atFreeSpeed) continue;
    const coords = g?.coordinates;
    if (
      g?.type !== "LineString" ||
      !Array.isArray(coords) ||
      coords.length < 2 ||
      coords.length > 1000 ||
      !coords.every(inNorway)
    )
      continue;
    const lengthM = lineLengthM(coords);
    const speed = (lengthM * 3.6) / actual,
      reference = (lengthM * 3.6) / expected;
    if (
      lengthM < 200 ||
      lengthM > 20000 ||
      speed < 1 ||
      speed > 140 ||
      reference < 15 ||
      reference > 130
    )
      continue;
    times.push({ id, coords, lengthM, actual, expected, at });
  }
  return times;
}

// Reject traces cut short or diverted onto a parallel road. The ends must be in order and
// the matched road must stay close to the publisher's line even between the two antennas.
function follows(t: TravelTime, m: MatchResult) {
  const first = m.shape[0],
    last = m.shape.at(-1);
  return (
    first &&
    last &&
    Math.abs(m.lengthM - t.lengthM) <= 0.05 * t.lengthM &&
    distanceM(first, t.coords[0] as Position) <= 20 &&
    distanceM(last, t.coords.at(-1) as Position) <= 20 &&
    connectedParts(m).length === 1 &&
    m.shape.every((p) => distanceToLineM(p, t.coords) <= 20)
  );
}

export async function vegvesenSnapshot(times: TravelTime[], matcher: Pick<Matcher, "match">) {
  const snapshot = emptySnapshot(),
    compact = flowCompactor();
  snapshot.itemCount = times.length;
  let errors = 0;
  await forEachConcurrent(times, 4, async (t) => {
    const match = await matcher
      .match({ coords: t.coords, expectedLengthM: t.lengthM, options: { searchRadiusM: 20 } })
      .catch(() => {
        errors++;
        return undefined;
      });
    const ratio = t.expected / t.actual;
    const id = `vegvesen-flow:${t.id}`;
    if (!match?.edges.length || !follows(t, match)) {
      if (ratio < 0.8) snapshot.unmatched.push(id);
      return;
    }
    snapshot.matchedCount++;
    const speed = (t.lengthM * 3.6) / t.actual,
      reference = (t.lengthM * 3.6) / t.expected;
    const roadClass = match.edges[0]?.roadClass;
    snapshot.flow.push(
      compact({
        source: "vegvesen-flow",
        id,
        speedKph: Math.round(speed),
        freeFlowKph: Math.round(reference),
        level: flowLevel(speed, reference),
        measuredAt: new Date(t.at).toISOString(),
        ...(roadClass ? { roadClass } : {}),
        geometry: { type: "LineString", coordinates: match.shape },
      }),
    );
    // Like NDW: scale normal driving speeds, since travel time includes waits at junctions.
    // Avoid both partial end edges: a few metres may stand for kilometres outside the section.
    if (ratio >= 0.8) return;
    for (const edge of match.edges.slice(1, -1))
      addSlowEdge(snapshot.edgeSpeeds, edge, edge.speedKph * ratio, edge.speedKph, id);
  });
  return { ...snapshot, errors };
}

export function createVegvesenFlowSource(): TrafficSource {
  // VALID_AT_TIME advances for the entire network. An antenna being phased out can leave a
  // constant travel time. Require a change between fresh publications before routing with it.
  const previous = new Map<
    string,
    { actual: number; at: number; changedAt: number; verified: boolean }
  >();
  return {
    info: {
      id: "vegvesen-flow",
      name: "Statens vegvesen – Reisetider",
      country: "NO",
      publisher: "Statens vegvesen",
      license: "NLOD 2.0",
      attribution:
        "Contains data under NLOD 2.0 distributed by Statens vegvesen, converted to speeds by OpenWebMap",
      homepage: "https://dataut.vegvesen.no/dataset/reisetider",
      provides: ["flow"],
      pollIntervalS: 300,
    },
    async poll(ctx) {
      const res = await fetch(URL, {
        headers: { "user-agent": ctx.userAgent },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`Vegvesen travel times: HTTP ${res.status}`);
      const json: unknown = await res.json();
      const now = ctx.now();
      const times = parseVegvesenTimes(json, now);
      // Remember a section through a missing publication, but forget retired antennas.
      for (const [id, last] of previous) if (now - last.at > 20 * 60_000) previous.delete(id);
      const current = times.filter((t) => {
        const last = previous.get(t.id);
        if (last && t.at < last.at) return false;
        const changed = last && last.actual !== t.actual;
        if (changed && last.at === t.at) return false;
        const changedAt = !last || changed ? t.at : last.changedAt;
        const verified = !!(changed || last?.verified);
        previous.set(t.id, { actual: t.actual, at: t.at, changedAt, verified });
        // Whole seconds can repeat. A graph rebuild can also ask for the very same poll.
        return now - changedAt <= 15 * 60_000 && (verified || t.expected / t.actual >= 0.8);
      });
      const { errors, ...snapshot } = await vegvesenSnapshot(current, ctx.matcher);
      if (errors) ctx.log(`vegvesen-flow: ${errors} map-matching requests failed`);
      return snapshot;
    },
  };
}

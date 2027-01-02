import {
  type FlowSegment,
  flowLevel,
  type LineStringGeometry,
  type PointGeometry,
  type Position,
  type TrafficEvent,
  type TrafficEventKind,
} from "@openwebmap/shared";
import { describeError } from "@openwebmap/shared/errors";
import { addSpeed } from "../edge-speeds.ts";
import { lineLengthM, thinLine } from "../polyline.ts";
import { parseSchedule, scheduleActive } from "../schedule.ts";
import { closedRoadsOf, connectedParts, isRamp, mostlyRamps, splitFlow } from "../valhalla.ts";
import {
  type EdgeSpeed,
  emptySnapshot,
  flowCompactor,
  mapConcurrent,
  type SourceContext,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * Autobahn GmbH des Bundes — roadworks, closures and traffic warnings on German motorways.
 *
 * Uses the JSON endpoints behind verkehr.autobahn.de (documented by the community project
 * bundesAPI/autobahn-api). These are not an officially supported API: the official channel
 * is DATEX II via Mobilithek, which needs a registration (see docs/data-sources/traffic.md).
 */

const BASE = "https://verkehr.autobahn.de/o/autobahn";
const ROADWORKS_EVERY_N_POLLS = 5;

type Service = "warning" | "closure" | "roadworks";

export interface AutobahnItem {
  identifier: string;
  display_type: string;
  isBlocked?: string;
  future?: boolean;
  title?: string;
  subtitle?: string;
  description?: string[];
  coordinate?: { lat: number | string; long: number | string };
  geometry?: { type: string; coordinates: Position[] };
  startTimestamp?: string;
  delayTimeValue?: string;
  abnormalTrafficType?: string;
  averageSpeed?: string;
  source?: string;
}

function warningKind(item: AutobahnItem): TrafficEventKind {
  const text = `${item.title ?? ""} ${(item.description ?? []).join(" ")}`;
  if (/unfall/i.test(text)) return "accident";
  switch (item.abnormalTrafficType) {
    case "QUEUING_TRAFFIC":
    case "STATIONARY_TRAFFIC":
      return "jam";
    case "SLOW_TRAFFIC":
    case "HEAVY_TRAFFIC":
      return "slow-traffic";
    default:
      return item.display_type === "CLOSURE" ? "closure" : "hazard";
  }
}

function kindOf(item: AutobahnItem, service: Service): TrafficEventKind {
  if (service === "warning") return warningKind(item);
  switch (item.display_type) {
    case "CLOSURE":
    case "CLOSURE_ENTRY_EXIT":
      return "closure";
    case "ROADWORKS":
    case "SHORT_TERM_ROADWORKS":
      return "roadworks";
    default:
      return "other";
  }
}

/**
 * Whether a closure is one of a slip road. Some of those come as "CLOSURE", like a closed
 * carriageway. Then the place says it, the paragraph after the times: "Abfahrt von der A1: …",
 * "Von Auffahrt auf die A1: … nach A1: …". A carriageway's is "A1: Köln -> Bremen, zwischen …".
 */
function closesSlipRoad(item: AutobahnItem, description: readonly string[]): boolean {
  if (item.display_type === "CLOSURE_ENTRY_EXIT") return true;
  const place = description[description.indexOf("") + 1] ?? "";
  return item.display_type === "CLOSURE" && /^(Von .*)?(Auffahrt auf|Abfahrt von) /.test(place);
}

function geometryOf(item: AutobahnItem): LineStringGeometry | PointGeometry | undefined {
  const coords = item.geometry?.coordinates;
  if (item.geometry?.type === "LineString" && coords && coords.length >= 2) {
    return { type: "LineString", coordinates: coords.map(([x, y]) => [Number(x), Number(y)]) };
  }
  if (item.coordinate) {
    const lon = Number(item.coordinate.long);
    const lat = Number(item.coordinate.lat);
    if (Number.isFinite(lon) && Number.isFinite(lat))
      return { type: "Point", coordinates: [lon, lat] };
  }
  return undefined;
}

function positiveNumber(value: string | undefined): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Converts one item of the Autobahn API into our event model. Pure, unit-tested. */
export function parseAutobahnItem(
  item: AutobahnItem,
  service: Service,
  now: number,
  /** The road the item was listed under ("A1"): more reliable than the title. */
  roadId?: string,
): TrafficEvent | undefined {
  const geometry = geometryOf(item);
  if (!geometry) return undefined;
  const description = (item.description ?? []).map((l) => l.trim());
  const schedule = parseSchedule(description);
  const kind = kindOf(item, service);

  let active = scheduleActive(schedule, now) ?? !item.future;
  if (service === "warning") active = true; // warnings are current by definition
  const startsAt =
    schedule.startsAt ?? (item.startTimestamp ? Date.parse(item.startTimestamp) : undefined);

  const maxSpeedMatch = /Max\.\s*(\d{2,3})\s*km\/h/i.exec(description.join(" "));
  const title = item.title?.trim() ?? "";
  // titles are "A1 | Köln-Nord - Leverkusen", but ramp items read "BW-Prüfung (Anschlussstelle)"
  const fromTitle = title.split("|")[0]?.trim();
  const road = roadId ?? (fromTitle && /^[AB]\s?\d+/.test(fromTitle) ? fromTitle : undefined);
  const routable =
    kind === "closure" &&
    (item.display_type === "CLOSURE" || item.display_type === "CLOSURE_ENTRY_EXIT");
  const blocking = active && routable;

  const event: TrafficEvent = {
    id: `autobahn:${item.identifier}`,
    source: "autobahn",
    kind,
    title,
    description: description.filter((l) => l.length > 0),
    active,
    blocking,
    geometry,
    updatedAt: new Date(now).toISOString(),
  };
  if (road) event.road = road;
  if (routable) event.routable = true;
  const direction = item.subtitle?.trim();
  if (direction) event.direction = direction;
  if (startsAt !== undefined && Number.isFinite(startsAt))
    event.startsAt = new Date(startsAt).toISOString();
  if (schedule.endsAt !== undefined) event.endsAt = new Date(schedule.endsAt).toISOString();
  const avg = positiveNumber(item.averageSpeed);
  if (avg !== undefined) event.averageSpeedKph = avg;
  const delay = positiveNumber(item.delayTimeValue);
  if (delay !== undefined) event.delayMinutes = delay;
  if (maxSpeedMatch?.[1]) event.maxSpeedKph = Number(maxSpeedMatch[1]);
  if (closesSlipRoad(item, description)) event.title = `${title} (Anschlussstelle)`;
  return event;
}

async function getJson<T>(url: string, userAgent: string): Promise<T> {
  const res = await fetch(url, {
    headers: { "user-agent": userAgent, accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** How long a road's last answer stands in when its request fails. */
export const KEEP_LAST_MS = 30 * 60_000;

/**
 * Warnings the Autobahn GmbH gets from INRIX (`source: "inrix"`): a commercial provider's data
 * whose redistribution terms are unclear (ADR 0010). Left out unless TRAFFIC_AUTOBAHN_INRIX=1.
 */
export const INRIX_ALLOWED = process.env.TRAFFIC_AUTOBAHN_INRIX === "1";

export function createAutobahnSource(includeInrix = INRIX_ALLOWED): TrafficSource {
  let polls = 0;
  let roadworksCache: TrafficEvent[] = [];
  /**
   * The last answer per road and service. One road's request failing (a 503 for the A4's
   * closures) must not drop its active closures from routing: its last answer is used again
   * for up to `KEEP_LAST_MS`.
   */
  const lastGood = new Map<string, { events: TrafficEvent[]; at: number }>();

  const info: TrafficSource["info"] = {
    id: "autobahn",
    name: "Autobahn GmbH – Verkehrsmeldungen",
    country: "DE",
    publisher: "Die Autobahn GmbH des Bundes",
    license:
      "Public road authority information (verkehr.autobahn.de), no formal licence; INRIX warnings left out (ADR 0010)",
    attribution: "© Die Autobahn GmbH des Bundes",
    homepage: "https://verkehr.autobahn.de",
    provides: ["events", "closures", "flow"],
    pollIntervalS: 180,
  };

  async function fetchService(ctx: SourceContext, roads: string[], service: Service) {
    const events: TrafficEvent[] = [];
    const now = ctx.now();
    let failed = 0;
    await mapConcurrent(roads, 4, async (road) => {
      const key = `${road}/${service}`;
      try {
        const data = await getJson<Record<string, AutobahnItem[]>>(
          `${BASE}/${encodeURIComponent(road)}/services/${service}`,
          ctx.userAgent,
        );
        const found: TrafficEvent[] = [];
        for (const item of Object.values(data)[0] ?? []) {
          if (!includeInrix && item.source === "inrix") continue;
          const event = parseAutobahnItem(item, service, now, road);
          if (event) found.push(event);
        }
        lastGood.set(key, { events: found, at: now });
        events.push(...found);
      } catch (err) {
        failed++;
        ctx.log(`autobahn ${key}: ${describeError(err)}`);
        const last = lastGood.get(key);
        // still in force by the last answer: keep it a while rather than open the road
        if (last && now - last.at <= KEEP_LAST_MS)
          events.push(...last.events.filter((e) => !e.endsAt || Date.parse(e.endsAt) > now));
      }
    });
    if (failed)
      ctx.log(`autobahn ${service}: ${failed} of ${roads.length} roads kept from the last answer`);
    return events;
  }

  return {
    info,
    async poll(ctx): Promise<SourceSnapshot> {
      const { roads } = await getJson<{ roads: string[] }>(`${BASE}/`, ctx.userAgent);
      const [warnings, closures] = await Promise.all([
        fetchService(ctx, roads, "warning"),
        fetchService(ctx, roads, "closure"),
      ]);
      if (polls % ROADWORKS_EVERY_N_POLLS === 0) {
        roadworksCache = await fetchService(ctx, roads, "roadworks");
      }
      polls++;

      // The same event is often listed under several roads (e.g. at interchanges)
      const byId = new Map<string, TrafficEvent>();
      for (const e of [...warnings, ...closures, ...roadworksCache]) byId.set(e.id, e);
      const events = [...byId.values()];

      const snapshot = emptySnapshot();
      snapshot.events = events;
      snapshot.itemCount = events.length;
      await applyToRouting(ctx, events, snapshot);
      return snapshot;
    },
  };
}

/** Matches routing-relevant events to the graph and records the live speeds they imply. */
async function applyToRouting(
  ctx: SourceContext,
  events: TrafficEvent[],
  snapshot: SourceSnapshot,
) {
  const applies = (e: TrafficEvent) =>
    e.blocking || ((e.kind === "jam" || e.kind === "slow-traffic") && !!e.averageSpeedKph);
  // of a scheduled closure only the road, for trips planned ahead
  const relevant = events.filter(
    (e) => e.geometry.type === "LineString" && (applies(e) || e.routable),
  );

  let matchErrors = 0;
  const compactFlow = flowCompactor();
  let lastError = "";
  await mapConcurrent(relevant, 4, async (event) => {
    const coords = thinLine((event.geometry as LineStringGeometry).coordinates, 15);
    const expectedLengthM = lineLengthM(coords);
    let match: Awaited<ReturnType<typeof ctx.matcher.match>>;
    try {
      match = await ctx.matcher.match({ coords, expectedLengthM });
    } catch (err) {
      matchErrors++;
      lastError = describeError(err);
      return;
    }
    const rampOnly = event.title.endsWith("(Anschlussstelle)");
    const edges = (match?.edges ?? []).filter((e) => !rampOnly || isRamp(e));
    if (match && edges.length && event.routable) {
      event.closedRoads = closedRoadsOf(match, edges);
      if (mostlyRamps(edges)) event.rampOnly = true;
    }
    if (!applies(event)) return;
    // (ramp-only records whose match contains no ramp edge don't reach the router)
    if (!match || !edges.length) {
      snapshot.unmatched.push(event.id);
      return;
    }

    for (const edge of edges) {
      const speed: EdgeSpeed = event.blocking
        ? { speedKph: 0, closed: true, origin: event.id }
        : {
            speedKph: event.averageSpeedKph ?? edge.speedKph,
            freeFlowKph: edge.speedLimitKph ?? edge.speedKph,
            origin: event.id,
          };
      addSpeed(snapshot.edgeSpeeds, edge.id, speed);
    }
    snapshot.matchedCount++;

    if (!event.blocking && event.averageSpeedKph) {
      const freeFlowKph = match.edges[0]?.speedLimitKph ?? match.edges[0]?.speedKph;
      const segment: FlowSegment = {
        id: event.id,
        source: "autobahn",
        speedKph: event.averageSpeedKph,
        level: flowLevel(event.averageSpeedKph, freeFlowKph ?? 120),
        measuredAt: event.startsAt ?? event.updatedAt,
        geometry: { type: "LineString", coordinates: match.shape },
      };
      if (freeFlowKph) segment.freeFlowKph = freeFlowKph;
      // without it the map takes the jam for a side street and hides it when zoomed out
      const roadClass = match.edges[0]?.roadClass;
      if (roadClass) segment.roadClass = roadClass;
      for (const part of splitFlow(segment, connectedParts(match)))
        snapshot.flow.push(compactFlow(part));
    }
  });
  if (matchErrors) ctx.log(`autobahn: ${matchErrors} map-matching requests failed (${lastError})`);
}

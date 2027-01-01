import type { Position, TrafficEvent } from "@openwebmap/shared";
import { type Datex3Record, parseDatex3Record } from "../datex3.ts";
import type { LocatedEdge } from "../valhalla.ts";
import { fetchStream, streamRecords } from "../xml.ts";
import { PENALTY_SPEED_KPH } from "./ndw-closures.ts";
import {
  type EdgeSpeed,
  emptySnapshot,
  forEachConcurrent,
  reportTime,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * NDW current situation — movable bridges open for shipping (Netherlands), DATEX II v3
 * SituationPublication, updated every minute.
 * https://opendata.ndw.nu/actueel_beeld.xml.gz
 *
 * The feed carries all current NDW situations (~1000 records); only the
 * `GeneralNetworkManagement` / `bridgeSwingInOperation` records are used here. Each is one
 * bridge opening: a point (the bridge's position, plus its RIS-index code), a start time and
 * usually no end time — the record disappears when the bridge is down again.
 *
 * Placing a point on the road network: Valhalla `/locate` around the point, then the road the
 * point lies on (see `bridgeEdges`). Valhalla's own bridge flag is no help: it is only set for
 * OSM `bridge=yes`, while most movable bridges are mapped as `bridge=movable` — so the flagged
 * edges near a point are as often a fixed bridge next to the movable one (Groningen: the N7
 * viaduct 27 m from the Euvelgunnerbrug the record means).
 */

const URL = "https://opendata.ndw.nu/actueel_beeld.xml.gz";

/** Search radius around the point (m). */
const LOCATE_RADIUS_M = 30;
/** The bridge road must pass this close to the point (m); else the bridge isn't one for cars. */
export const ANCHOR_MAX_M = 15;
/** The other carriageway of a dual-carriageway bridge: at most this far from the point (m). */
const PAIR_MAX_M = 25;
/** Another road this little farther away than the nearest is the same crossing (m). */
const TIE_M = 4;

/**
 * Openings normally take 5–20 minutes. A record "open" longer than this is more likely left
 * over (or a bridge out of order) than certain: the road is penalized instead of closed, so a
 * stuck record can't make a road unroutable for good.
 */
export const HARD_MAX_MS = 2 * 3600_000;

/** Operator states in which the bridge is (being) opened. */
const OPEN_STATES = new Set(["implemented", "beingImplemented"]);

export interface BridgeOpening {
  event: TrafficEvent;
  point: Position;
}

/** A `bridgeSwingInOperation` record that is in force now, as an event. Pure. */
export function classifyBridge(record: Datex3Record, now: number): BridgeOpening | undefined {
  if (record.type !== "GeneralNetworkManagement" || record.subtype !== "bridgeSwingInOperation")
    return undefined;
  const point = record.point;
  if (!point || !record.active) return undefined;
  // planned openings ("riskOf", see planningsfeed_brugopeningen) or a request not carried out
  if (record.probability && record.probability !== "certain") return undefined;
  if (record.actionStatus && !OPEN_STATES.has(record.actionStatus)) return undefined;

  const start = Date.parse(record.startsAt ?? "");
  const hard = Number.isFinite(start) && now - start <= HARD_MAX_MS;
  const event: TrafficEvent = {
    id: `ndw-bridges:${record.id}`,
    source: "ndw-bridges",
    kind: "closure",
    // the app shows the translated measure; Dutch is the fallback
    title: "Brug open",
    description: [...record.comments],
    measure: "bridgeOpen",
    active: true,
    blocking: hard,
    geometry: { type: "Point", coordinates: point },
    updatedAt: reportTime(record.versionAt, now),
  };
  if (!hard) event.penalized = true;
  if (record.roadName) event.road = record.roadName;
  if (record.startsAt) event.startsAt = record.startsAt;
  if (record.endsAt) event.endsAt = record.endsAt;
  return { event, point };
}

const midEdge = (e: LocatedEdge) => e.percentAlong > 0 && e.percentAlong < 1;

/**
 * The edges to close for a bridge at a point, from the `/locate` candidates (nearest first).
 * Pure.
 *
 * 1. The road the point lies on: the nearest edge, at most `ANCHOR_MAX_M` away. Nothing that
 *    close (a railway or cycle bridge): no edges — unmatched, never a guess.
 * 2. A one-way bridge road has a partner: the nearest other one-way way crossing at the point
 *    (projection inside the edge, not at a junction) with a name in common, up to `PAIR_MAX_M`
 *    (dual carriageways like the N207 at Leimuiden, both bridge decks open together).
 * 3. Another way crossing at almost the same distance (`TIE_M`) is on the same bridge: two
 *    parallel decks or roads (Appingedam: Woldweg and Kanaalweg, 6 m apart).
 * Of each chosen way, the edges at its nearest point are closed: both directions of a two-way
 * road, not the next segment of a long way.
 */
export function bridgeEdges(candidates: readonly LocatedEdge[]): LocatedEdge[] {
  const anchor = candidates[0];
  if (!anchor || anchor.distanceM > ANCHOR_MAX_M) return [];
  const byWay = new Map<number, LocatedEdge[]>();
  for (const e of candidates) {
    const list = byWay.get(e.wayId);
    if (list) list.push(e);
    else byWay.set(e.wayId, [e]);
  }
  const oneway = (wayId: number) =>
    new Set((byWay.get(wayId) ?? []).map((e) => e.forward)).size === 1;

  const ways = new Set([anchor.wayId]);
  if (oneway(anchor.wayId)) {
    const names = new Set(anchor.names);
    const partner = candidates.find(
      (e) =>
        e.wayId !== anchor.wayId &&
        e.distanceM <= PAIR_MAX_M &&
        midEdge(e) &&
        oneway(e.wayId) &&
        e.names.some((n) => names.has(n)),
    );
    if (partner) ways.add(partner.wayId);
  }
  for (const e of candidates)
    if (e.distanceM <= anchor.distanceM + TIE_M && midEdge(e)) ways.add(e.wayId);

  const out: LocatedEdge[] = [];
  for (const wayId of ways) {
    const edges = byWay.get(wayId) ?? [];
    const nearest = edges[0]?.distanceM ?? 0;
    out.push(...edges.filter((e) => e.distanceM <= nearest + 1));
  }
  return out;
}

/** What the source needs from the matcher (lets tests use a fake). */
export interface BridgeLocator {
  locate(point: Position, radiusM: number): Promise<readonly LocatedEdge[]>;
}

/** Edge speeds for the openings: closed (or penalized), and the events named after the road. */
export async function placeBridges(
  openings: readonly BridgeOpening[],
  locator: BridgeLocator,
  snapshot: SourceSnapshot,
): Promise<number> {
  let errors = 0;
  await forEachConcurrent(openings, 4, async ({ event, point }) => {
    let edges: LocatedEdge[];
    try {
      edges = bridgeEdges(await locator.locate(point, LOCATE_RADIUS_M));
    } catch {
      errors++;
      snapshot.unmatched.push(event.id);
      return;
    }
    if (!edges.length) {
      snapshot.unmatched.push(event.id);
      return;
    }
    snapshot.matchedCount++;
    const speed: EdgeSpeed = event.blocking
      ? { speedKph: 0, closed: true, origin: event.id }
      : { speedKph: PENALTY_SPEED_KPH, origin: event.id };
    for (const edge of edges) {
      if (snapshot.edgeSpeeds.get(edge.id)?.closed) continue;
      snapshot.edgeSpeeds.set(edge.id, speed);
    }
    // the feed names no roads: take them from the network ("Leimuiderweg", "N207")
    const names = edges[0]?.names ?? [];
    const ref = names.find((n) => /^[AN]\d+$/.test(n));
    const street = names.find((n) => !ref || !n.includes(ref)); // not "Rijksweg A15"
    if (ref && !event.road) event.road = ref;
    if (street) event.title = `${event.title} – ${street}`;
  });
  return errors;
}

export function createNdwBridgesSource(): TrafficSource {
  return {
    info: {
      id: "ndw-bridges",
      name: "NDW – brugopeningen (bridge openings)",
      country: "NL",
      publisher: "Nationaal Dataportaal Wegverkeer (NDW)",
      license: "NDW open data terms (free reuse, attribution)",
      attribution: "© NDW",
      homepage: "https://opendata.ndw.nu",
      provides: ["events", "closures"],
      // NDW rebuilds the file every minute
      pollIntervalS: 60,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const openings: BridgeOpening[] = [];
      const stream = await fetchStream(URL, { userAgent: ctx.userAgent });
      await streamRecords(stream, "situationRecord", (node) => {
        // cheap check first: only ~15 of ~1000 records are bridge openings
        if (!node.attrs.type?.endsWith("GeneralNetworkManagement")) return;
        const record = parseDatex3Record(node, { now });
        const opening = record && classifyBridge(record, now);
        if (opening) openings.push(opening);
      });

      const snapshot = emptySnapshot();
      snapshot.events = openings.map((o) => o.event);
      snapshot.itemCount = openings.length;
      const errors = await placeBridges(openings, ctx.matcher, snapshot);
      if (errors) ctx.log(`ndw-bridges: ${errors} locate requests failed`);
      return snapshot;
    },
  };
}

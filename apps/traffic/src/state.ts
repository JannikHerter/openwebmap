import { randomUUID } from "node:crypto";
import {
  type BBox,
  bboxIntersects,
  type EventsResponse,
  FLOW_LEVELS,
  type FlowShapesResponse,
  type FlowSpeed,
  type FlowSpeedsResponse,
  type PointGeometry,
  type Position,
  type SourceStatus,
  type SummaryEvent,
  type TrafficEvent,
  type TrafficSummaryResponse,
} from "@openwebmap/shared";
import { countryAt, countryBox } from "@openwebmap/shared/countries";
import { describeError } from "@openwebmap/shared/errors";
import type { LineIndex } from "./along.ts";
import {
  type Coords,
  coordsBBox,
  type StoredCoords,
  sameCoords,
  thinCoords,
  toCoords,
  toPositions,
} from "./polyline.ts";
import type { SnapshotFlow, SourceSnapshot, TrafficSource } from "./sources/types.ts";

/** An event as the state keeps it: its geometry compact (see `Coords`). */
export interface StoredEvent {
  /** Everything but the geometry, in the event's key order: the GeoJSON `properties`. */
  props: Omit<TrafficEvent, "geometry">;
  point: boolean;
  coords: Coords;
}

interface SourceState {
  source: TrafficSource;
  status: SourceStatus;
  snapshotAt?: number;
  /** Its first poll since the start is over, with data or with an error. */
  polled: boolean;
  events: StoredEvent[];
  eventBoxes: Boxes;
  flow: SnapshotFlow[];
  flowBoxes: Boxes;
}

// Bound each whole feed as well as each item. A view in one country can
// then skip the thousands of measurements of distant sources in one test.
interface Boxes {
  bounds: BBox;
  items: Float64Array;
}

const NO_BOXES: Boxes = {
  bounds: [Infinity, Infinity, -Infinity, -Infinity],
  items: new Float64Array(0),
};

function boxesOf(items: readonly { coords: StoredCoords }[], previous: Boxes): Boxes {
  if (!items.length) return NO_BOXES;
  const length = items.length * 4;
  const out = previous.items.length === length ? previous.items : new Float64Array(length);
  let w = Infinity,
    s = Infinity,
    e = -Infinity,
    n = -Infinity;
  let offset = 0;
  for (const item of items) {
    const box = coordsBBox(item.coords);
    out.set(box, offset);
    offset += 4;
    w = Math.min(w, box[0]);
    s = Math.min(s, box[1]);
    e = Math.max(e, box[2]);
    n = Math.max(n, box[3]);
  }
  return { bounds: [w, s, e, n], items: out };
}

/** `bboxIntersects(bbox, box k)` for boxes packed by `boxesOf`. */
const boxIntersects = (bbox: BBox, { items: boxes }: Boxes, k: number) =>
  bbox[0] <= (boxes[4 * k + 2] as number) &&
  bbox[2] >= (boxes[4 * k] as number) &&
  bbox[1] <= (boxes[4 * k + 3] as number) &&
  bbox[3] >= (boxes[4 * k + 1] as number);

/**
 * Coordinates are 2D (`[lon, lat]`, what every source builds): a third value (altitude)
 * would be dropped, so the event would no longer go out as it came in.
 */
function storeEvent({ geometry, ...props }: TrafficEvent): StoredEvent {
  return geometry.type === "Point"
    ? { props, point: true, coords: toCoords([geometry.coordinates]) }
    : { props, point: false, coords: toCoords(geometry.coordinates) };
}

function geometryOf(e: StoredEvent): TrafficEvent["geometry"] {
  return e.point
    ? { type: "Point", coordinates: [e.coords[0] as number, e.coords[1] as number] }
    : { type: "LineString", coordinates: toPositions(e.coords) };
}

/** The event as its source gave it. */
export const fullEvent = (e: StoredEvent): TrafficEvent => ({
  ...e.props,
  geometry: geometryOf(e),
});

/** Valhalla road classes from most to least important. */
const ROAD_CLASS_RANK: Record<string, number> = {
  motorway: 0,
  trunk: 1,
  primary: 2,
  secondary: 3,
  tertiary: 4,
  unclassified: 5,
  residential: 6,
  service_other: 7,
};

export function roadClassRank(roadClass: string | undefined): number {
  return roadClass === undefined ? 5 : (ROAD_CLASS_RANK[roadClass] ?? 7);
}

/** ~1 m precision is plenty for display and keeps JSON small. */
const round5 = (x: number, y: number): Position => [
  Math.round(x * 1e5) / 1e5,
  Math.round(y * 1e5) / 1e5,
];

/** ~10 m: under a pixel at the zooms where lines are thinned (below 14). */
const round4 = (x: number, y: number): Position => [
  Math.round(x * 1e4) / 1e4,
  Math.round(y * 1e4) / 1e4,
];

/** ~100 m: under a pixel below zoom 10, where lines are thinned to 150 m and more. */
const round3 = (x: number, y: number): Position => [
  Math.round(x * 1e3) / 1e3,
  Math.round(y * 1e3) / 1e3,
];

/** Decimal places kept for a thinning distance (see round3 … round5). */
export const flowPrecision = (simplifyM: number) => (simplifyM >= 150 ? 3 : simplifyM > 0 ? 4 : 5);

interface FlowOptions {
  maxRoadClassRank?: number;
  simplifyM?: number;
}

function midpoint(e: StoredEvent): PointGeometry {
  if (e.point) return geometryOf(e) as PointGeometry;
  const n = e.coords.length / 2;
  if (n === 0) return { type: "Point", coordinates: round5(0, 0) };
  const i = Math.floor(n / 2);
  return {
    type: "Point",
    coordinates: round5(e.coords[2 * i] as number, e.coords[2 * i + 1] as number),
  };
}

/** The fields of an event the map's styling and filters use (`brief` lists). */
const BRIEF_KEYS = [
  "id",
  "source",
  "kind",
  "active",
  "blocking",
  "penalized",
  "notPlaced",
  "measure",
] as const;

export type BriefEvent = Pick<TrafficEvent, (typeof BRIEF_KEYS)[number]>;

function briefOf(e: Omit<TrafficEvent, "geometry">): BriefEvent {
  const out: Record<string, unknown> = {};
  for (const k of BRIEF_KEYS) if (e[k] !== undefined) out[k] = e[k];
  return out as BriefEvent;
}

/** Events that change routes right now: active closures, penalties, jams, accidents. */
export function isRoutingRelevant(e: Omit<TrafficEvent, "geometry">): boolean {
  if (!e.active) return false;
  return e.blocking || e.penalized === true || e.kind === "jam" || e.kind === "accident";
}

/**
 * Whether roadworks or a closure can be in place at `at` (epoch ms), going by its overall
 * schedule. Without a start time only sites that are active now count.
 */
export function plannedAt(
  e: Pick<TrafficEvent, "kind" | "active" | "startsAt" | "endsAt">,
  at: number,
): boolean {
  if (e.kind !== "roadworks" && e.kind !== "closure") return false;
  const start = Date.parse(e.startsAt ?? "");
  const end = Date.parse(e.endsAt ?? "");
  if (Number.isFinite(end) && at > end) return false;
  return Number.isFinite(start) ? at >= start : e.active;
}

/**
 * The same report apart from its update time (as JSON would tell them apart). Where we placed it
 * says nothing about the report: that changes with a new routing graph.
 */
function sameReport(a: StoredEvent, b: StoredEvent): boolean {
  return a.point === b.point && sameCoords(a.coords, b.coords) && reportText(a) === reportText(b);
}

const reportText = ({ props }: StoredEvent) =>
  JSON.stringify({ ...props, updatedAt: "", closedRoads: undefined });

/** Whether two polls measured the same roads, in the same order (what `flowShapes` sends). */
function sameShapes(a: readonly SnapshotFlow[], b: readonly SnapshotFlow[]): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) {
    const x = a[k] as SnapshotFlow;
    const y = b[k] as SnapshotFlow;
    if (x.id !== y.id || x.source !== y.source || x.roadClass !== y.roadClass) return false;
    if (!sameCoords(x.coords, y.coords)) return false;
  }
  return true;
}

/** Whether any point of the line lies near the indexed line. */
function nearLine(index: LineIndex, coords: Coords): boolean {
  for (let i = 0; i < coords.length; i += 2)
    if (index.nearLonLat(coords[i] as number, coords[i + 1] as number)) return true;
  return false;
}

/**
 * Sources whose flow is drawn from their reports, not measured: Autobahn GmbH's jam warnings
 * with an average speed become slow road segments. A view of them says nothing about how the
 * rest of the roads flow, so the area card's traffic level leaves them out.
 */
const REPORTED_FLOW: ReadonlySet<string> = new Set(["autobahn"]);

/**
 * What counts as the centre of a view for the summary's `flowAtCenter`: this far around its
 * centre (a town and its ring road), or the middle half of a view wider than that.
 */
const CENTRAL_KM = 10;

const NO_FLOW = { segments: 0, moderate: 0, slow: 0, jam: 0, closed: 0 };

/** The box around `center` that is the centre of the view `bbox` (see `CENTRAL_KM`). */
function centralBox(bbox: BBox, [lon, lat]: readonly [number, number]): BBox {
  const dLon = Math.max(
    CENTRAL_KM / (111.32 * Math.cos((lat * Math.PI) / 180)),
    (bbox[2] - bbox[0]) / 4,
  );
  const dLat = Math.max(CENTRAL_KM / 110.57, (bbox[3] - bbox[1]) / 4);
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
}

/**
 * Sources whose closures the router doesn't use are display-only layouts, not closures: CITA
 * keeps "0 operational lanes" records for years while traffic runs on a crossover (cita.ts,
 * older than 30 days). The area card counts them as works. Elsewhere a closure the router
 * can't use (one carriageway, not placed on the network) is still a closure.
 */
const LAYOUT_CLOSURES: ReadonlySet<string> = new Set(["cita"]);

/**
 * In-memory view of everything the sources currently report, for the API. Their speeds per edge
 * go to the thread that writes them for the router instead (`LiveTrafficThread`).
 */
export class TrafficState {
  private readonly sources = new Map<string, SourceState>();
  /** Short numeric ids for flow segments, stable within an epoch. */
  private readonly segmentIds = new Map<string, number>();
  private segmentBudget = 65_536;
  /** Opaque to clients. A different value always requires new shapes. */
  epoch = randomUUID();
  /** Counts changes to what `flowSpeeds` answers: an answer kept for a view is good until then. */
  flowVersion = 0;
  /** The same for `flowShapes`: the roads measured change far less often than their speeds. */
  shapesVersion = 0;

  register(source: TrafficSource): void {
    this.sources.set(source.info.id, {
      source,
      status: { ...source.info, itemCount: 0, matchedCount: 0 },
      polled: false,
      events: [],
      eventBoxes: NO_BOXES,
      flow: [],
      flowBoxes: NO_BOXES,
    });
  }

  markAttempt(id: string, at: number): void {
    const s = this.sources.get(id);
    if (s) s.status.lastAttemptAt = new Date(at).toISOString();
  }

  markError(id: string, error: unknown): void {
    const s = this.sources.get(id);
    if (!s) return;
    s.polled = true;
    s.status.lastError = describeError(error);
  }

  /**
   * Whether we can't tell yet all there is in a view: after a start, until the first poll of
   * every source of a country in it is over. A source that is down doesn't count from then on,
   * or its country would be "loading" for as long as it is.
   */
  loading(what: "flow" | "events", bbox?: BBox): boolean {
    for (const { polled, status } of this.sources.values()) {
      if (polled || !status.provides?.some((p) => (p === "flow") === (what === "flow"))) continue;
      const box = bbox && countryBox(status.country.toLowerCase());
      if (!bbox || !box || bboxIntersects(bbox, box)) return true;
    }
    return false;
  }

  /** Like loading(), but a successful poll must also have reached the router. */
  routingLoading(missing: readonly string[]): string[] {
    const countries = new Set<string>();
    for (const id of missing) {
      const s = this.sources.get(id);
      if (s && (!s.polled || s.snapshotAt !== undefined))
        countries.add(s.status.country.toLowerCase());
    }
    return [...countries];
  }

  update(id: string, snapshot: SourceSnapshot, at: number): void {
    const s = this.sources.get(id);
    if (!s) return;
    // A report the feed sends again unchanged keeps its time: "updated 2 min ago" on a closure
    // that has been there for a year would be wrong (feeds without version times, Autobahn).
    const before = new Map(s.events.map((e) => [e.props.id, e]));
    // only what reached the router may be shown as "avoided by routing"
    const unmatched = new Set(snapshot.unmatched);
    const events: StoredEvent[] = [];
    for (const event of snapshot.events) {
      if (unmatched.has(event.id) && (event.blocking || event.penalized)) {
        event.blocking = false;
        delete event.penalized;
        event.notPlaced = true;
      }
      const stored = storeEvent(event);
      const old = before.get(event.id);
      if (old && old.props.updatedAt < event.updatedAt && sameReport(old, stored))
        stored.props.updatedAt = old.props.updatedAt;
      events.push(stored);
    }
    // the snapshot itself is not kept: its events hold their geometry as Position[]
    s.snapshotAt = at;
    s.polled = true;
    s.events = events;
    s.eventBoxes = boxesOf(events, s.eventBoxes);
    if (s.flow.length || snapshot.flow.length) this.flowVersion++;
    const changed = !sameShapes(s.flow, snapshot.flow);
    s.flow = snapshot.flow;
    if (changed) {
      s.flowBoxes = boxesOf(s.flow, s.flowBoxes);
      this.shapesVersion++;
      this.checkSegmentIds();
    }
    if (snapshot.dataAt !== undefined)
      s.status.dataAt = new Date(Math.min(snapshot.dataAt, at)).toISOString();
    this.noteNews(s, at);
    s.status.itemCount = snapshot.itemCount;
    s.status.matchedCount = snapshot.matchedCount;
    s.status.unmatchedCount = snapshot.unmatched.length;
    s.status.unmatchedSample = snapshot.unmatched.slice(0, 20);
  }

  /**
   * An answer is a success, but a source of speeds alone is as new as its measurements: a file
   * that has stopped has old ones, or none once its parser leaves those out.
   */
  private noteNews({ status, flow }: SourceState, at: number): void {
    if (status.provides?.every((p) => p === "flow")) {
      if (!flow.length) {
        status.lastError = "no current speeds";
        return;
      }
      let newest = 0;
      for (const f of flow) newest = Math.max(newest, Date.parse(f.measuredAt) || 0);
      if (newest) status.dataAt = new Date(Math.min(newest, at)).toISOString();
    }
    status.lastSuccessAt = new Date(at).toISOString();
    delete status.lastError;
  }

  /** Drops data of sources that failed to update for too long, and returns their ids. */
  expire(now: number): string[] {
    const expired: string[] = [];
    for (const s of this.sources.values()) {
      const maxAge = s.status.pollIntervalS * 1000 * (s.source.timedNotices ? 2 : 4);
      const stalePublication =
        s.source.timedNotices &&
        s.status.dataAt &&
        s.status.maxDataAgeS &&
        now - Date.parse(s.status.dataAt) > s.status.maxDataAgeS * 1000;
      if (s.snapshotAt !== undefined && (now - s.snapshotAt > maxAge || stalePublication)) {
        delete s.snapshotAt;
        expired.push(s.source.info.id);
        s.events = [];
        s.eventBoxes = NO_BOXES;
        if (s.flow.length) {
          this.flowVersion++;
          this.shapesVersion++;
        }
        s.flow = [];
        s.flowBoxes = NO_BOXES;
      } else if (s.source.timedNotices && s.events.length) {
        // A daily file can announce an hour of works. Only these notices have a
        // single continuous window and no corresponding speeds to update.
        const current = s.events.filter(({ props }) => {
          props.active = Date.parse(props.startsAt ?? "") <= now;
          return Date.parse(props.endsAt ?? "") > now;
        });
        if (current.length !== s.events.length) {
          s.events = current;
          s.eventBoxes = boxesOf(current, s.eventBoxes);
        }
      }
    }
    return expired;
  }

  /** All a source reports now, for the archive; undefined without a (fresh) snapshot. */
  snapshot(
    id: string,
  ): { at: number; flow: readonly SnapshotFlow[]; events: readonly StoredEvent[] } | undefined {
    const s = this.sources.get(id);
    if (s?.snapshotAt === undefined) return undefined;
    return { at: s.snapshotAt, flow: s.flow, events: s.events };
  }

  statuses(): SourceStatus[] {
    return [...this.sources.values()].map((s) => s.status);
  }

  events(
    bbox?: BBox,
    opts: {
      activeOnly?: boolean;
      routingRelevantOnly?: boolean;
      pointsOnly?: boolean;
      /** Only roadworks and closures scheduled for this time (epoch ms). */
      plannedAt?: number;
      /**
       * What the map draws, without texts (see `BriefEvent`): titles and descriptions are most
       * of the bytes, and the popup loads them for the one event clicked (`event(id)`).
       */
      brief?: boolean;
      /** Drop line vertices closer than this (metres), as for flow shapes. */
      simplifyM?: number;
    } = {},
  ): EventsResponse {
    const features: EventsResponse["features"] = [];
    const simplifyM = opts.simplifyM ?? 0;
    const round = [round3, round4, round5][flowPrecision(simplifyM) - 3] ?? round5;
    for (const s of this.sources.values()) {
      if (s.source.timedNotices && (opts.routingRelevantOnly || opts.plannedAt !== undefined))
        continue;
      if (bbox && !bboxIntersects(bbox, s.eventBoxes.bounds)) continue;
      for (let k = 0; k < s.events.length; k++) {
        if (bbox && !boxIntersects(bbox, s.eventBoxes, k)) continue;
        const stored = s.events[k] as StoredEvent;
        const item = stored.props;
        if (opts.activeOnly && !item.active) continue;
        if (opts.routingRelevantOnly && !isRoutingRelevant(item)) continue;
        if (opts.plannedAt !== undefined && !plannedAt(item, opts.plannedAt)) continue;
        const properties = item;
        // zoomed out, an icon is all the map can show: send its point, not the line
        const shape: EventsResponse["features"][number]["geometry"] = opts.pointsOnly
          ? midpoint(stored)
          : simplifyM > 0 && !stored.point
            ? { type: "LineString", coordinates: thinCoords(stored.coords, simplifyM, round) }
            : geometryOf(stored);
        // brief: the id once (MapLibre ignores string feature ids anyway), and no update
        // time, which changes with each poll and would defeat the ETag
        features.push(
          opts.brief
            ? {
                type: "Feature",
                geometry: shape,
                properties: briefOf(item) as EventsResponse["features"][number]["properties"],
              }
            : { type: "Feature", id: item.id, geometry: shape, properties },
        );
      }
    }
    return { type: "FeatureCollection", features };
  }

  /**
   * Events in full with a point near a line (a route): what "traffic on this route" needs,
   * without the rest of the route's bounding box.
   */
  eventsAlong(
    index: LineIndex,
    opts: { activeOnly?: boolean; plannedAt?: number; closingOnly?: boolean } = {},
  ): EventsResponse {
    const features: EventsResponse["features"] = [];
    for (const s of this.sources.values()) {
      // A nearby point or ramp can be on another road. A map notice would
      // otherwise become a spoken warning even though it doesn't affect routing.
      if (s.source.timedNotices || !bboxIntersects(index.bbox, s.eventBoxes.bounds)) continue;
      for (let k = 0; k < s.events.length; k++) {
        if (!boxIntersects(index.bbox, s.eventBoxes, k)) continue;
        const stored = s.events[k] as StoredEvent;
        const item = stored.props;
        if (opts.activeOnly && !item.active) continue;
        // the closures the router applies now: blocked, or avoided where it can be
        if (opts.closingOnly && !(item.active && (item.blocking || item.penalized === true)))
          continue;
        if (opts.plannedAt !== undefined && !plannedAt(item, opts.plannedAt)) continue;
        if (!nearLine(index, stored.coords)) continue;
        features.push({
          type: "Feature",
          id: item.id,
          geometry: geometryOf(stored),
          properties: item,
        });
      }
    }
    return { type: "FeatureCollection", features };
  }

  /** One event in full (for the popup of a brief event), or undefined when it is gone. */
  event(id: string): EventsResponse["features"][number] | undefined {
    for (const s of this.sources.values())
      for (const stored of s.events)
        if (stored.props.id === id)
          return { type: "Feature", id, geometry: geometryOf(stored), properties: stored.props };
    return undefined;
  }

  /**
   * Some sources give each new warning its own segment id. Bound the old
   * names retained after those warnings disappear. Allow twice the largest
   * simultaneous feed set so a temporary outage won't reset the ids.
   * Only rotate between polls when both response caches already changed.
   * Clients refresh shapes on an epoch change, just as on a restart.
   */
  private checkSegmentIds(): void {
    let active = 0;
    for (const s of this.sources.values()) active += s.flow.length;
    this.segmentBudget = Math.max(this.segmentBudget, 2 * active);
    if (this.segmentIds.size > this.segmentBudget) {
      this.segmentIds.clear();
      this.epoch = randomUUID();
    }
  }

  private segmentId(id: string): number {
    let n = this.segmentIds.get(id);
    if (n === undefined) {
      n = this.segmentIds.size + 1;
      this.segmentIds.set(id, n);
    }
    return n;
  }

  private *flowInView(bbox: BBox | undefined, opts: FlowOptions) {
    const maxRank = opts.maxRoadClassRank ?? 99;
    for (const s of this.sources.values()) {
      if (bbox && !bboxIntersects(bbox, s.flowBoxes.bounds)) continue;
      for (let k = 0; k < s.flow.length; k++) {
        if (bbox && !boxIntersects(bbox, s.flowBoxes, k)) continue;
        const item = s.flow[k] as SnapshotFlow;
        if (roadClassRank(item.roadClass) > maxRank) continue;
        yield item;
      }
    }
  }

  /** Road shapes of the flow segments in view (see `FlowShapesResponse`). */
  flowShapes(bbox?: BBox, opts: FlowOptions = {}): FlowShapesResponse {
    const simplifyM = opts.simplifyM ?? 0;
    const round = [round3, round4, round5][flowPrecision(simplifyM) - 3] ?? round5;
    const features: FlowShapesResponse["features"] = [];
    for (const item of this.flowInView(bbox, opts)) {
      const coordinates = thinCoords(item.coords, simplifyM, round);
      features.push({
        type: "Feature",
        id: this.segmentId(item.id),
        geometry: { type: "LineString", coordinates },
        properties: { source: item.source },
      });
    }
    return { type: "FeatureCollection", epoch: this.epoch, features };
  }

  /** A failed poll can still leave a usable snapshot. Only flag a whole country when
   * every registered report feed there lacks one. We don't know each feed's footprint. */
  private reportsUnavailable(country: string): boolean {
    let found = false;
    for (const { status, snapshotAt, polled } of this.sources.values()) {
      if (status.country !== country || !status.provides?.some((p) => p !== "flow")) continue;
      if (!polled || snapshotAt !== undefined) return false;
      found = true;
    }
    return found;
  }

  /**
   * Counts of what is going on in a view and its most important reports (see
   * `TrafficSummaryResponse`): only active reports; a roadworks site that closes the road
   * counts as a closure. `center` is the point the view is about (default: its middle).
   */
  summary(
    bbox: BBox,
    center: readonly [number, number] = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2],
    topN = 10,
  ): TrafficSummaryResponse {
    const layout = (e: StoredEvent["props"]) => LAYOUT_CLOSURES.has(e.source) && !e.routable;
    const flow = { ...NO_FLOW };
    const flowAtCenter: TrafficSummaryResponse["flowAtCenter"] = {};
    const count = (counts: typeof flow, level: string) => {
      counts.segments++;
      if (level !== "free") counts[level as "moderate" | "slow" | "jam" | "closed"]++;
    };
    const central = centralBox(bbox, center);
    // a measurement drawn as several pieces ("id~1", "id~2": its road splits) counts once,
    // and at the centre if any of its pieces is there
    const measured = new Set<string>();
    const centred = new Set<string>();
    for (const s of this.sources.values()) {
      if (!bboxIntersects(bbox, s.flowBoxes.bounds)) continue;
      const country = s.status.country.toLowerCase();
      for (let k = 0; k < s.flow.length; k++) {
        if (!boxIntersects(bbox, s.flowBoxes, k)) continue;
        const item = s.flow[k] as SnapshotFlow;
        if (REPORTED_FLOW.has(item.source)) continue;
        if (!(FLOW_LEVELS as readonly string[]).includes(item.level)) continue;
        const id = item.id.replace(/~\d+$/, "");
        if (!measured.has(id)) count(flow, item.level);
        measured.add(id);
        if (centred.has(id) || !boxIntersects(central, s.flowBoxes, k)) continue;
        centred.add(id);
        flowAtCenter[country] ??= { ...NO_FLOW };
        count(flowAtCenter[country], item.level);
      }
    }
    const out: TrafficSummaryResponse = {
      flow,
      flowAtCenter,
      jams: 0,
      accidents: 0,
      closures: 0,
      roadworks: 0,
      top: [],
    };
    const country = countryAt([...center]);
    if (country && this.reportsUnavailable(country.toUpperCase()))
      out.reportsUnavailableFor = country;
    const top: StoredEvent[] = [];
    // a feed that lists one report twice (GIPOD: the same id and shape in two records)
    const seen = new Set<string>();
    for (const s of this.sources.values()) {
      if (!bboxIntersects(bbox, s.eventBoxes.bounds)) continue;
      for (let k = 0; k < s.events.length; k++) {
        if (!boxIntersects(bbox, s.eventBoxes, k)) continue;
        const stored = s.events[k] as StoredEvent;
        const e = stored.props;
        if (!e.active || seen.has(e.id)) continue;
        seen.add(e.id);
        if (e.kind === "jam" || e.kind === "slow-traffic") out.jams++;
        else if (e.kind === "accident") out.accidents++;
        // a closure the router can't use as one (one carriageway, not placed) is still one,
        // except a feed's long-standing layout (LAYOUT_CLOSURES)
        else if (e.blocking || (e.kind === "closure" && !layout(e))) out.closures++;
        else {
          // works (and layouts) are counted, not listed
          if (e.kind === "roadworks" || e.kind === "closure") out.roadworks++;
          continue;
        }
        top.push(stored);
      }
    }
    // jams by delay, then accidents, then closures
    const rank = (e: StoredEvent["props"]) =>
      e.kind === "jam" || e.kind === "slow-traffic" ? 0 : e.kind === "accident" ? 1 : 2;
    top.sort(
      (a, b) =>
        rank(a.props) - rank(b.props) || (b.props.delayMinutes ?? 0) - (a.props.delayMinutes ?? 0),
    );
    out.top = top.slice(0, topN).map((stored) => {
      const e = stored.props;
      const item: SummaryEvent = {
        id: e.id,
        source: e.source,
        kind: e.kind,
        title: e.title,
        blocking: e.blocking,
        description: e.description.slice(0, 1),
        point: midpoint(stored).coordinates,
      };
      if (e.road) item.road = e.road;
      if (e.direction) item.direction = e.direction;
      if (e.measure) item.measure = e.measure;
      if (e.rampOnly) item.rampOnly = e.rampOnly;
      if (e.delayMinutes) item.delayMinutes = e.delayMinutes;
      return item;
    });
    return out;
  }

  /** Current speeds of the same segments as `flowShapes` (see `FlowSpeedsResponse`). */
  flowSpeeds(bbox?: BBox, opts: FlowOptions = {}): FlowSpeedsResponse {
    const speeds: FlowSpeed[] = [];
    const measuredAt: FlowSpeedsResponse["measuredAt"] = {};
    for (const item of this.flowInView(bbox, opts)) {
      const level = FLOW_LEVELS.indexOf(item.level as (typeof FLOW_LEVELS)[number]);
      if (level < 0) continue;
      speeds.push([
        this.segmentId(item.id),
        Math.round(item.speedKph),
        Math.round(item.freeFlowKph ?? 0),
        level,
      ]);
      const newest = measuredAt[item.source];
      if (!newest || item.measuredAt > newest) measuredAt[item.source] = item.measuredAt;
    }
    return { epoch: this.epoch, speeds, measuredAt };
  }
}

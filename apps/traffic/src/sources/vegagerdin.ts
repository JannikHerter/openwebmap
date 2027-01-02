import type { Position, TrafficEvent } from "@openwebmap/shared";
import { describeError } from "@openwebmap/shared/errors";
import { isn93ToWgs84 } from "@openwebmap/shared/projections";
import { parseDatex3Record } from "../datex3.ts";
import {
  child,
  copyString,
  descendants,
  fetchStream,
  streamRecords,
  textOf,
  type XmlNode,
} from "../xml.ts";
import { applyItems, type Classified, kindOf } from "./situations.ts";
import {
  reportTime,
  type SourceContext,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * Road conditions and incidents of the Icelandic Road and Coastal Administration (Vegagerðin,
 * IRCA): DATEX II 3.1, no registration, CC BY 4.0.
 * https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur/datex-ii
 *
 * - RoadConditionService: the state of each of ~590 stretches of road (slippery, impassable …).
 *   The stretch is a reference into
 * - PredefinedLocationsPublicationService: their lines, names and road numbers. 4.4 MB, slow to
 *   answer and rarely changed: loaded once a day.
 * - SituationService: incidents and roadworks at a point.
 *
 * Quirks (checked 2026-12-23):
 * - `closedPermanentlyForTheWinter` (73) does **not** mean closed: its text is "Ekki í þjónustu",
 *   not serviced. Streets in the middle of Reykjavík and the road to Gullfoss carry it. Ignored.
 * - `roadClosed` (116) is closed when the text says "Ófært" (impassable, 106) or "Lokað" (closed,
 *   5). The other 5 are axle weight limits ("Ásþungi 7 tonn") on ordinary roads.
 * - The start time is the last inspection, not the beginning: highland roads are closed from
 *   October to June and "started" this morning. Their length says nothing about whether they are
 *   real, and there is no end time.
 * - Lines are in ISN93 (EPSG:3057) metres, in no driving direction.
 */

const BASE = "https://datex.vegagerdin.is";
const CONDITIONS = `${BASE}/situationpublication3_1/RoadConditionService/pullsnapshotdata`;
const INCIDENTS = `${BASE}/situationpublication3_1/SituationService/pullsnapshotdata`;
const LOCATIONS = `${BASE}/predefinedlocationspublication3_1/PredefinedLocationsPublicationService/pullsnapshotdata`;
const LOCATIONS_TTL_MS = 24 * 3600_000;
/** After a failed refresh, or when a condition names an unknown stretch: not before this. */
const LOCATIONS_RETRY_MS = 3600_000;

/** Highland tracks are drawn less closely than streets, and no other road is near them. */
const LINE_SNAP_M = 25;

export interface RoadStretch {
  name: string;
  road?: string;
  line: Position[];
}

/** One `predefinedLocationReference` of the locations file. Pure. */
export function parseStretch(node: XmlNode): { id: string; stretch: RoadStretch } | undefined {
  const id = node.attrs.id;
  const line = descendants(node, "gmlLineString")
    .filter((n) => n.attrs.srsName?.includes("3057"))
    .map((n) => gridLine(textOf(child(n, "posList"))))
    .find((l) => l.length >= 2);
  if (!id || !line) return undefined;
  const name = textOf(descendants(child(node, "predefinedLocationName"), "value")[0]) ?? "";
  const road = textOf(descendants(node, "roadNumber")[0]);
  return { id: copyString(id), stretch: { name, line, ...(road ? { road } : {}) } };
}

function gridLine(text: string | undefined): Position[] {
  const n = (text ?? "").trim().split(/\s+/).map(Number);
  const out: Position[] = [];
  for (let i = 0; i + 1 < n.length; i += 2) {
    const x = n[i] as number;
    const y = n[i + 1] as number;
    if (x > 0 && y > 0) out.push(isn93ToWgs84(x, y));
  }
  return out;
}

const CLOSED = /^(ófært|lokað)/i;
/**
 * States worth a line in the traffic reports. In winter two of three stretches are "slippery" or
 * have "spots of ice": shown, they would bury the closures.
 */
const HAZARDS = /^(flughált|þungfært|þæfingur)/i;

/** The id a condition points at. */
const stretchId = (record: XmlNode) =>
  descendants(child(record, "locationReference"), "predefinedLocationReference")[0]?.attrs.id;

/** The record's public text in one language ("Ófært" / "Impassable"). */
const textIn = (record: XmlNode, lang: string) =>
  (
    textOf(
      descendants(child(record, "generalPublicComment"), "value").find(
        (v) => v.attrs.lang === lang,
      ),
    ) ?? ""
  ).replace(/\s+/g, " ");

/** One record of the road conditions → a report, or nothing for ordinary winter roads. Pure. */
export function classifyCondition(
  node: XmlNode,
  stretches: ReadonlyMap<string, RoadStretch>,
  now: number,
): Classified | undefined {
  const record = parseDatex3Record(node, { now });
  if (!record?.active) return undefined;
  const state = textIn(node, "is");
  const english = textIn(node, "en");
  const closed = record.subtype === "roadClosed" && CLOSED.test(state);
  if (!closed && !HAZARDS.test(state)) return undefined;
  const id = stretchId(node);
  const stretch = id ? stretches.get(id) : undefined;
  if (!id || !stretch) return undefined;

  const event: TrafficEvent = {
    // one report per stretch: a stretch in two states has a record for each
    id: `vegagerdin:${id.replace(/^IRCA_PredefinedLocation_/, "")}`,
    source: "vegagerdin",
    kind: closed ? "closure" : "hazard",
    title: [stretch.name, english || state].filter(Boolean).join(" – "),
    description: [stretch.name, [state, english].filter(Boolean).join(" / ")].filter(Boolean),
    active: true,
    blocking: closed,
    cause: "poorEnvironmentConditions",
    geometry: { type: "LineString", coordinates: stretch.line },
    updatedAt: reportTime(record.versionAt, now),
  };
  if (stretch.road) event.road = stretch.road;
  if (!closed) return { event, lines: [], rampOnly: false };
  event.measure = "roadClosed";
  // not `routable`: without an end time a trip planned for July would avoid the winter's closures
  return {
    event,
    lines: [stretch.line],
    rampOnly: false,
    closure: "hard",
    maxSnapM: LINE_SNAP_M,
  };
}

/** The first sentence, shortened to a title. */
function headline(text: string): string {
  const first = /^.+?[.!](?=\s|$)/.exec(text)?.[0].replace(/\.$/, "") ?? text;
  return first.length <= 90 ? first : `${first.slice(0, 89).trimEnd()}…`;
}

/** Incidents: a point with a text, shown only. Pure. */
export function classifyIncident(node: XmlNode, now: number): Classified | undefined {
  const record = parseDatex3Record(node, { now });
  if (!record?.active || !record.point) return undefined;
  const text = textIn(node, "en") || textIn(node, "is");
  const event: TrafficEvent = {
    id: `vegagerdin:${record.id}`,
    source: "vegagerdin",
    kind: kindOf(record),
    title: headline(text) || record.type,
    description: record.comments,
    active: true,
    blocking: false,
    geometry: { type: "Point", coordinates: record.point },
    updatedAt: reportTime(record.versionAt, now),
  };
  if (record.type === "MaintenanceWorks") event.measure = record.type;
  if (record.startsAt) event.startsAt = record.startsAt;
  if (record.endsAt) event.endsAt = record.endsAt;
  return { event, lines: [], rampOnly: false };
}

export function createVegagerdinSource(): TrafficSource {
  let table: { at: number; stretches: Map<string, RoadStretch> } | undefined;
  let triedAt = Number.NEGATIVE_INFINITY;

  async function loadStretches(ctx: SourceContext, ttlMs = LOCATIONS_TTL_MS) {
    const now = ctx.now();
    if (table && (now - table.at < ttlMs || now - triedAt < LOCATIONS_RETRY_MS))
      return table.stretches;
    triedAt = now;
    const stretches = new Map<string, RoadStretch>();
    try {
      const stream = await fetchStream(LOCATIONS, { userAgent: ctx.userAgent });
      await streamRecords(stream, "predefinedLocationReference", (node) => {
        const parsed = parseStretch(node);
        if (parsed) stretches.set(parsed.id, parsed.stretch);
      });
      if (!stretches.size) throw new Error("no usable stretches");
    } catch (err) {
      if (!table) throw new Error(`Vegagerðin locations: ${describeError(err)}`);
      ctx.log(`vegagerdin: keeping the old locations: ${describeError(err)}`);
      return table.stretches;
    }
    ctx.log(`vegagerdin: ${stretches.size} stretches of road loaded`);
    table = { at: ctx.now(), stretches };
    return stretches;
  }

  return {
    info: {
      id: "vegagerdin",
      name: "Vegagerðin – road conditions",
      country: "IS",
      publisher: "Vegagerðin (Icelandic Road and Coastal Administration)",
      license: "CC BY 4.0",
      attribution: "Vegagerðin / IRCA, road conditions (CC BY 4.0)",
      homepage: "https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur/datex-ii",
      provides: ["events", "closures"],
      // changed within the minute, but an answer takes the server 7–9 s
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const nodes: XmlNode[] = [];
      await streamRecords(
        await fetchStream(CONDITIONS, { userAgent: ctx.userAgent }),
        "situationRecord",
        (node) => nodes.push(node),
      );
      let stretches = await loadStretches(ctx);
      // a stretch added since: look again, at most once an hour
      if (nodes.some((n) => !stretches.has(stretchId(n) ?? "")))
        stretches = await loadStretches(ctx, LOCATIONS_RETRY_MS);
      const byId = new Map<string, Classified>();
      for (const node of nodes) {
        const item = classifyCondition(node, stretches, now);
        const known = item && byId.get(item.event.id);
        if (item && !known?.closure) byId.set(item.event.id, item);
      }
      const items = [...byId.values()];
      await streamRecords(
        await fetchStream(INCIDENTS, { userAgent: ctx.userAgent }),
        "situationRecord",
        (node) => {
          const item = classifyIncident(node, now);
          if (item) items.push(item);
        },
      );
      return applyItems(items, ctx, "vegagerdin");
    },
  };
}

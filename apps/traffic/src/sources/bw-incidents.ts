import type { Position, TrafficEvent } from "@openwebmap/shared";
import { inPeriods, SUBTYPE_FIELDS } from "../datex3.ts";
import {
  child,
  childrenNamed,
  descendants,
  fetchStream,
  numberOf,
  path,
  streamRecords,
  textOf,
  type XmlNode,
} from "../xml.ts";
import { LMS_CAUSES, lmsKind, lmsText, lmsTrust, oneLaneAlternating, rampText } from "./lms.ts";
import { BLOCKING_TYPES } from "./ndw-closures.ts";
import { applyItems, type Classified, jamSpeedKph } from "./situations.ts";
import { reportTime, type SourceSnapshot, type TrafficSource } from "./types.ts";

/**
 * Traffic reports of Baden-Württemberg's police traffic reporting office (Landesmeldestelle
 * BW, with the Stuttgart traffic control centre IVLZ): closures, jams, accidents, hazards on
 * all roads, motorways included. DATEX II v2 SituationPublication via MobiData BW. Open, no
 * registration, Datenlizenz Deutschland – Namensnennung 2.0.
 * https://mobidata-bw.de/dataset/meldung
 *
 * Shape of the feed: one `situation` per report, its records per direction (`….0`, `….1`, the
 * opposite direction as `…_OPP.0`, …): the closure (`RoadOrCarriagewayOrLaneManagement`), the
 * works or event behind it, a queue (`AbnormalTraffic`). Every record has its line as
 * `linearByCoordinates` (start, numbered intermediate points, end) in its driving direction,
 * so a closure covers exactly the directions it has records for. Texts: see `lms.ts`.
 *
 * Quirks:
 * - Cleared reports stay in the feed for a while ("Straße wieder frei", `suspended` and
 *   `cancel`): left out.
 * - Records have no overall end, only a `validPeriod` with the end.
 * - `AbnormalTraffic` records without a type sit next to closures (the detour traffic): shown
 *   with the report, they don't slow the road.
 */

const URL = "https://api.mobidata-bw.de/datasets/traffic/incidents/incidents_lmsbw.datex2.xml";

const SUBTYPES = [
  ...SUBTYPE_FIELDS,
  "authorityOperationType",
  "publicEventType",
  "infrastructureDamageType",
  "drivingConditionType",
];

const typeOf = (r: XmlNode) => {
  const t = r.attrs.type ?? "";
  return t.slice(t.indexOf(":") + 1);
};

function subtypeOf(r: XmlNode): string | undefined {
  for (const field of SUBTYPES) {
    const value = textOf(child(r, field));
    if (value) return value;
  }
  return undefined;
}

const cleared = (r: XmlNode) =>
  textOf(path(r, "validity", "validityStatus")) === "suspended" ||
  textOf(path(r, "management", "lifeCycleManagement", "cancel")) === "true";

function coordinate(node: XmlNode | undefined): Position | undefined {
  const lat = numberOf(child(node, "latitude"));
  const lon = numberOf(child(node, "longitude"));
  return lat !== undefined && lon !== undefined && (lat || lon) ? [lon, lat] : undefined;
}

/** The record's line in driving direction (`linearByCoordinates`); empty without one. */
export function lineOf(record: XmlNode): Position[] {
  const line = descendants(child(record, "groupOfLocations"), "linearByCoordinates")[0];
  if (!line) return [];
  const between = childrenNamed(line, "intermediate")
    .map((n) => ({ i: Number(n.attrs.index), at: coordinate(child(n, "pointCoordinates")) }))
    .filter((p): p is { i: number; at: Position } => !!p.at)
    .sort((a, b) => a.i - b.i)
    .map((p) => p.at);
  const start = coordinate(child(line, "start"));
  const end = coordinate(child(line, "end"));
  const points = [start, ...between, end].filter((p): p is Position => !!p);
  return points.length >= 2 ? points : [];
}

const pointOf = (record: XmlNode) =>
  coordinate(path(record, "groupOfLocations", "locationForDisplay"));

/** The report's text (comment type `description`), not the shorter location line. */
function descriptionOf(record: XmlNode): string | undefined {
  for (const c of childrenNamed(record, "generalPublicComment")) {
    if (textOf(child(c, "commentType")) === "description")
      return textOf(path(c, "comment", "values", "value"));
  }
  return undefined;
}

function period(record: XmlNode): { startsAt?: string; endsAt?: string } {
  const spec = path(record, "validity", "validityTimeSpecification");
  const startsAt = textOf(child(spec, "overallStartTime"));
  const ends = childrenNamed(spec, "validPeriod")
    .map((p) => textOf(child(p, "endOfPeriod")))
    .filter((e): e is string => !!e && Number.isFinite(Date.parse(e)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const endsAt = textOf(child(spec, "overallEndTime")) ?? ends[ends.length - 1];
  return { ...(startsAt ? { startsAt } : {}), ...(endsAt ? { endsAt } : {}) };
}

const inForce = (r: XmlNode, now: number) =>
  inPeriods(child(child(r, "validity"), "validityTimeSpecification"), now);

/** One `situation` → one report, with the lines to close or slow down. Pure, unit-tested. */
export function parseBwIncident(situation: XmlNode, now: number): Classified | undefined {
  const records = childrenNamed(situation, "situationRecord").filter(
    (r) => r.attrs.id && r.attrs.type && !cleared(r),
  );
  if (!records.length) return undefined;
  const closing = records.filter(
    (r) =>
      typeOf(r) === "RoadOrCarriagewayOrLaneManagement" && BLOCKING_TYPES.has(subtypeOf(r) ?? ""),
  );
  const jamKphOf = (r: XmlNode) => jamSpeedKph({ type: typeOf(r), subtype: subtypeOf(r) });
  const jams = records.filter((r) => jamKphOf(r) !== undefined);
  const behind = records.find((r) => typeOf(r) in LMS_CAUSES);
  const lead = closing[0] ?? jams[0] ?? behind ?? (records[0] as XmlNode);

  const raw = descriptionOf(lead) ?? records.map(descriptionOf).find(Boolean) ?? "";
  const text = lmsText(raw);
  // one lane closed, traffic taking turns through the other: works in the way, the road open
  const alternating = closing.length > 0 && oneLaneAlternating(raw);
  const closures = alternating ? [] : closing;
  const affecting = new Set(closures.length ? closures : jams);
  const allLines: Position[][] = [];
  const lines: Position[][] = [];
  let fallback: Position[] | undefined;
  for (const record of records) {
    const line = lineOf(record);
    if (!line.length) continue;
    fallback ??= line;
    if (!affecting.has(record)) continue;
    allLines.push(line);
    if (inForce(record, now)) lines.push(line);
  }
  const shown = allLines[0] ?? fallback;
  const point = pointOf(lead);
  if (!shown && !point) return undefined;
  const { startsAt, endsAt } = period(lead);
  const cause = behind ? LMS_CAUSES[typeOf(behind)] : undefined;
  const id = `bw-incidents:${(situation.attrs.id ?? lead.attrs.id ?? "").replace(/\s+/g, " ")}`;
  const active = records.some((r) => inForce(r, now));

  const event: TrafficEvent = {
    id,
    source: "bw-incidents",
    kind: closures.length
      ? "closure"
      : alternating
        ? "roadworks"
        : lmsKind(typeOf(lead), subtypeOf(lead)),
    title: text.title || "Verkehrsmeldung",
    description: text.description,
    active,
    blocking: false,
    geometry: shown
      ? { type: "LineString", coordinates: shown }
      : { type: "Point", coordinates: point as Position },
    updatedAt: reportTime(textOf(child(lead, "situationRecordVersionTime")), now),
  };
  if (text.road) event.road = text.road;
  if (cause) event.cause = cause;
  if (startsAt) event.startsAt = startsAt;
  if (endsAt) event.endsAt = endsAt;

  const rampOnly = rampText(text.description);
  if (rampOnly) event.rampOnly = true;

  if (closures.length) {
    const trust = lmsTrust(
      id,
      cause,
      Date.parse(startsAt ?? ""),
      Date.parse(endsAt ?? ""),
      raw,
      now,
    );
    const closes = lines.length > 0;
    event.blocking = closes && trust === "hard";
    if (closes && trust === "soft") event.penalized = true;
    if (trust === "hard" && allLines.length) event.routable = true;
    return {
      event,
      lines,
      allLines,
      rampOnly,
      oneWay: true,
      ...(closes ? { closure: trust } : {}),
      ...(text.road ? { road: { number: text.road } } : {}),
    };
  }
  const speeds = jams
    .filter((r) => inForce(r, now))
    .map(jamKphOf)
    .filter((v): v is number => v !== undefined);
  if (speeds.length && lines.length)
    return { event, lines, rampOnly, oneWay: true, jamKph: Math.min(...speeds) };
  return { event, lines: [], rampOnly };
}

export function createBwIncidentsSource(): TrafficSource {
  return {
    info: {
      id: "bw-incidents",
      name: "Verkehrsmeldungen Baden-Württemberg (Landesmeldestelle)",
      country: "DE",
      publisher: "Ministerium für Verkehr Baden-Württemberg (MobiData BW)",
      license: "Datenlizenz Deutschland – Namensnennung 2.0",
      attribution: "© Ministerium für Verkehr Baden-Württemberg, MobiData BW (dl-de/by-2-0)",
      homepage: "https://mobidata-bw.de/dataset/meldung",
      provides: ["events", "closures"],
      // live reports; ~45 KB gzipped per poll
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const items: Classified[] = [];
      const stream = await fetchStream(URL, { userAgent: ctx.userAgent });
      await streamRecords(stream, "situation", (situation) => {
        const item = parseBwIncident(situation, now);
        if (item) items.push(item);
      });
      return applyItems(items, ctx, "bw-incidents");
    },
  };
}

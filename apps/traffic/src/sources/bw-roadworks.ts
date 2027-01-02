import type { Position, TrafficEvent } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import {
  child,
  childrenNamed,
  descendants,
  fetchStream,
  path,
  streamRecords,
  textOf,
  type XmlNode,
} from "../xml.ts";
import {
  BLOCKING_TYPES,
  closureEdges,
  inPeriods,
  type NdwClosure,
  parsePosList,
  placeScheduled,
  RAMPS,
  TITLES,
  trustOf,
} from "./ndw-closures.ts";
import {
  emptySnapshot,
  mapConcurrent,
  reportTime,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * Roadworks and closures on Baden-Württemberg's federal, state and district roads (BEMaS,
 * Straßenbauverwaltung BW), DATEX II v2 SituationPublication via MobiData BW. Open, no
 * registration, Datenlizenz Deutschland – Namensnennung 2.0. Motorways are not in this file
 * (the `autobahn` source has them).
 * https://mobidata-bw.de/dataset/baustelleninformationen-baden-wurttemberg
 *
 * Shape of the feed: one `situation` per site, holding per stretch of road
 *   `<id>`                   MaintenanceWorks / ConstructionWorks (texts, impact)
 *   `<id>-sperrung`          RoadOrCarriagewayOrLaneManagement (the closure itself)
 *   `<id>-gegen`             the works in the opposite direction
 *   `<id>-gegen-sperrung`    the closure in the opposite direction
 * Every record carries its own GML line ("lat lon …"), drawn in its driving direction
 * (`directionRelativeOnLinearSection` = aligned), so a closure covers exactly the directions
 * it has records for.
 *
 * Quirks:
 * - Many "gegen" lines are drawn the same way as the forward line; they are turned round.
 * - Night closures come as many `validPeriod`s inside one overall period: only the periods
 *   close the road (the GeoJSON export of the same data drops them, hence DATEX II).
 * - Some closures are entered for years (permanent barriers); like NDW's, records of a year
 *   or more only get the penalty.
 * - Closures at a point (no line) are shown but can't be placed on the road network.
 */

const URL = "https://api.mobidata-bw.de/datasets/traffic/roadworks/roadworks_svzbw.datex2.xml";

/** Works record types → the cause the app translates (`causeLabel`). */
const CAUSES: Record<string, string> = {
  MaintenanceWorks: "roadMaintenance",
  ConstructionWorks: "constructionWork",
};

/** English fallback titles; the app shows the translated measure. */
const WORKS_TITLES: Record<string, string> = {
  MaintenanceWorks: "Maintenance works",
  ConstructionWorks: "Construction works",
};

const isWorks = (r: XmlNode) => !!r.attrs.type && r.attrs.type in CAUSES;
const isManagement = (r: XmlNode) => r.attrs.type === "RoadOrCarriagewayOrLaneManagement";

/**
 * The stretch of road a record belongs to: its id without the direction/closure suffixes
 * ("-gegen", "-sperrung", "-0-sperrung" for the first of several point closures). The id's
 * own parts are long numbers, the closure index a short one.
 */
export function baseId(recordId: string): string {
  return recordId.replace(/(-gegen)?((-\d{1,3})?-sperrung)?$/, "");
}

const isReverse = (recordId: string) => /-gegen((-\d{1,3})?-sperrung)?$/.test(recordId);

/** The record's line in its driving direction; empty for point locations. */
function lineOf(record: XmlNode): Position[] {
  const locations = child(record, "groupOfLocations");
  const line = descendants(locations, "posList")
    .map((n) => parsePosList(n.text))
    .find((l) => l.length >= 2);
  if (!line) return [];
  const direction = textOf(descendants(locations, "directionRelativeOnLinearSection")[0]);
  return direction === "opposite" ? [...line].reverse() : line;
}

function pointOf(record: XmlNode): Position | undefined {
  const display = path(record, "groupOfLocations", "locationForDisplay");
  const lat = Number(textOf(child(display, "latitude")));
  const lon = Number(textOf(child(display, "longitude")));
  return Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon) ? [lon, lat] : undefined;
}

/** Texts of the works record: name, kind of works, then the signposted detours. */
function comments(record: XmlNode | undefined): string[] {
  const named = (type: string) =>
    childrenNamed(record, "generalPublicComment")
      .filter(
        (c) => textOf(path(c, "commentExtension", "commentExtended", "commentType2")) === type,
      )
      .map((c) =>
        textOf(path(c, "comment", "values", "value"))
          ?.trim()
          .slice(0, 500),
      )
      .filter((s): s is string => !!s);
  const [name] = named("roadworksName");
  const [type] = named("roadworksType");
  const detours = named("routeRecommendation").map((d) => `Umleitung: ${d}`);
  // "Bauphase" (construction phase) says nothing on its own
  const lines = [name !== "Bauphase" ? name : undefined, type, ...detours];
  return [...new Set(lines.filter((s): s is string => !!s))];
}

function roadOf(record: XmlNode | undefined): string | undefined {
  return textOf(descendants(child(record, "groupOfLocations"), "roadNumber")[0]);
}

const recordActive = (record: XmlNode, now: number) => {
  const validity = child(record, "validity");
  // "suspended" = the measure exists but is currently not in force
  return textOf(child(validity, "validityStatus")) !== "suspended" && inPeriods(validity, now);
};

/** Whether two lines run in opposite directions: the sign of their dot product. */
function runsAgainst(one: readonly Position[], other: readonly Position[]): boolean {
  const squared = (p?: Position, q?: Position) => (p && q ? distanceM(p, q) ** 2 : 0);
  return (
    squared(one[0], other.at(-1)) + squared(one.at(-1), other[0]) <
    squared(one[0], other[0]) + squared(one.at(-1), other.at(-1))
  );
}

/**
 * One `situation` → its closures (with the lines to close, one per closed direction) and its
 * roadworks without a closure (display only). Pure, unit-tested.
 */
export function parseBwSituation(situation: XmlNode, now: number): NdwClosure[] {
  const records = childrenNamed(situation, "situationRecord").filter((r) => r.attrs.id);
  const works = new Map<string, XmlNode>();
  const closures = new Map<string, XmlNode[]>();
  for (const r of records) {
    const id = r.attrs.id as string;
    if (isWorks(r) && !isReverse(id)) works.set(baseId(id), r);
    const type = textOf(child(r, "roadOrCarriagewayOrLaneManagementType")) ?? "";
    if (isManagement(r) && BLOCKING_TYPES.has(type)) {
      const list = closures.get(baseId(id)) ?? [];
      list.push(r);
      closures.set(baseId(id), list);
    }
  }
  // the works record of the opposite direction stands in for a missing forward one, and a
  // lane layout (`newRoadworksLayout`) for a site that has no works record at all
  for (const r of records) {
    const id = r.attrs.id as string;
    if (isWorks(r) && !works.has(baseId(id))) works.set(baseId(id), r);
  }
  for (const r of records) {
    const id = r.attrs.id as string;
    if (isManagement(r) && !closures.has(baseId(id)) && !works.has(baseId(id)))
      works.set(baseId(id), r);
  }

  const out: NdwClosure[] = [];
  for (const [base, list] of closures) {
    const work = works.get(base);
    const forward = list.filter((r) => !isReverse(r.attrs.id as string));
    const reverse = list.filter((r) => isReverse(r.attrs.id as string));
    const forwardLine = forward.map(lineOf).find((l) => l.length >= 2);
    const directed = (r: XmlNode): Position[] => {
      const line = lineOf(r);
      if (!forwardLine || line.length < 2 || !isReverse(r.attrs.id as string)) return line;
      // a "gegen" line drawn like the forward one: turn it round
      return runsAgainst(line, forwardLine) ? line : line.toReversed();
    };
    const ordered = [...forward, ...reverse];
    const first = ordered[0] as XmlNode;
    const type = textOf(child(first, "roadOrCarriagewayOrLaneManagementType")) as string;
    const mandatory = ordered.every((r) => textOf(child(r, "complianceOption")) === "mandatory");
    const activeRecords = ordered.filter((r) => recordActive(r, now));
    const active = activeRecords.length > 0;
    // only directions in force now are closed
    const lines = activeRecords.map(directed).filter((l) => l.length >= 2);
    const allLines = ordered.map(directed).filter((l) => l.length >= 2);

    const spec = path(child(first, "validity"), "validityTimeSpecification");
    const startsAt = textOf(child(spec, "overallStartTime"));
    const endsAt = textOf(child(spec, "overallEndTime"));
    // (a German road authority's: real however long)
    const trust = trustOf(
      base,
      undefined,
      undefined,
      Date.parse(startsAt ?? ""),
      Date.parse(endsAt ?? ""),
      true,
    );
    const carriageways = ordered
      .flatMap((r) => descendants(child(r, "groupOfLocations"), "carriageway"))
      .map((n) => textOf(n))
      .filter((v): v is string => !!v);
    const rampOnly = carriageways.length > 0 && carriageways.every((c) => RAMPS.has(c));
    const closes = active && mandatory && lines.length > 0;
    const shown = allLines[0];
    const point = pointOf(first);
    if (!shown && !point) continue;
    const workType = work?.attrs.type;

    const event: TrafficEvent = {
      id: `bw-roadworks:${base}`,
      source: "bw-roadworks",
      kind: "closure",
      title: `${TITLES[type] ?? "Road closed"}${rampOnly ? " (ramp)" : ""}`,
      description: comments(work),
      measure: type,
      active,
      blocking: closes && trust === "hard",
      geometry: shown
        ? { type: "LineString", coordinates: shown }
        : { type: "Point", coordinates: point as Position },
      updatedAt: reportTime(textOf(child(first, "situationRecordVersionTime")), now),
    };
    const road = roadOf(first) ?? roadOf(work);
    if (road) event.road = road;
    if (closes && trust === "soft") event.penalized = true;
    if (mandatory && allLines.length > 0 && trust === "hard") event.routable = true;
    if (workType && CAUSES[workType]) event.cause = CAUSES[workType];
    if (rampOnly) event.rampOnly = true;
    if (!mandatory) event.advisory = true;
    if (startsAt) event.startsAt = startsAt;
    if (endsAt) event.endsAt = endsAt;
    out.push({
      event,
      lines,
      allLines,
      rampOnly,
      ...(road ? { road: { number: road } } : {}),
    });
  }

  // roadworks that don't close the road: shown, not routed
  for (const [base, work] of works) {
    if (closures.has(base)) continue;
    const line = lineOf(work);
    const point = pointOf(work);
    if (line.length < 2 && !point) continue;
    const spec = path(child(work, "validity"), "validityTimeSpecification");
    const type = work.attrs.type as string;
    const event: TrafficEvent = {
      id: `bw-roadworks:${base}`,
      source: "bw-roadworks",
      kind: "roadworks",
      title: WORKS_TITLES[type] ?? "Roadworks",
      description: comments(work),
      measure: type,
      active: recordActive(work, now),
      blocking: false,
      geometry:
        line.length >= 2
          ? { type: "LineString", coordinates: line }
          : { type: "Point", coordinates: point as Position },
      updatedAt: reportTime(textOf(child(work, "situationRecordVersionTime")), now),
    };
    const road = roadOf(work);
    if (road) event.road = road;
    const startsAt = textOf(child(spec, "overallStartTime"));
    const endsAt = textOf(child(spec, "overallEndTime"));
    if (startsAt) event.startsAt = startsAt;
    if (endsAt) event.endsAt = endsAt;
    out.push({ event, lines: [], rampOnly: false });
  }
  return out;
}

export function createBwRoadworksSource(): TrafficSource {
  return {
    info: {
      id: "bw-roadworks",
      name: "Baustelleninformationen Baden-Württemberg (BEMaS)",
      country: "DE",
      publisher: "Ministerium für Verkehr Baden-Württemberg (MobiData BW)",
      license: "Datenlizenz Deutschland – Namensnennung 2.0",
      attribution: "© Ministerium für Verkehr Baden-Württemberg, MobiData BW (dl-de/by-2-0)",
      homepage: "https://mobidata-bw.de/dataset/baustelleninformationen-baden-wurttemberg",
      provides: ["events", "closures"],
      // planned works; ~1 MB gzipped (23 MB of XML) per poll
      pollIntervalS: 900,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const items: NdwClosure[] = [];
      const stream = await fetchStream(URL, { userAgent: ctx.userAgent });
      await streamRecords(stream, "situation", (situation) => {
        items.push(...parseBwSituation(situation, now));
      });

      const snapshot = emptySnapshot();
      snapshot.events = items.map((c) => c.event);
      snapshot.itemCount = items.length;
      let matchErrors = 0;
      await mapConcurrent(
        items.filter((c) => c.event.blocking || c.event.penalized),
        4,
        async (closure) => {
          const { edges, applied, errors } = await closureEdges(closure, ctx.matcher, {
            oneWay: true,
          });
          matchErrors += errors;
          for (const [id, speed] of edges) {
            // a hard closure from another record on the same edge wins over a penalty
            if (snapshot.edgeSpeeds.get(id)?.closed) continue;
            snapshot.edgeSpeeds.set(id, speed);
          }
          if (applied) snapshot.matchedCount++;
          else snapshot.unmatched.push(closure.event.id);
        },
      );
      await placeScheduled(items, ctx.matcher, () => ({ oneWay: true }));
      if (matchErrors) ctx.log(`bw-roadworks: ${matchErrors} map-matching requests failed`);
      return snapshot;
    },
  };
}

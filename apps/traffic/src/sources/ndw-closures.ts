import type { Position, TrafficEvent } from "@openwebmap/shared";
import { lineLengthM, thinLine } from "../polyline.ts";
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
import { emptySnapshot, mapConcurrent, type SourceSnapshot, type TrafficSource } from "./types.ts";

/**
 * NDW temporary traffic measures — closures (Netherlands), DATEX II v3 SituationPublication.
 * https://opendata.ndw.nu/tijdelijke_verkeersmaatregelen_afsluitingen.xml.gz
 *
 * Locations are GML LineStrings ("lat lon lat lon ..."), so no location tables are needed.
 */

const URL = "https://opendata.ndw.nu/tijdelijke_verkeersmaatregelen_afsluitingen.xml.gz";

const BLOCKING_TYPES = new Set(["carriagewayClosures", "roadClosed"]);
const RAMPS = new Set(["entrySlipRoad", "exitSlipRoad"]);

export interface NdwClosure {
  event: TrafficEvent;
  /** All linear locations of the record (each matched separately). */
  lines: Position[][];
  rampOnly: boolean;
}

function parsePosList(text: string | undefined): Position[] {
  if (!text) return [];
  const n = text.trim().split(/\s+/).map(Number);
  const out: Position[] = [];
  for (let i = 0; i + 1 < n.length; i += 2) {
    const lat = n[i] as number;
    const lon = n[i + 1] as number;
    if (Number.isFinite(lat) && Number.isFinite(lon)) out.push([lon, lat]);
  }
  return out;
}

function inPeriods(validity: XmlNode | undefined, now: number): boolean {
  const spec = path(validity, "validityTimeSpecification");
  const start = Date.parse(textOf(path(spec, "overallStartTime")) ?? "");
  const end = Date.parse(textOf(path(spec, "overallEndTime")) ?? "");
  if (Number.isFinite(start) && now < start) return false;
  if (Number.isFinite(end) && now >= end) return false;
  const periods = childrenNamed(spec, "validPeriod");
  if (!periods.length) return true;
  return periods.some((p) => {
    const a = Date.parse(textOf(child(p, "startOfPeriod")) ?? "");
    const b = Date.parse(textOf(child(p, "endOfPeriod")) ?? "");
    return (!Number.isFinite(a) || a <= now) && (!Number.isFinite(b) || now < b);
  });
}

const TITLES: Record<string, string> = {
  carriagewayClosures: "Rijbaanafsluiting",
  roadClosed: "Wegafsluiting",
  laneClosures: "Rijstrookafsluiting",
};

/** Parses one `situationRecord`. Pure, unit-tested. */
export function parseClosureRecord(record: XmlNode, now: number): NdwClosure | undefined {
  if (!record.attrs.type?.endsWith("RoadOrCarriagewayOrLaneManagement")) return undefined;
  const recordId = record.attrs.id;
  if (!recordId) return undefined;
  const type = textOf(child(record, "roadOrCarriagewayOrLaneManagementType")) ?? "";
  if (!(type in TITLES)) return undefined;

  const lines = descendants(child(record, "locationReference"), "posList")
    .map((n) => parsePosList(n.text))
    .filter((l) => l.length >= 2);
  const first = lines[0];
  if (!first) return undefined;

  const carriageways = descendants(child(record, "locationReference"), "carriageway")
    .map((n) => textOf(n))
    .filter((v): v is string => !!v && v !== "");
  const rampOnly = carriageways.length > 0 && carriageways.every((c) => RAMPS.has(c));

  const validity = child(record, "validity");
  const spec = path(validity, "validityTimeSpecification");
  const active = inPeriods(validity, now);
  const sourceName = textOf(path(record, "source", "sourceName", "values", "value"));
  const cause = textOf(path(record, "cause", "causeType"));
  const startsAt = textOf(path(spec, "overallStartTime"));
  const endsAt = textOf(path(spec, "overallEndTime"));

  const event: TrafficEvent = {
    id: `ndw-closures:${recordId}`,
    source: "ndw-closures",
    kind: BLOCKING_TYPES.has(type) ? "closure" : "roadworks",
    title: `${TITLES[type]}${rampOnly ? " (afrit/oprit)" : ""}${sourceName ? ` – ${sourceName}` : ""}`,
    description: [
      cause ? `Oorzaak: ${cause}` : "",
      carriageways.length ? `Rijbaan: ${carriageways.join(", ")}` : "",
    ].filter(Boolean),
    active,
    blocking: active && BLOCKING_TYPES.has(type),
    geometry: { type: "LineString", coordinates: first },
    updatedAt: new Date(now).toISOString(),
  };
  if (startsAt) event.startsAt = startsAt;
  if (endsAt) event.endsAt = endsAt;
  return { event, lines, rampOnly };
}

export function createNdwClosuresSource(): TrafficSource {
  return {
    info: {
      id: "ndw-closures",
      name: "NDW – tijdelijke afsluitingen (closures)",
      country: "NL",
      publisher: "Nationaal Dataportaal Wegverkeer (NDW)",
      license: "NDW open data terms (free reuse, attribution)",
      attribution: "© NDW",
      homepage: "https://opendata.ndw.nu",
      provides: ["events", "closures"],
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const closures: NdwClosure[] = [];
      const stream = await fetchStream(URL, { userAgent: ctx.userAgent });
      await streamRecords(stream, "situationRecord", (record) => {
        const c = parseClosureRecord(record, now);
        if (c) closures.push(c);
      });

      const snapshot = emptySnapshot();
      snapshot.events = closures.map((c) => c.event);
      snapshot.itemCount = closures.length;
      let matchErrors = 0;

      await mapConcurrent(
        closures.filter((c) => c.event.blocking),
        4,
        async (closure) => {
          let matchedAny = false;
          for (const line of closure.lines) {
            const coords = thinLine(line, 15);
            try {
              const match = await ctx.matcher.match({
                coords,
                expectedLengthM: lineLengthM(coords),
              });
              if (!match) continue;
              matchedAny = true;
              for (const edge of match.edges) {
                if (closure.rampOnly && edge.use !== "ramp" && edge.use !== "turn_channel")
                  continue;
                snapshot.edgeSpeeds.set(edge.id, {
                  speedKph: 0,
                  closed: true,
                  origin: closure.event.id,
                });
              }
            } catch {
              matchErrors++;
            }
          }
          if (matchedAny) snapshot.matchedCount++;
        },
      );
      if (matchErrors) ctx.log(`ndw-closures: ${matchErrors} map-matching requests failed`);
      return snapshot;
    },
  };
}

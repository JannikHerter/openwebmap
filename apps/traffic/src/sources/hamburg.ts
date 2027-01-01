import type { Position, TrafficEvent } from "@openwebmap/shared";
import {
  bothDirections,
  LMS_CAUSES,
  lmsKind,
  lmsText,
  lmsTrust,
  oneDirection,
  oneLaneAlternating,
  rampText,
} from "./lms.ts";
import { BLOCKING_TYPES } from "./ndw-closures.ts";
import { applyItems, type Classified, days, jamSpeedKph } from "./situations.ts";
import type { SourceSnapshot, TrafficSource } from "./types.ts";

/**
 * Traffic reports of the Hamburg police traffic reporting office (Landesmeldestelle der
 * Polizei Hamburg): closures, roadworks, jams, accidents in Hamburg and on the motorways
 * around it. WFS (GeoJSON) of the city's Urban Data Platform. Open, no registration,
 * Datenlizenz Deutschland – Namensnennung 2.0.
 * https://metaver.de/trefferanzeige?docuuid=4ADDBB29-154D-40FF-B5BC-D6E86D890658
 *
 * The layer `meldungen_linien` is an archive. One feature per report: `art`/`art_detail` are
 * DATEX II record types, `description` the text of `lms.ts`, `start`/`end` UTC without a zone.
 *
 * Quirks:
 * - WFS lines run in driving direction. The same reports from api.hamburg.de (OGC API
 *   Features) ran backwards, so only that earlier reader had to reverse them.
 * - One line per report, also "in beiden Richtungen": those close the way back too (see
 *   `closureEdges`), as do reports whose first line names no direction.
 * - `end` is also when a report stopped being sent: cleared reports drop out of the filter.
 * - Weekend or night closures say so only in the text: penalty only (`lmsTrust`).
 */

const WFS = "https://geodienste.hamburg.de/wfs_verkehrsinformation";
// A few hundred reports are current. The WFS doesn't advertise paging. Ask for one extra
// so a truncated archive response can't replace the last complete snapshot.
const MAX_REPORTS = 5000;

export interface HamburgFeature {
  type: "Feature";
  properties: {
    id?: string;
    status?: string;
    description?: string;
    art?: string;
    art_detail?: string;
    start?: string;
    end?: string;
  };
  geometry: { type: string; coordinates: unknown } | null;
}

/** Reports in force now or starting in the next week, in WGS84. */
export function hamburgUrl(now: number): string {
  const query = new URLSearchParams({
    SERVICE: "WFS",
    VERSION: "2.0.0",
    REQUEST: "GetFeature",
    typeNames: "de.hh.up:meldungen_linien",
    outputFormat: "application/geo+json",
    srsName: "EPSG:4326",
    count: String(MAX_REPORTS + 1),
    FILTER:
      '<fes:Filter xmlns:fes="http://www.opengis.net/fes/2.0"><fes:And>' +
      "<fes:PropertyIsGreaterThan><fes:ValueReference>end</fes:ValueReference>" +
      `<fes:Literal>${new Date(now).toISOString()}</fes:Literal></fes:PropertyIsGreaterThan>` +
      "<fes:PropertyIsLessThan><fes:ValueReference>start</fes:ValueReference>" +
      `<fes:Literal>${new Date(now + days(7)).toISOString()}</fes:Literal></fes:PropertyIsLessThan>` +
      "</fes:And></fes:Filter>",
  });
  return `${WFS}?${query}`;
}

/** "2027-12-31T22:59:00" (UTC) → epoch ms; NaN when missing. */
const utc = (s: string | undefined) => (s ? Date.parse(`${s}Z`) : Number.NaN);

function lineOf(f: HamburgFeature): Position[] {
  if (f.geometry?.type !== "LineString" || !Array.isArray(f.geometry.coordinates)) return [];
  return (f.geometry.coordinates as unknown[])
    .filter(
      (p): p is Position => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]),
    )
    .map(([lon, lat]) => [lon, lat] as Position);
}

/** The WFS features → reports, one per report id. Pure, unit-tested. */
export function parseHamburgFeatures(features: HamburgFeature[], now: number): Classified[] {
  const byId = new Map<string, HamburgFeature[]>();
  for (const f of features) {
    const id = f.properties?.id;
    if (!id) continue;
    const list = byId.get(id) ?? [];
    list.push(f);
    byId.set(id, list);
  }

  const out: Classified[] = [];
  for (const [reportId, list] of byId) {
    const p = (list[0] as HamburgFeature).properties;
    const lines = list.map(lineOf).filter((l) => l.length >= 2);
    const shown = lines[0];
    if (!shown) continue;
    const raw = p.description ?? "";
    const text = lmsText(raw);
    const type = p.art ?? "";
    const subtype = p.art_detail || undefined;
    const start = utc(p.start);
    const end = utc(p.end);
    // The WFS filter requires both dates. Never treat a bad timestamp as an open-ended closure.
    if (!(end > now && start < now + days(7) && start < end)) continue;
    const active = start <= now;
    const closing =
      type === "RoadOrCarriagewayOrLaneManagement" && BLOCKING_TYPES.has(subtype ?? "");
    // one lane closed, traffic taking turns through the other: works in the way, the road open
    const alternating = closing && oneLaneAlternating(raw);
    const closure = closing && !alternating;
    const cause = LMS_CAUSES[type];
    const id = `hamburg:${reportId}`;

    const event: TrafficEvent = {
      id,
      source: "hamburg",
      kind: closure ? "closure" : alternating ? "roadworks" : lmsKind(type, subtype),
      title: text.title || "Verkehrsmeldung",
      description: text.description,
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(end).toISOString(),
      active,
      blocking: false,
      geometry: { type: "LineString", coordinates: shown },
      // the reports carry no time of their last change
      updatedAt: new Date(now).toISOString(),
    };
    if (text.road) event.road = text.road;
    if (cause) event.cause = cause;
    const rampOnly = rampText(text.description);
    if (rampOnly) event.rampOnly = true;
    const oneWay = oneDirection(text.title) && !bothDirections(raw);

    if (closure) {
      const trust = lmsTrust(id, cause, start, end, raw, now);
      event.blocking = active && trust === "hard";
      if (active && trust === "soft") event.penalized = true;
      if (trust === "hard") event.routable = true;
      out.push({
        event,
        lines: active ? lines : [],
        allLines: lines,
        rampOnly,
        oneWay,
        ...(active ? { closure: trust } : {}),
        ...(text.road ? { road: { number: text.road } } : {}),
      });
      continue;
    }
    const jamKph = active ? jamSpeedKph({ type, subtype }) : undefined;
    out.push({
      event,
      lines: jamKph !== undefined ? lines : [],
      rampOnly,
      ...(jamKph !== undefined ? { jamKph } : {}),
    });
  }
  return out;
}

export function createHamburgSource(): TrafficSource {
  return {
    info: {
      id: "hamburg",
      name: "Verkehrsinformationen Polizei Hamburg",
      country: "DE",
      publisher: "Freie und Hansestadt Hamburg, Polizei Hamburg",
      license: "Datenlizenz Deutschland – Namensnennung 2.0 [Daten bearbeitet]",
      attribution:
        "© Freie und Hansestadt Hamburg, Polizei Hamburg (dl-de/by-2-0) [Daten bearbeitet]",
      homepage: "https://metaver.de/trefferanzeige?docuuid=4ADDBB29-154D-40FF-B5BC-D6E86D890658",
      provides: ["events", "closures"],
      // live reports; ~500 KB of GeoJSON per poll
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const res = await fetch(hamburgUrl(now), {
        headers: { "user-agent": ctx.userAgent, accept: "application/geo+json" },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`Polizei Hamburg WFS HTTP ${res.status}`);
      const { features } = (await res.json()) as { features?: HamburgFeature[] };
      if (!Array.isArray(features) || features.length > MAX_REPORTS)
        throw new Error("Polizei Hamburg WFS: missing or truncated reports");
      return applyItems(parseHamburgFeatures(features, now), ctx, "hamburg");
    },
  };
}

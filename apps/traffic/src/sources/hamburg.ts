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
 * around it. OGC API Features (GeoJSON) of the city's Urban Data Platform. Open, no
 * registration, Datenlizenz Deutschland – Namensnennung 2.0.
 * https://api.hamburg.de/datasets/v1/verkehrsinformation
 *
 * The collection `meldungen_linien` is an archive (every report since 2024, ~50,000); a CQL2
 * filter on `start`/`end` asks for the current ones and those starting within a week. One
 * feature per report: `art`/`art_detail` are DATEX II record types, `description` the text
 * of `lms.ts`, `start`/`end` UTC without a zone.
 *
 * Quirks:
 * - The lines are drawn **against** the driving direction (from the head of a queue back to
 *   its end, as ALERT-C counts): of 1,200 motorway reports ("A7 … Richtung Flensburg", "A1 …
 *   Richtung Bremen", 2024–2026) 98% ran that way. They are turned round.
 * - One line per report, also "in beiden Richtungen": those close the way back too (see
 *   `closureEdges`), as do reports whose first line names no direction.
 * - `end` is also when a report stopped being sent: cleared reports drop out of the filter.
 * - Weekend or night closures say so only in the text: penalty only (`lmsTrust`).
 */

const ITEMS =
  "https://api.hamburg.de/datasets/v1/verkehrsinformation/collections/meldungen_linien/items";

/** Reports per page, and pages per poll (~400 reports are current). */
const PAGE = 1000;
const MAX_PAGES = 5;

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

interface FeaturePage {
  features?: HamburgFeature[];
}

const sqlTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/**
 * A page of the reports in force at `now` or starting within a week. (The server's own "next"
 * link encodes the filter twice and fails, hence the offset.)
 */
export function hamburgUrl(now: number, offset = 0): string {
  const filter = `"end" > '${sqlTime(now)}' AND "start" < '${sqlTime(now + days(7))}'`;
  const query = new URLSearchParams({
    f: "json",
    limit: String(PAGE),
    offset: String(offset),
    "filter-lang": "cql2-text",
    filter,
  });
  return `${ITEMS}?${query}`;
}

/** "2027-12-31 22:59:00" (UTC) → epoch ms; NaN when missing. */
const utc = (s: string | undefined) =>
  s ? Date.parse(`${s.trim().replace(" ", "T")}Z`) : Number.NaN;

const iso = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString() : undefined);

function lineOf(f: HamburgFeature): Position[] {
  if (f.geometry?.type !== "LineString" || !Array.isArray(f.geometry.coordinates)) return [];
  const line = (f.geometry.coordinates as unknown[])
    .filter(
      (p): p is Position => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]),
    )
    .map(([lon, lat]) => [lon, lat] as Position);
  // drawn against the driving direction
  return line.length >= 2 ? line.reverse() : [];
}

/** The features of one page → reports, one per report id. Pure, unit-tested. */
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
    const active =
      (!Number.isFinite(start) || start <= now) && (!Number.isFinite(end) || now < end);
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
      active,
      blocking: false,
      geometry: { type: "LineString", coordinates: shown },
      // the reports carry no time of their last change
      updatedAt: new Date(now).toISOString(),
    };
    if (text.road) event.road = text.road;
    if (cause) event.cause = cause;
    const startsAt = iso(start);
    const endsAt = iso(end);
    if (startsAt) event.startsAt = startsAt;
    if (endsAt) event.endsAt = endsAt;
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
      license: "Datenlizenz Deutschland – Namensnennung 2.0",
      attribution: "© Freie und Hansestadt Hamburg, Polizei Hamburg (dl-de/by-2-0)",
      homepage: "https://api.hamburg.de/datasets/v1/verkehrsinformation",
      provides: ["events", "closures"],
      // live reports; ~400 KB of GeoJSON per poll
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const features: HamburgFeature[] = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const url = hamburgUrl(now, page * PAGE);
        const res = await fetch(url, {
          headers: { "user-agent": ctx.userAgent, accept: "application/geo+json" },
          signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
        const body = (await res.json()) as FeaturePage;
        const found = body.features ?? [];
        features.push(...found);
        if (found.length < PAGE) break;
      }
      return applyItems(parseHamburgFeatures(features, now), ctx, "hamburg");
    },
  };
}

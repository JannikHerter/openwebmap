import type { Position, TrafficEvent } from "@openwebmap/shared";
import { applyItems, type Classified } from "./situations.ts";
import { reportTime, type SourceSnapshot, type TrafficSource } from "./types.ts";

/**
 * Roadworks, damage and closures on Lithuania's state roads (Via Lietuva, eismoinfo.lt): JSON, no
 * registration, CC BY 4.0. https://data.gov.lt/datasets/1250/
 *
 * Quirks:
 * - A record lists restrictions. `roadClosed` next to a speed, width or other limit is a closed
 *   lane or a phase of the works, traffic runs: the A19 round Vilnius had five of them on
 *   2026-12-23, the A16 "is regulated by traffic lights". Only a record with nothing but
 *   `roadClosed` closes the road (18 of 23).
 * - Closed border crossings stay for years and are extended each December: real, however long.
 * - The polyline ("lat lon lat lon …") lies on the road. One direction or both, but not which
 *   way the line runs.
 * - `source.name` is always Via Lietuva; the texts name the contractor, often with a phone number.
 */

const URL = "https://restrictions.eismoinfo.lt/";
/**
 * The lines follow OSM closely (median 1 m, docs/data-sources/traffic.md): further away it is
 * another road, or the other carriageway.
 */
const LINE_SNAP_M = 12;

export interface EismoinfoRestriction {
  _id?: string;
  type?: string;
  subtype?: string | null;
  updateTime?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  description?: string | null;
  shortDescription?: string | null;
  location?: { polyline?: string; direction?: string; street?: string | null };
  restrictions?: Array<{
    restrictionType?: string | null;
    value?: number | null;
    transportType?: string | null;
  }>;
}

/** "lat lon lat lon …" → [lon, lat]. */
export function parsePolyline(text: string | undefined): Position[] {
  const n = (text ?? "").trim().split(/\s+/).map(Number);
  const out: Position[] = [];
  for (let i = 0; i + 1 < n.length; i += 2) {
    const lat = n[i] as number;
    const lon = n[i + 1] as number;
    if (lon > 20 && lon < 27 && lat > 53 && lat < 57) out.push([lon, lat]);
  }
  return out;
}

// "Darbų vykdytojas: UAB „Ewcon“, tel nr.: +37062024498." → without the number
const PHONE = /[\s,;]*\btel\b[\s.,:]*(?:nr\b[\s.,:]*)?\+?\d[\d\s;+]{6,}\d/gi;

const clean = (text: string | null | undefined) =>
  (text ?? "").replace(PHONE, "").replace(/\s+/g, " ").trim();

/**
 * Traffic runs, whatever the restrictions say: with traffic lights or alternately. A text with
 * dates of its own ("Laikotarpyje 2026-12-06 - 2026-12-21 eismas bus draudžiamas") closes the
 * road only then, not for the whole record.
 */
const PASSABLE = /šviesofor|pakaitom|reguliuojam|\d{4}-\d{2}-\d{2}/i;

const LIMITS: Record<string, (v: number) => string> = {
  speedLimit: (v) => `${v} km/h`,
  widthLimit: (v) => `↔ ${v} m`,
  heightLimit: (v) => `↕ ${v} m`,
  weightLimit: (v) => `${v} t`,
  axleWeightLimit: (v) => `${v} t / axle`,
};

/** One record → one report. Pure, unit-tested. */
export function parseEismoinfo(r: EismoinfoRestriction, now: number): Classified | undefined {
  const line = parsePolyline(r.location?.polyline);
  const first = line[0];
  if (!r._id || !first) return undefined;
  const start = Date.parse(r.startTime ?? "");
  const end = Date.parse(r.endTime ?? "");
  if (Number.isFinite(end) && now >= end) return undefined;
  const active = !(Number.isFinite(start) && now < start);

  const restrictions = r.restrictions ?? [];
  const closed =
    restrictions.length > 0 &&
    restrictions.every((x) => x.restrictionType === "roadClosed" && x.transportType === "All") &&
    !PASSABLE.test(r.description ?? "");
  const works = r.type === "CONSTRUCTION";
  // "2016 Mantviliškis–Ažytėnai–Vosyliškis 11.230-11.400km." ("0001037004 A01_113.669_04 (Sitkūnų
  // I sankr.) …": a ramp, without a road number)
  const street = clean(r.location?.street);
  const road = /^(A?\d{1,4})\s/.exec(street)?.[1];

  const event: TrafficEvent = {
    id: `eismoinfo:${r._id}`,
    source: "eismoinfo",
    kind: closed ? "closure" : works ? "roadworks" : "hazard",
    title: clean(r.shortDescription) || "Eismo ribojimas",
    description: [
      ...new Set(
        [
          street.replace(/^\d{10}\s+\S+\s+/, ""),
          clean(r.description),
          restrictions
            .map((x) =>
              typeof x.value === "number" ? LIMITS[x.restrictionType ?? ""]?.(x.value) : "",
            )
            .filter((t, i, all) => t && all.indexOf(t) === i)
            .join(", "),
        ].filter((t): t is string => !!t),
      ),
    ],
    active,
    blocking: false,
    geometry:
      line.length >= 2
        ? { type: "LineString", coordinates: line }
        : { type: "Point", coordinates: first },
    updatedAt: reportTime(r.updateTime ?? undefined, now),
  };
  if (road) event.road = road;
  if (closed) event.measure = "roadClosed";
  else if (works) event.measure = "ConstructionWorks";
  if (works) event.cause = "roadMaintenance";
  if (r.startTime) event.startsAt = r.startTime;
  if (r.endTime) event.endsAt = r.endTime;
  // one direction only, and the record doesn't say which: shown, not closed
  const both = r.location?.direction === "BOTH_DIRECTIONS";
  if (!closed || !both || line.length < 2) return { event, lines: [], rampOnly: false };
  // without an end time every trip planned ahead would avoid it
  if (event.endsAt) event.routable = true;
  event.blocking = active;
  return {
    event,
    lines: active ? [line] : [],
    allLines: [line],
    rampOnly: false,
    maxSnapM: LINE_SNAP_M,
    ...(active ? { closure: "hard" as const } : {}),
  };
}

export function createEismoinfoSource(): TrafficSource {
  return {
    info: {
      id: "eismoinfo",
      name: "Eismoinfo – eismo ribojimai",
      country: "LT",
      publisher: "AB Via Lietuva",
      license: "CC BY 4.0",
      attribution: "AB Via Lietuva, eismoinfo.lt (CC BY 4.0)",
      homepage: "https://data.gov.lt/datasets/1250/",
      provides: ["events", "closures"],
      // planned measures, changed a few times a day
      pollIntervalS: 600,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const res = await fetch(URL, {
        headers: { "user-agent": ctx.userAgent },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`GET ${URL} -> HTTP ${res.status}`);
      const records = (await res.json()) as EismoinfoRestriction[];
      if (!Array.isArray(records)) throw new Error("eismoinfo: no list of restrictions");
      const now = ctx.now();
      const items = records.flatMap((r) => parseEismoinfo(r, now) ?? []);
      return applyItems(items, ctx, "eismoinfo");
    },
  };
}

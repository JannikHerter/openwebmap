import type { WarningSeverity, WarningsResponse, WeatherWarning } from "@openwebmap/shared";

/**
 * Official severe-weather warnings for Germany from DWD Open Data (GeoServer WFS, merged
 * municipality polygons). Licence: GeoNutzV / CC BY 4.0 — attribution "Deutscher Wetterdienst".
 * Polled by this service so browsers never contact DWD; texts are untrusted (shown as text).
 */

export const DWD_WARNINGS_URL =
  "https://maps.dwd.de/geoserver/dwd/ows?service=WFS&version=2.0.0&request=GetFeature&typeName=dwd:Warnungen_Gemeinden_vereinigt&outputFormat=application/json";

type Ring = Array<[number, number]>;
interface Area {
  warning: WeatherWarning;
  polygons: Ring[][];
  bbox: [number, number, number, number];
}

const SEVERITY: Record<string, WarningSeverity> = {
  Moderate: "moderate",
  Severe: "severe",
  Extreme: "extreme",
};

const text = (v: unknown, max: number) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;

interface DwdFeature {
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: Record<string, unknown>;
}

/** Warnings of at least "moderate" severity with their areas ("minor" is left out as noise). */
export function parseDwd(fc: { features?: DwdFeature[] }): Area[] {
  const out: Area[] = [];
  for (const f of fc.features ?? []) {
    const p = f.properties ?? {};
    const severity = SEVERITY[String(p.SEVERITY)];
    if (!severity || p.STATUS !== "Actual" || p.MSGTYPE === "Cancel") continue;
    const g = f.geometry;
    const polygons =
      g?.type === "Polygon"
        ? [g.coordinates as Ring[]]
        : g?.type === "MultiPolygon"
          ? (g.coordinates as Ring[][])
          : [];
    if (!polygons.length) continue;
    const bbox: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const rings of polygons)
      for (const [x, y] of rings[0] ?? []) {
        bbox[0] = Math.min(bbox[0], x);
        bbox[1] = Math.min(bbox[1], y);
        bbox[2] = Math.max(bbox[2], x);
        bbox[3] = Math.max(bbox[3], y);
      }
    const warning: WeatherWarning = {
      id: String(p.IDENTIFIER ?? `${String(p.EVENT)}-${String(p.ONSET)}`),
      group: String(p.EC_GROUP ?? "OTHER").split(";")[0] ?? "OTHER",
      severity,
      headline: text(p.HEADLINE, 200) ?? String(p.EVENT ?? ""),
      source: "dwd",
    };
    const description = text(p.DESCRIPTION, 1000);
    if (description) warning.description = description;
    const instruction = text(p.INSTRUCTION, 1000);
    if (instruction) warning.instruction = instruction;
    if (typeof p.ONSET === "string") warning.onset = p.ONSET;
    if (typeof p.EXPIRES === "string") warning.expires = p.EXPIRES;
    out.push({ warning, polygons, bbox });
  }
  return out;
}

function inRings([x, y]: [number, number], rings: Ring[]): boolean {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (!a || !b) continue;
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
        inside = !inside;
    }
  return inside;
}

const ORDER: Record<WarningSeverity, number> = { extreme: 0, severe: 1, moderate: 2 };

export class WarningStore {
  private areas: Area[] = [];
  private fetched: string | undefined;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;

  constructor(userAgent: string, fetchImpl: typeof fetch = fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
  }

  set(areas: Area[], at = new Date()): void {
    this.areas = areas;
    this.fetched = at.toISOString();
  }

  /** Warnings in force (not expired) at any of the points, most severe first. */
  at(points: Array<[number, number]>, now = Date.now()): WarningsResponse {
    const found = new Map<string, WeatherWarning>();
    for (const area of this.areas) {
      if (found.has(area.warning.id)) continue;
      if (area.warning.expires && Date.parse(area.warning.expires) < now) continue;
      const [w, s, e, n] = area.bbox;
      const hit = points.some(
        (pt) =>
          pt[0] >= w &&
          pt[0] <= e &&
          pt[1] >= s &&
          pt[1] <= n &&
          area.polygons.some((r) => inRings(pt, r)),
      );
      if (hit) found.set(area.warning.id, area.warning);
    }
    const warnings = [...found.values()].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
    return { warnings, ...(this.fetched ? { fetched: this.fetched } : {}) };
  }

  async refresh(): Promise<void> {
    const res = await this.fetchImpl(DWD_WARNINGS_URL, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`DWD warnings: HTTP ${res.status}`);
    this.set(parseDwd((await res.json()) as { features?: DwdFeature[] }));
  }

  /** DWD updates warnings continuously; every 5 minutes is plenty. */
  start(everyS = 300): void {
    const run = () =>
      this.refresh()
        .then(() =>
          console.log(`${new Date().toISOString()} weather warnings: ${this.areas.length} areas`),
        )
        .catch((err: unknown) =>
          console.warn(`${new Date().toISOString()} weather warnings failed: ${String(err)}`),
        );
    void run();
    setInterval(run, everyS * 1000).unref();
  }
}

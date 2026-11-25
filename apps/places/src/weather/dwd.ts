import type { WarningSeverity, WarningsResponse, WeatherWarning } from "@openwebmap/shared";

/**
 * Official severe-weather warnings for Germany from DWD Open Data (GeoServer WFS, merged
 * municipality polygons). Licence: GeoNutzV / CC BY 4.0 — attribution "Deutscher Wetterdienst".
 * Polled by this service so browsers never contact DWD; texts are untrusted (shown as text).
 */

export const DWD_WARNINGS_URL =
  "https://maps.dwd.de/geoserver/dwd/ows?service=WFS&version=2.0.0&request=GetFeature&typeName=dwd:Warnungen_Gemeinden_vereinigt&outputFormat=application/json";

type Ring = Array<[number, number]>;
export interface Area {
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
      lang: "de",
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

/**
 * KNMI's public weather warnings for the Netherlands (KNMI Data Platform, CC BY 4.0), with
 * the warned area as a polygon and texts in Dutch and English. Through the Open Data API
 * with KNMI's published anonymous key (KNMI_API_KEY to use a registered one).
 */
export const KNMI_DATASET =
  "https://api.dataplatform.knmi.nl/open-data/v1/datasets/KNMI-public-weather-warnings/versions/1.0";
/** Published on developer.dataplatform.knmi.nl/open-data-api, valid until 2027-08-01. */
export const KNMI_ANONYMOUS_KEY =
  "eyJvcmciOiI1ZTU1NGUxOTI3NGE5NjAwMDEyYTNlYjEiLCJpZCI6IjUzYTg1ZDBhMmQ5YzRkYzJiYWNlNzQ4NTQ2Zjk4ODExIiwiaCI6Im11cm11cjEyOCJ9";

const KNMI_GROUP: Record<string, string> = {
  "road-ice": "SLIPPERINESS",
  ice: "SLIPPERINESS",
  snow: "SNOWFALL",
  "snow-drift": "SNOWDRIFT",
  rain: "RAIN",
  "heavy-rain": "RAIN",
  wind: "WIND",
  "wind-gusts": "WIND",
  thunderstorm: "THUNDERSTORM",
  fog: "FOG",
  heat: "HEAT",
  cold: "FROST",
  frost: "FROST",
};

interface KnmiWarning {
  phenomenon?: string;
  onset?: string;
  expires?: string;
  status?: string;
  operational_status?: string;
  warning_type?: string;
  texts?: Record<string, { headline?: string; description?: string }>;
  parts?: Array<{
    part_uuid?: string;
    severity?: string;
    area?: { type?: string; coordinates?: unknown };
  }>;
}

/** Warnings in force (code yellow and up), one area per part. "Potentially dangerous" is left out. */
export function parseKnmi(json: { warnings?: KnmiWarning[] }): Area[] {
  const out: Area[] = [];
  for (const w of json.warnings ?? []) {
    if (w.operational_status !== "Actual" || w.warning_type !== "warning") continue;
    if (w.status === "expired" || w.status === "cancelled") continue;
    const nl = w.texts?.nl;
    const en = w.texts?.en;
    for (const part of w.parts ?? []) {
      const severity = SEVERITY[String(part.severity)];
      const g = part.area;
      const polygons =
        g?.type === "Polygon"
          ? [g.coordinates as Ring[]]
          : g?.type === "MultiPolygon"
            ? (g.coordinates as Ring[][])
            : [];
      if (!severity || !polygons.length) continue;
      const bbox: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const rings of polygons)
        for (const [x, y] of rings[0] ?? []) {
          bbox[0] = Math.min(bbox[0], x);
          bbox[1] = Math.min(bbox[1], y);
          bbox[2] = Math.max(bbox[2], x);
          bbox[3] = Math.max(bbox[3], y);
        }
      const warning: WeatherWarning = {
        id: `knmi:${part.part_uuid ?? `${w.phenomenon}-${w.onset}`}`,
        group: KNMI_GROUP[w.phenomenon ?? ""] ?? "OTHER",
        severity,
        headline: text(nl?.headline, 200) ?? "",
        source: "knmi",
        lang: "nl",
      };
      const description = text(nl?.description, 1000);
      if (description) warning.description = description;
      const enHeadline = text(en?.headline, 200);
      if (enHeadline) {
        const enDescription = text(en?.description, 1000);
        warning.translations = {
          en: { headline: enHeadline, ...(enDescription ? { description: enDescription } : {}) },
        };
      }
      if (w.onset) warning.onset = w.onset;
      if (w.expires) warning.expires = w.expires;
      out.push({ warning, polygons, bbox });
    }
  }
  return out;
}

export class WarningStore {
  private areas: Area[] = [];
  private knmi: Area[] = [];
  /** The KNMI file the warnings came from: a newer one is fetched, the same one isn't. */
  private knmiFile: string | undefined;
  /** Polls to skip after a 429 (the anonymous key's quota is shared by everyone). */
  private knmiPause = 0;
  private knmiBackoff = 1;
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
    for (const area of [...this.areas, ...this.knmi]) {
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

  /** The newest JSON file of the KNMI dataset (the API lists files, newest first). */
  async refreshKnmi(key = process.env.KNMI_API_KEY || KNMI_ANONYMOUS_KEY): Promise<void> {
    const headers = { authorization: key, "user-agent": this.userAgent };
    const list = await this.fetchImpl(
      `${KNMI_DATASET}/files?orderBy=created&sorting=desc&maxKeys=6`,
      {
        headers,
        signal: AbortSignal.timeout(30_000),
      },
    );
    // The anonymous key's quota is shared by everyone using it: a 429 keeps the last warnings.
    if (!list.ok)
      throw new Error(
        `KNMI warnings: HTTP ${list.status}${list.status === 429 ? " (shared anonymous key; set KNMI_API_KEY)" : ""}`,
      );
    const files = ((await list.json()) as { files?: Array<{ filename: string }> }).files ?? [];
    const newest = files.find((f) => f.filename.endsWith(".json"));
    // KNMI publishes a new file only when the warnings change: one request a poll till then
    if (!newest || newest.filename === this.knmiFile) return;
    const link = await this.fetchImpl(
      `${KNMI_DATASET}/files/${encodeURIComponent(newest.filename)}/url`,
      {
        headers,
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!link.ok) throw new Error(`KNMI warnings: HTTP ${link.status}`);
    const { temporaryDownloadUrl } = (await link.json()) as { temporaryDownloadUrl?: string };
    if (!temporaryDownloadUrl?.startsWith("https://"))
      throw new Error("KNMI warnings: no download URL");
    const file = await this.fetchImpl(temporaryDownloadUrl, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!file.ok) throw new Error(`KNMI warnings file: HTTP ${file.status}`);
    this.knmi = parseKnmi((await file.json()) as { warnings?: KnmiWarning[] });
    this.knmiFile = newest.filename;
  }

  /** DWD updates warnings continuously; every 5 minutes is plenty (KNMI every 10, 3 calls). */
  start(everyS = 300): void {
    const knmi = () => {
      if (this.knmiPause > 0) {
        this.knmiPause--;
        return Promise.resolve();
      }
      return this.refreshKnmi()
        .then(() => {
          this.knmiBackoff = 1;
          console.log(`${new Date().toISOString()} KNMI warnings: ${this.knmi.length} areas`);
        })
        .catch((err: unknown) => {
          // over the shared quota: wait 10, 20, 40 … up to 60 minutes (the last warnings stay)
          if (String(err).includes("HTTP 429")) {
            this.knmiPause = this.knmiBackoff;
            this.knmiBackoff = Math.min(6, this.knmiBackoff * 2);
          }
          console.warn(`${new Date().toISOString()} KNMI warnings failed: ${String(err)}`);
        });
    };
    void knmi();
    setInterval(knmi, 600_000).unref();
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

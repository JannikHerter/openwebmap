import { existsSync, readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import type {
  Position,
  WarningAreasResponse,
  WarningSeverity,
  WarningsMapResponse,
  WarningsResponse,
  WeatherWarning,
} from "@openwebmap/shared";
import { countryAt } from "@openwebmap/shared/countries";
import { type Feed, feedOf } from "../feeds.ts";
import { servedCountries } from "../region.ts";
import { type Area, areaOf, inArea, type Ring } from "./areas.ts";
import { GEOSPHERE_WARNINGS_URL, parseGeosphere } from "./geosphere.ts";
import { type DrawnWarning, type MapFeed, WarningsMap, warningCoverage } from "./map.ts";
import type { MeteoAlarm, Warned } from "./meteoalarm.ts";
import {
  METEOLUX_LANGS,
  METEOLUX_POINTS,
  METEOLUX_WARNINGS_URL,
  type MeteoluxLang,
  parseMeteolux,
  type Vigilance,
} from "./meteolux.ts";
import type { NationalWarnings } from "./national.ts";
import { inShape, type Shape } from "./shapes.ts";

/**
 * Official severe-weather warnings for Germany from DWD Open Data (GeoServer WFS, merged
 * municipality polygons). Licence: GeoNutzV / CC BY 4.0 — attribution "Deutscher Wetterdienst".
 * Polled by this service so browsers never contact DWD; texts are untrusted (shown as text).
 */

export const DWD_WARNINGS_URL =
  "https://maps.dwd.de/geoserver/dwd/ows?service=WFS&version=2.0.0&request=GetFeature&typeName=dwd:Warnungen_Gemeinden_vereinigt&outputFormat=application/json";

export type { Area } from "./areas.ts";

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
  if (!Array.isArray(fc.features)) throw new Error("DWD warnings: no list");
  for (const f of fc.features) {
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
    const area = areaOf(warning, polygons);
    if (!area) throw new Error("DWD warnings: one without its area");
    out.push(area);
  }
  return out;
}

/** The publishers, as a client names the ones it can credit. */
export const WARNING_SOURCES: ReadonlyArray<WeatherWarning["source"]> = [
  "dwd",
  "knmi",
  "geosphere",
  "meteolux",
  "meteoalarm",
  "dhmz",
  "aemet",
  "fmi",
  "anm",
];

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

interface KnmiAnswer {
  warnings: KnmiWarning[];
}

const isObject = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isRing = (ring: unknown) =>
  Array.isArray(ring) &&
  ring.length >= 4 &&
  ring.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));

/** Whether GeoJSON's coordinates are at least one polygon, each with an outer ring. */
const arePolygons = (polygons: unknown) =>
  Array.isArray(polygons) &&
  polygons.length > 0 &&
  polygons.every((rings) => Array.isArray(rings) && rings.length > 0 && rings.every(isRing));

/** Anything else than a list of warnings is a mistake, not a day without warnings. */
function knmiAnswer(json: unknown): KnmiAnswer {
  const answer = json as KnmiAnswer | null;
  if (!Array.isArray(answer?.warnings)) throw new Error("KNMI warnings: no list");
  // (`parseKnmi` passes over what isn't an actual warning: that has to be said, not missing)
  const read = (w: KnmiWarning) =>
    isObject(w) &&
    typeof w.operational_status === "string" &&
    typeof w.warning_type === "string" &&
    Array.isArray(w.parts) &&
    w.parts.every(isObject);
  if (!answer.warnings.every(read)) throw new Error("KNMI warnings: not a warning");
  return answer;
}

/**
 * One warning for a chain of them: GeoSphere issues its automatic thunderstorm warnings an
 * hour at a time, back to back over the same place, and three "Thunderstorm" rows would push
 * other warnings out of the three a card shows. Warnings of one source, type, level and texts
 * (all of them, translations too) whose times touch or overlap become one, from the first onset to the last end; `where`
 * (the asked points a warning covers) must be the same too, so warnings for two stretches of
 * a route aren't read as one for the whole route.
 */
export function mergeChains(
  warnings: WeatherWarning[],
  where: (w: WeatherWarning) => string = () => "",
): WeatherWarning[] {
  // every text a card shows must match too: a later link may carry new advice
  const key = (w: WeatherWarning) =>
    JSON.stringify([
      w.source,
      w.group,
      w.severity,
      w.headline,
      w.description ?? "",
      w.instruction ?? "",
      w.translations ?? {},
      // (MeteoAlarm's are shown with their time of issue)
      w.issuer ?? "",
      w.issued ?? "",
      // (nor are two areas in the service's words one)
      w.osmArea ?? null,
      w.areasMissing ?? false,
      where(w),
    ]);
  const start = (w: WeatherWarning) => (w.onset ? Date.parse(w.onset) : Number.NEGATIVE_INFINITY);
  const end = (w: WeatherWarning) => (w.expires ? Date.parse(w.expires) : Number.POSITIVE_INFINITY);
  const out: WeatherWarning[] = [];
  const last = new Map<string, WeatherWarning>();
  for (const w of [...warnings].sort((a, b) => start(a) - start(b))) {
    const prev = last.get(key(w));
    if (prev && start(w) <= end(prev)) {
      if (end(w) > end(prev)) {
        if (w.expires) prev.expires = w.expires;
        else delete prev.expires;
      }
      continue;
    }
    const copy = { ...w };
    last.set(key(w), copy);
    out.push(copy);
  }
  return out;
}

/** Warnings in force (code yellow and up), one area per part. "Potentially dangerous" is left out. */
export function parseKnmi(json: KnmiAnswer): Area[] {
  const out: Area[] = [];
  for (const w of json.warnings) {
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
      if (!severity) continue;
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
      const area = arePolygons(polygons) ? areaOf(warning, polygons) : undefined;
      // (passed over, it would look like a day without this warning)
      if (!area) throw new Error("KNMI warnings: one without its area");
      out.push(area);
    }
  }
  return out;
}

/**
 * MeteoAlarm's warnings of the countries without a feed of their own here. `own`: the outlines
 * of the countries with one, whose places keep to it (a neighbour's area may reach across the
 * border); `asked`: outlines of the others, for a place right at the border, which both
 * simplified outlines may contain.
 */
export interface Neighbours {
  store: MeteoAlarm;
  national?: NationalWarnings;
  own: Shape[];
  asked: Shape[];
}

function pointsBox(points: Array<[number, number]>): Shape["bbox"] {
  const box: Shape["bbox"] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** A flat lon/lat ring as points; a float's spare digits are left out. */
const positions = (ring: Float32Array): Position[] =>
  Array.from({ length: ring.length / 2 }, (_, i) => [
    Math.round((ring[2 * i] as number) * 1e5) / 1e5,
    Math.round((ring[2 * i + 1] as number) * 1e5) / 1e5,
  ]);

export class WarningStore {
  private readonly status = {
    de: feedOf("warnings-de"),
    nl: feedOf("warnings-nl"),
    at: feedOf("warnings-at"),
    lu: feedOf("warnings-lu"),
  };
  private areas: Area[] = [];
  private knmi: Area[] = [];
  /** Austria (GeoSphere) and Luxembourg (MeteoLux). */
  private geosphere: Area[] = [];
  private meteolux: Area[] = [];
  /** Warnings of the last MeteoLux poll left out for a value the tables don't know. */
  private meteoluxUnknown = 0;
  /** The KNMI file the warnings came from: a newer one is fetched, the same one isn't. */
  private knmiFile: string | undefined;
  /** That file as it came, for `saveKnmi`. */
  private knmiAnswer: KnmiAnswer | undefined;
  /** Where it is kept over a restart; undefined: nowhere. */
  private readonly knmiCopy: string | undefined;
  /** Polls to skip after a 429 (the anonymous key's quota is shared by everyone). */
  private knmiPause = 0;
  private knmiBackoff = 1;
  private fetched: string | undefined;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;

  /** Luxembourg's outline, which MeteoLux's two warning regions divide. */
  private readonly luxembourg: Ring[];

  private readonly neighbours: Neighbours | undefined;
  /** When each country's service last answered (ms). */
  private readonly checked: { de?: number; nl?: number; at?: number; lu?: number } = {};
  private readonly map = new WarningsMap();

  constructor(
    userAgent: string,
    fetchImpl: typeof fetch = fetch,
    luxembourg: Ring[] = [],
    neighbours?: Neighbours,
    knmiCopy?: string,
  ) {
    this.knmiCopy = knmiCopy;
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.luxembourg = luxembourg;
    this.neighbours = neighbours;
  }

  set(areas: Area[], at = new Date()): void {
    this.areas = areas;
    this.fetched = at.toISOString();
  }

  private *shapes(now: number): Generator<Warned> {
    if (!this.neighbours) return;
    yield* this.neighbours.store.warnings(now);
    if (this.neighbours.national) yield* this.neighbours.national.warnings(now);
  }

  /** Warnings in force (not expired) at any of the points, most severe first. */
  at(
    points: Position[],
    now = Date.now(),
    credited: readonly string[] = WARNING_SOURCES,
  ): WarningsResponse {
    const found = new Map<string, WeatherWarning>();
    /** which of the points each warning covers ("0110") */
    const covers = new Map<WeatherWarning, string>();
    for (const area of [...this.areas, ...this.knmi, ...this.geosphere, ...this.meteolux]) {
      if (found.has(area.warning.id)) continue;
      if (area.warning.expires && Date.parse(area.warning.expires) < now) continue;
      const cover = points.map((pt) => (inArea(pt, area) ? "1" : "0")).join("");
      if (cover.includes("1")) {
        found.set(area.warning.id, area.warning);
        covers.set(area.warning, cover);
      }
    }
    if (this.neighbours) {
      const { own, asked } = this.neighbours;
      const within = (pt: [number, number], outlines: Shape[]) =>
        outlines.some((shape) => inShape(pt, shape));
      const open = points.map((pt) => !within(pt, own) || within(pt, asked));
      // most of a stormy Europe is nowhere near the points
      const [w, s, e, n] = pointsBox(points);
      const near = ({ bbox }: Shape) =>
        bbox[0] <= e && bbox[2] >= w && bbox[1] <= n && bbox[3] >= s;
      for (const { warning, shapes } of this.shapes(now)) {
        const neighbour = warning.source === "meteoalarm" || warning.source === "dhmz";
        if (!shapes.some(near)) continue;
        const cover = points
          .map((pt, i) =>
            (!neighbour || open[i]) && shapes.some((s) => inShape(pt, s)) ? "1" : "0",
          )
          .join("");
        if (!cover.includes("1")) continue;
        found.set(warning.id, warning);
        covers.set(warning, cover);
      }
    }
    const time = (iso: string | undefined, none: number) => (iso ? Date.parse(iso) : none);
    const warnings = mergeChains([...found.values()], (w) => covers.get(w) ?? "").sort(
      (a, b) =>
        ORDER[a.severity] - ORDER[b.severity] ||
        Math.max(now, time(a.onset, now)) - Math.max(now, time(b.onset, now)),
    );
    const countries = servedCountries();
    const feeds = this.feedsFor(credited, now);
    const coverage = points.map((point) => {
      const country = countryAt(point);
      if (!country || !countries.includes(country)) return "none";
      const local = feeds.filter((f) => f.country === country);
      // A server still waiting for its first poll has no data to show, even old data.
      if (local.every((f) => f.checked === undefined)) return "none";
      return warningCoverage(local, now);
    });
    return { warnings, coverage, ...(this.fetched ? { fetched: this.fetched } : {}) };
  }

  /** Every warning that can be drawn and hasn't ended, with its area as published. */
  private *drawn(now: number): Generator<DrawnWarning> {
    for (const area of [...this.areas, ...this.knmi, ...this.geosphere, ...this.meteolux])
      if (!area.warning.expires || Date.parse(area.warning.expires) >= now)
        yield { warning: area.warning, parts: [{ area, polygons: () => area.polygons }] };
    for (const { warning, shapes, coded } of this.shapes(now))
      if (!coded)
        yield {
          warning,
          parts: shapes.map((shape) => ({
            area: shape,
            polygons: () => shape.polygons.map((rings) => rings.map(positions)),
          })),
        };
  }

  private feedsFor(credited: readonly string[], now: number): MapFeed[] {
    const own = (
      source: MapFeed["source"],
      country: keyof typeof this.checked,
      missing = false,
    ): MapFeed => ({ source, country, checked: this.checked[country], missing });
    return [
      own("dwd", "de"),
      own("knmi", "nl"),
      own("geosphere", "at"),
      own("meteolux", "lu", this.meteoluxUnknown > 0),
      ...(this.neighbours?.store.mapFeeds(now, credited.includes("dhmz")) ?? []),
      ...(this.neighbours?.national?.mapFeeds(now) ?? []),
    ].filter((f) => credited.includes(f.source));
  }

  /** The map layer: all warnings of the publishers a client credits, and where we have none. */
  onMap(
    countries: readonly string[],
    credited: readonly string[],
    { now = Date.now(), coast = false }: { now?: number; coast?: boolean } = {},
  ): WarningsMapResponse {
    const feeds = this.feedsFor(credited, now);
    const warnings = [...this.drawn(now)].filter((w) => credited.includes(w.warning.source));
    return this.map.build({ warnings, feeds, countries, coast }, now);
  }

  /** Some of the map's warnings with their texts, and their areas as published. */
  areasOf(ids: readonly string[], now = Date.now()): WarningAreasResponse {
    // (DWD has several areas with one id)
    const found = [...this.drawn(now)].filter((w) => ids.includes(w.warning.id));
    const texts = new Map(found.map(({ warning }) => [warning.id, warning]));
    // (many warnings can share an area: it is sent once)
    const parts = new Map(found.flatMap((w) => w.parts.map((part) => [part.area, part])));
    return {
      warnings: mergeChains([...texts.values()]).sort(
        (a, b) => ORDER[a.severity] - ORDER[b.severity],
      ),
      areas: [...parts.values()].map((part) => part.polygons()),
    };
  }

  async refresh(): Promise<void> {
    const res = await this.fetchImpl(DWD_WARNINGS_URL, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`DWD warnings: HTTP ${res.status}`);
    this.set(parseDwd((await res.json()) as { features?: DwdFeature[] }));
    this.checked.de = Date.now();
    this.status.de.ok(this.areas.length);
  }

  /** Austria: every warning with its area, in one answer (~30 kB). */
  async refreshGeosphere(): Promise<void> {
    const res = await this.fetchImpl(GEOSPHERE_WARNINGS_URL, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`GeoSphere warnings: HTTP ${res.status}`);
    this.geosphere = parseGeosphere((await res.json()) as Parameters<typeof parseGeosphere>[0]);
    this.checked.at = Date.now();
    this.status.at.ok(this.geosphere.length);
  }

  /** The last answers per MeteoLux point ("lat,long"), by language. */
  private meteoluxAnswers = new Map<string, Partial<Record<MeteoluxLang, Vigilance[]>>>();

  /**
   * Each region from its point, in three languages, all six requests at once (a point that
   * times out holds back the other one by 30 s at most). A point needs one answer: the other
   * languages are translations, so a timeout on one of them doesn't hold back a new warning.
   * Each point's answers are published when they are in. A point without any answer keeps its
   * region's last warnings; warnings for all of Luxembourg come from the points that answered
   * in this poll (either one has them), so one that ended doesn't stay with a point that is down.
   */
  async refreshMeteolux(): Promise<void> {
    const errors: string[] = [];
    const now: Array<Partial<Record<MeteoluxLang, Vigilance[]>>> = [];
    const all = (v: Vigilance) =>
      String(v.region ?? "")
        .trim()
        .toLowerCase() === "all";
    const publish = () => {
      const byLang: Partial<Record<MeteoluxLang, Vigilance[]>> = {};
      for (const lang of METEOLUX_LANGS)
        byLang[lang] = [
          ...[...this.meteoluxAnswers.values()].flatMap((a) =>
            (a[lang] ?? []).filter((v) => !all(v)),
          ),
          ...now.flatMap((a) => (a[lang] ?? []).filter(all)),
        ];
      const stats = { unknown: 0 };
      this.meteolux = parseMeteolux(byLang, this.luxembourg, stats);
      this.meteoluxUnknown = stats.unknown;
    };
    const ask = async (lat: number, long: number, lang: MeteoluxLang) => {
      const res = await this.fetchImpl(
        `${METEOLUX_WARNINGS_URL}?lang=${lang}&lat=${lat}&long=${long}`,
        { headers: { "user-agent": this.userAgent }, signal: AbortSignal.timeout(30_000) },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = (await res.json()) as unknown;
      if (!Array.isArray(list)) throw new Error("not a list");
      return list as Vigilance[];
    };
    await Promise.all(
      METEOLUX_POINTS.map(async ({ lat, long }) => {
        const results = await Promise.allSettled(METEOLUX_LANGS.map((l) => ask(lat, long, l)));
        const answers: Partial<Record<MeteoluxLang, Vigilance[]>> = {};
        results.forEach((r, i) => {
          const lang = METEOLUX_LANGS[i] as MeteoluxLang;
          if (r.status === "fulfilled") answers[lang] = r.value;
          else errors.push(`${lang} ${lat},${long}: ${String(r.reason)}`);
        });
        if (!Object.keys(answers).length) return;
        this.meteoluxAnswers.set(`${lat},${long}`, answers);
        now.push(answers);
        publish();
      }),
    );
    if (!now.length) throw new Error(`MeteoLux warnings: ${errors.join("; ")}`);
    if (now.length === METEOLUX_POINTS.length) this.checked.lu = Date.now();
    this.status.lu.ok(this.meteolux.length);
    if (errors.length) throw new Error(`MeteoLux warnings, not all answered: ${errors.join("; ")}`);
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
    if (!newest) throw new Error("KNMI warnings: no file");
    if (newest.filename === this.knmiFile) {
      this.checked.nl = Date.now();
      await this.saveKnmi();
      return this.status.nl.ok(this.knmi.length);
    }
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
    const answer = knmiAnswer(await file.json());
    this.knmi = parseKnmi(answer);
    this.knmiFile = newest.filename;
    this.knmiAnswer = answer;
    this.checked.nl = Date.now();
    await this.saveKnmi();
    this.status.nl.ok(this.knmi.length);
  }

  /**
   * KNMI's last answer (a few kB) with the time it was checked: after a restart the anonymous
   * key may answer 429 for hours, and the Netherlands would have no warnings till then.
   */
  private async saveKnmi(): Promise<void> {
    if (!this.knmiCopy) return;
    const copy = { file: this.knmiFile, checked: this.checked.nl, answer: this.knmiAnswer };
    try {
      await writeFile(`${this.knmiCopy}.part`, gzipSync(JSON.stringify(copy)));
      await rename(`${this.knmiCopy}.part`, this.knmiCopy);
    } catch (err) {
      console.warn(`${new Date().toISOString()} KNMI warnings not saved: ${String(err)}`);
    }
  }

  /** What `saveKnmi` kept, as old as it is: the map says so from 35 minutes on. */
  loadKnmi(now = Date.now()): void {
    if (!this.knmiCopy || !existsSync(this.knmiCopy)) return;
    try {
      const copy = JSON.parse(gunzipSync(readFileSync(this.knmiCopy)).toString("utf8")) as {
        file: unknown;
        checked: unknown;
        answer: unknown;
      };
      const { file, checked } = copy;
      const answer = knmiAnswer(copy.answer);
      if (typeof file !== "string" || typeof checked !== "number")
        throw new Error("no file or time");
      // (a clock that was ahead: its age isn't known)
      if (!(checked <= now)) throw new Error("a time ahead of ours");
      this.knmi = parseKnmi(answer);
      this.knmiFile = file;
      this.knmiAnswer = answer;
      this.checked.nl = checked;
      this.status.nl.ok(this.knmi.length, { at: checked });
    } catch (err) {
      console.warn(`${new Date().toISOString()} KNMI warnings' copy left out: ${String(err)}`);
    }
  }

  feeds() {
    const { lu, ...others } = this.status;
    return [...Object.values(others), ...(this.luxembourg.length ? [lu] : [])];
  }

  /**
   * DWD updates warnings continuously; every 5 minutes is plenty (KNMI every 10, 3 calls;
   * GeoSphere every 5, one call; MeteoLux every 10, 6 calls).
   */
  start(everyS = 300): void {
    const knmi = () => {
      if (this.knmiPause > 0) {
        this.knmiPause--;
        return Promise.resolve();
      }
      return this.status.nl
        .watch(() => this.refreshKnmi())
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
    this.loadKnmi();
    void knmi();
    setInterval(knmi, 600_000).unref();
    const poll = (
      name: string,
      feed: Feed,
      refresh: () => Promise<void>,
      count: () => number | string,
      ms: number,
    ) => {
      const go = () =>
        feed
          .watch(refresh)
          .then(() => console.log(`${new Date().toISOString()} ${name} warnings: ${count()} areas`))
          .catch((err: unknown) =>
            console.warn(`${new Date().toISOString()} ${name} warnings failed: ${String(err)}`),
          );
      void go();
      setInterval(go, ms).unref();
    };
    // GeoSphere's warnings change a few times a day (its own page asks every few minutes)
    poll(
      "GeoSphere",
      this.status.at,
      () => this.refreshGeosphere(),
      () => this.geosphere.length,
      everyS * 1000,
    );
    // MeteoLux: six requests a poll, so every 10 minutes like KNMI
    if (this.luxembourg.length)
      poll(
        "MeteoLux",
        this.status.lu,
        () => this.refreshMeteolux(),
        () =>
          `${this.meteolux.length}${this.meteoluxUnknown ? ` (${this.meteoluxUnknown} warnings of an unknown kind left out)` : ""}`,
        600_000,
      );
    const run = () =>
      this.status.de
        .watch(() => this.refresh())
        .then(() =>
          console.log(`${new Date().toISOString()} DWD warnings: ${this.areas.length} areas`),
        )
        .catch((err: unknown) =>
          console.warn(`${new Date().toISOString()} DWD warnings failed: ${String(err)}`),
        );
    void run();
    setInterval(run, everyS * 1000).unref();
  }
}

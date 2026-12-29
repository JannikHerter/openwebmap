import {
  type MapWarning,
  type Position,
  WARNINGS_MAP_PRECISION,
  type WarningCoverage,
  type WarningGap,
  type WarningSeverity,
  type WarningShape,
  type WarningsMapResponse,
  type WeatherWarning,
} from "@openwebmap/shared";
import { countryRings, KNOWN_COUNTRIES } from "@openwebmap/shared/countries";
import { encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";

/**
 * All warnings for the map layer (`/v1/warnings/map`), small enough to send often: the areas are
 * simplified and each is sent once, however many warnings share it. The texts and the areas as
 * published come with a tap (`/v1/warnings/areas`), which MeteoAlarm's terms ask for next to
 * anything modified (docs/data-sources/weather.md#on-the-map).
 */

/** An area as published: polygons, rings, points. */
export interface AreaPart {
  /** One object per area: its simplified form is kept as long as it lives. */
  area: object;
  polygons: () => Position[][][];
}

/** A warning with the areas it holds for, which other warnings may share. */
export interface DrawnWarning {
  warning: WeatherWarning;
  parts: AreaPart[];
}

/** A publisher's feed for one or more countries. */
export interface MapFeed {
  source: WeatherWarning["source"];
  country: string;
  /** When it last answered in full (ms). */
  checked: number | undefined;
  /** It names warnings whose area we don't have, or may not pass on. */
  missing: boolean;
  /** It names warnings for the sea or the coast whose area we don't have. */
  coast?: boolean;
}

export interface MapInput {
  warnings: Iterable<DrawnWarning>;
  feeds: MapFeed[];
  /** The region's countries (ISO, lower case). */
  countries: readonly string[];
  /** The client knows the gap `coast`; for others it is one of `areas`. */
  coast?: boolean;
}

/** An answer has at most this many points in its areas: more, and they get coarser. */
export const MAX_POINTS = 40_000;
/** How far a simplified area may be off, in metres: the first that fits `MAX_POINTS`. */
const TOLERANCES = [500, 1000, 2000, 4000, 8000];
/** The outlines of the countries we can't show: only hatched. */
const GAP_TOLERANCE = 2000;

/**
 * Older than this, a publisher's warnings may be out of date: three missed polls, for MeteoAlarm
 * the ten minutes of its terms.
 */
const OLD_MS: Record<WeatherWarning["source"], number> = {
  dwd: 20 * 60_000,
  geosphere: 20 * 60_000,
  knmi: 35 * 60_000,
  meteolux: 35 * 60_000,
  meteoalarm: 10 * 60_000,
  dhmz: 10 * 60_000,
  aemet: 20 * 60_000,
  fmi: 20 * 60_000,
  anm: 20 * 60_000,
};

const ORDER: Record<WarningSeverity, number> = { moderate: 0, severe: 1, extreme: 2 };

/** The box around a ring; undefined for one smaller than the finest tolerance. */
function boxOf(ring: Position[]): Position[] | undefined {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const [w, s, e, n] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const metres = Math.max((e - w) * Math.cos((s * Math.PI) / 180), n - s) * 111_000;
  if (!(metres > (TOLERANCES[0] as number))) return undefined;
  return [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];
}

/** Rings with fewer points. A small area that would be gone becomes a box, so it isn't lost. */
function simplified(polygons: Position[][][], tolerance: number): Position[][][] {
  return polygons.flatMap(([ring = [], ...holes]) => {
    const line = simplifyLine(ring, tolerance);
    if (line.length < 4) return [boxOf(ring) ?? []].filter((r) => r.length).map((r) => [r]);
    const inner = holes.map((h) => simplifyLine(h, tolerance)).filter((h) => h.length >= 4);
    return [[line, ...inner]];
  });
}

const encoded = (polygons: Position[][][]): WarningShape =>
  polygons.map((rings) => rings.map((ring) => encodePolyline(ring, WARNINGS_MAP_PRECISION)));

const pointsOf = (polygons: Position[][][]) =>
  polygons.reduce((n, rings) => n + rings.reduce((m, ring) => m + ring.length, 0), 0);

const gapShapes = new Map<string, { shape: WarningShape; length: number }>();
function gapShape(country: string) {
  let gap = gapShapes.get(country);
  if (!gap) {
    // (an enclave becomes a polygon of its own: a few km², and hatched twice looks the same)
    const shape = encoded(
      simplified(
        countryRings(country).map((ring) => [ring]),
        GAP_TOLERANCE,
      ),
    );
    gap = { shape, length: JSON.stringify(shape).length };
    gapShapes.set(country, gap);
  }
  return gap;
}

/** Same feed checks for the map and point queries. A supplement alone never covers a country. */
export function warningCoverage(feeds: MapFeed[], now: number): WarningCoverage {
  if (!feeds.length) return "none";
  if (feeds.every((f) => f.source === "anm" || f.source === "dhmz")) return "areas";
  if (feeds.some((f) => f.checked === undefined || now - f.checked > OLD_MS[f.source]))
    return "old";
  if (feeds.some((f) => f.missing)) return "areas";
  return feeds.some((f) => f.coast) ? "coast" : "covered";
}

/** The countries whose warnings the map can't show, or not all of them, and why. */
function gapsOf({ feeds, countries, coast }: MapInput, now: number): WarningGap[] {
  // (also the neighbours we don't serve: nothing drawn there says nothing either)
  return (
    [...new Set([...countries, ...KNOWN_COUNTRIES])]
      .flatMap((country) => {
        const local = countries.includes(country) ? feeds.filter((f) => f.country === country) : [];
        const reason = warningCoverage(local, now);
        if (reason === "covered") return [];
        const why = reason === "coast" && !coast ? "areas" : reason;
        return [{ country, why, ...gapShape(country) }];
      })
      // the large ones first, as a legend has room for a few names (more border: larger)
      .sort((a, b) => b.length - a.length)
      .map(({ country, why, shape }) => ({ country, why, shape }))
  );
}

/** An area as it is sent, simplified to one tolerance. */
interface Sent {
  shape: WarningShape;
  points: number;
  /** The same for areas that look the same. */
  key: string;
}

const sent = (polygons: Position[][][]): Sent => {
  const shape = encoded(polygons);
  return { shape, points: pointsOf(polygons), key: JSON.stringify(shape) };
};

/** An area at every tolerance asked for so far. */
class Simplified {
  private readonly fine: Position[][][];
  private readonly levels = new Map<number, Sent>();

  constructor({ polygons }: AreaPart) {
    const all = polygons();
    const fine = simplified(all, TOLERANCES[0] as number);
    // (smaller than the tolerance: as it is)
    this.fine = fine.length ? fine : all.slice(0, 1);
  }

  at(tolerance: number): Sent {
    let level = this.levels.get(tolerance);
    if (!level) {
      const coarse = tolerance === TOLERANCES[0] ? this.fine : simplified(this.fine, tolerance);
      level = sent(coarse.length ? coarse : this.fine.slice(0, 1));
      this.levels.set(tolerance, level);
    }
    return level;
  }
}

export class WarningsMap {
  /** By area: a stormy day has thousands of warnings for the same districts, at every answer. */
  private readonly areas = new WeakMap<object, Simplified>();

  private simplified(part: AreaPart): Simplified {
    let area = this.areas.get(part.area);
    if (!area) {
      area = new Simplified(part);
      this.areas.set(part.area, area);
    }
    return area;
  }

  build(input: MapInput, now: number, maxPoints = MAX_POINTS): WarningsMapResponse {
    const { warnings, feeds } = input;
    const drawn = [...warnings]
      .map(({ warning, parts }) => ({ warning, areas: parts.map((p) => this.simplified(p)) }))
      // the most severe last: drawn over the others
      .sort((a, b) => ORDER[a.warning.severity] - ORDER[b.warning.severity]);

    let out: Pick<WarningsMapResponse, "warnings" | "shapes"> = { warnings: [], shapes: [] };
    for (const tolerance of TOLERANCES) {
      const shapes: WarningShape[] = [];
      const index = new Map<string, number>();
      /** Short names for the areas' long keys: a warning can have hundreds. */
      const names = new Map<string, number>();
      const nameOf = ({ key }: Sent) => {
        const name = names.get(key) ?? names.size;
        names.set(key, name);
        return name;
      };
      let points = 0;
      const list = drawn.map(({ warning: w, areas }): MapWarning => {
        const parts = areas.map((area) => area.at(tolerance));
        const key = parts.map(nameOf).join();
        let i = index.get(key);
        if (i === undefined) {
          i = shapes.push(parts.flatMap((part) => part.shape)) - 1;
          index.set(key, i);
          for (const part of parts) points += part.points;
        }
        return {
          id: w.id,
          group: w.group,
          severity: w.severity,
          source: w.source,
          ...(w.onset ? { onset: w.onset } : {}),
          ...(w.expires ? { expires: w.expires } : {}),
          ...(w.issuer ? { issuer: w.issuer } : {}),
          ...(w.issued ? { issued: w.issued } : {}),
          shape: i,
        };
      });
      out = { warnings: list, shapes };
      if (points <= maxPoints) break;
    }

    const gaps = gapsOf(input, now);
    const old = new Set(gaps.filter((g) => g.why === "old").map((g) => g.country));
    const checked: WarningsMapResponse["checked"] = {};
    for (const f of feeds) {
      if (f.checked === undefined || old.has(f.country)) continue;
      const at = new Date(f.checked).toISOString();
      const known = checked[f.source];
      if (!known || at < known) checked[f.source] = at;
    }
    return { ...out, gaps, checked };
  }
}

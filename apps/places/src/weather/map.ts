import {
  type MapWarning,
  type Position,
  WARNINGS_MAP_PRECISION,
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

/** A warning with its area as published: polygons, rings, points. */
export interface DrawnWarning {
  warning: WeatherWarning;
  /** One object per area: its simplified form is kept as long as it lives. */
  area: object;
  polygons: () => Position[][][];
}

/** A publisher's feed for one or more countries. */
export interface MapFeed {
  source: WeatherWarning["source"];
  country: string;
  /** When it last answered in full (ms). */
  checked: number | undefined;
  /** It names warnings whose area we don't have, or may not pass on. */
  missing: boolean;
}

export interface MapInput {
  warnings: Iterable<DrawnWarning>;
  feeds: MapFeed[];
  /** The region's countries (ISO, lower case). */
  countries: readonly string[];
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
  const out = polygons.flatMap(([ring = [], ...holes]) => {
    const line = simplifyLine(ring, tolerance);
    if (line.length < 4) return [boxOf(ring) ?? []].filter((r) => r.length).map((r) => [r]);
    const inner = holes.map((h) => simplifyLine(h, tolerance)).filter((h) => h.length >= 4);
    return [[line, ...inner]];
  });
  return out.length ? out : polygons.slice(0, 1);
}

const encoded = (polygons: Position[][][]): WarningShape =>
  polygons.map((rings) => rings.map((ring) => encodePolyline(ring, WARNINGS_MAP_PRECISION)));

const pointsOf = (polygons: Position[][][]) =>
  polygons.reduce((n, rings) => n + rings.reduce((m, ring) => m + ring.length, 0), 0);

const gapShapes = new Map<string, WarningShape>();
function gapShape(country: string): WarningShape {
  let shape = gapShapes.get(country);
  if (!shape) {
    // (an enclave becomes a polygon of its own: a few km², and hatched twice looks the same)
    shape = encoded(
      simplified(
        countryRings(country).map((ring) => [ring]),
        GAP_TOLERANCE,
      ),
    );
    gapShapes.set(country, shape);
  }
  return shape;
}

/** The countries whose warnings the map can't show, or not all of them, and why. */
function gapsOf(feeds: MapFeed[], countries: readonly string[], now: number): WarningGap[] {
  const byCountry = new Map(feeds.map((f) => [f.country, f]));
  const why = (country: string): WarningGap["why"] | undefined => {
    const feed = countries.includes(country) ? byCountry.get(country) : undefined;
    if (!feed) return "none";
    if (feed.checked === undefined || now - feed.checked > OLD_MS[feed.source]) return "old";
    return feed.missing ? "areas" : undefined;
  };
  // (also the neighbours we don't serve: nothing drawn there says nothing either)
  return (
    [...new Set([...countries, ...KNOWN_COUNTRIES])]
      .flatMap((country) => {
        const reason = why(country);
        return reason ? [{ country, why: reason, shape: gapShape(country) }] : [];
      })
      // the large ones first, as a legend has room for a few names (more border: larger)
      .sort((a, b) => JSON.stringify(b.shape).length - JSON.stringify(a.shape).length)
  );
}

export class WarningsMap {
  /** The areas at the finest tolerance, by the area they were made from. */
  private readonly fine = new WeakMap<object, Position[][][]>();

  build(
    { warnings, feeds, countries }: MapInput,
    now: number,
    maxPoints = MAX_POINTS,
  ): WarningsMapResponse {
    const drawn = [...warnings]
      .map(({ warning, area, polygons }) => {
        let fine = this.fine.get(area);
        if (!fine) {
          fine = simplified(polygons(), TOLERANCES[0] as number);
          this.fine.set(area, fine);
        }
        return { warning, fine };
      })
      // the most severe last: drawn over the others
      .sort((a, b) => ORDER[a.warning.severity] - ORDER[b.warning.severity]);

    let out: Pick<WarningsMapResponse, "warnings" | "shapes"> = { warnings: [], shapes: [] };
    for (const tolerance of TOLERANCES) {
      const shapes: WarningShape[] = [];
      const index = new Map<string, number>();
      let points = 0;
      const list = drawn.map(({ warning: w, fine }): MapWarning => {
        const area = tolerance === TOLERANCES[0] ? fine : simplified(fine, tolerance);
        const shape = encoded(area);
        const key = JSON.stringify(shape);
        let i = index.get(key);
        if (i === undefined) {
          i = shapes.push(shape) - 1;
          index.set(key, i);
          points += pointsOf(area);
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

    const gaps = gapsOf(feeds, countries, now);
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

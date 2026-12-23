import { type FlowSegment, flowLevel, type Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import type { Matcher } from "../matcher.ts";
import { lambertConic } from "../projections.ts";
import type { Stretch } from "../stretch.ts";
import {
  descendants,
  fetchStream,
  numberOf,
  path,
  streamRecords,
  textOf,
  type XmlNode,
} from "../xml.ts";
import { MIN_FLOW_PER_H } from "./cita-flow.ts";
import { MAX_VALUE_AGE_MS } from "./detectors.ts";
import {
  emptySnapshot,
  flowCompactor,
  mapConcurrent,
  type SourceContext,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * Bison Futé (France): 6-minute speeds of the counting stations of the national roads (DIR),
 * mostly the ring roads and motorways without tolls around the large cities. DATEX II v2
 * MeasuredDataPublication (`qtvDir.xml`) + a table of the stations (`refDir.csv`), Licence
 * Ouverte 2.0. https://www.bison-fute.gouv.fr/donnees-sur-la-circulation-du.html
 *
 * Quirks of the table:
 * - The header names one column more than the rows have (`source_2`): columns are counted from
 *   the end of the row.
 * - Lambert 93 metres. Only 735 of 1,364 stations have coordinates, and 221 of those have the
 *   same point as start and end: no direction, so they aren't used.
 * - Start and end follow the road's reference points (PR), not the traffic: the letter after
 *   the PR says which carriageway it is, `D` (right) drives with rising PR, `G` (left) against
 *   it. The compass direction column (`sens_cardinal`) agrees for 428 of the 430 stretches it
 *   is clear for; a stretch where they disagree is left out (`stretch.ts`).
 */

const BASE = "https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/QTV-DIR";
const TABLE_TTL_MS = 24 * 3600_000;

/** Lambert 93 (EPSG:2154), the French national grid. */
export const lambert93ToWgs84 = lambertConic({
  lat1: 44,
  lat2: 49,
  lat0: 46.5,
  lon0: 3,
  x0: 700_000,
  y0: 6_600_000,
});

export interface QtvSite {
  id: string;
  stretch: Stretch;
}

const TOWARDS: Record<string, number> = { NORD: 0, EST: 90, SUD: 180, OUEST: 270 };

/** The stations that give a stretch with a driving direction. Pure. */
export function parseQtvTable(csv: string): QtvSite[] {
  const [head, ...lines] = csv.split(/\r?\n/);
  const columns = (head ?? "").replace(/^\uFEFF/, "").split(";");
  const out: QtvSite[] = [];
  for (const line of lines) {
    const cells = line.split(";");
    const id = cells[0];
    const cell = (name: string) => {
      const i = columns.indexOf(name);
      return i === -1 ? "" : (cells[cells.length - (columns.length - i)] ?? "").trim();
    };
    const metres = ["x_deb", "y_deb", "x_fin", "y_fin"].map((c) =>
      cell(c) ? Number(cell(c)) : Number.NaN,
    );
    const road = cell("axe");
    const side = /PR\d+([DG])$/.exec(cell("pr_debut"))?.[1];
    if (!id || !road || !side || side !== /PR\d+([DG])$/.exec(cell("pr_fin"))?.[1]) continue;
    if (!metres.every(Number.isFinite)) continue;
    const [x0, y0, x1, y1] = metres as [number, number, number, number];
    const ends: [Position, Position] = [lambert93ToWgs84(x0, y0), lambert93ToWgs84(x1, y1)];
    if (distanceM(...ends) < 30) continue;
    const [from, to] = side === "D" ? ends : [ends[1], ends[0]];
    const compassDeg = TOWARDS[cell("sens_cardinal").split("_")[1] ?? ""];
    out.push({
      id,
      stretch: { from, to, road, ...(compassDeg !== undefined ? { compassDeg } : {}) },
    });
  }
  return out;
}

export interface QtvValue {
  speedKph: number;
  measuredAt: string;
}

/** One `siteMeasurements`; undefined without a speed of enough vehicles. Pure. */
export function parseQtvValue(node: XmlNode): { id: string; value: QtvValue } | undefined {
  const id = path(node, "measurementSiteReference")?.attrs.id;
  const measuredAt = textOf(path(node, "measurementTimeDefault"));
  if (!id || !measuredAt || Number.isNaN(Date.parse(measuredAt))) return undefined;
  let speedKph: number | undefined;
  let flow: number | undefined;
  for (const data of descendants(node, "basicData")) {
    speedKph ??= numberOf(path(data, "averageVehicleSpeed", "speed"));
    flow ??= numberOf(path(data, "vehicleFlow", "vehicleFlowRate"));
  }
  if (speedKph === undefined || !(speedKph > 0 && speedKph < 200)) return undefined;
  if (flow === undefined || flow < MIN_FLOW_PER_H) return undefined;
  return { id, value: { speedKph, measuredAt } };
}

/** The stations' speeds on their stretches of road. */
export async function qtvSnapshot(
  sites: readonly QtvSite[],
  values: ReadonlyMap<string, QtvValue>,
  matcher: Pick<Matcher, "place">,
  now: number,
): Promise<SourceSnapshot & { errors: number }> {
  const snapshot = { ...emptySnapshot(), errors: 0 };
  const compact = flowCompactor();
  const measured = sites.flatMap((site) => {
    const value = values.get(site.id);
    return value && now - Date.parse(value.measuredAt) <= MAX_VALUE_AGE_MS
      ? [{ ...site, ...value }]
      : [];
  });
  snapshot.itemCount = measured.length;
  await mapConcurrent(measured, 4, async ({ id, stretch, speedKph, measuredAt }) => {
    const match = await matcher.place(stretch).catch(() => {
      snapshot.errors++;
      return undefined;
    });
    const first = match?.edges[0];
    if (!match || !first) return;
    snapshot.matchedCount++;
    const freeFlowKph = first.speedLimitKph ?? first.speedKph;
    const segment: FlowSegment = {
      id: `bison-fute-flow:${id}`,
      source: "bison-fute-flow",
      speedKph: Math.round(speedKph),
      freeFlowKph,
      level: flowLevel(speedKph, freeFlowKph),
      measuredAt,
      geometry: { type: "LineString", coordinates: match.shape },
    };
    if (first.roadClass) segment.roadClass = first.roadClass;
    snapshot.flow.push(compact(segment));
    // only slow-downs reach the router, as for the other detectors
    for (const edge of match.edges) {
      const limit = edge.speedLimitKph ?? edge.speedKph;
      if (!(speedKph < limit * 0.85)) continue;
      const known = snapshot.edgeSpeeds.get(edge.id);
      if (known && known.speedKph <= speedKph) continue;
      snapshot.edgeSpeeds.set(edge.id, {
        speedKph: Math.max(3, speedKph),
        freeFlowKph: limit,
        origin: segment.id,
      });
    }
  });
  return snapshot;
}

export function createBisonFuteFlowSource(): TrafficSource {
  let table: { at: number; sites: QtvSite[] } | undefined;

  async function sites(ctx: SourceContext): Promise<QtvSite[]> {
    if (table && ctx.now() - table.at < TABLE_TTL_MS) return table.sites;
    try {
      const stream = await fetchStream(`${BASE}/refDir.csv`, { userAgent: ctx.userAgent });
      const decoder = new TextDecoder();
      let csv = "";
      for await (const chunk of stream) csv += decoder.decode(chunk, { stream: true });
      const found = parseQtvTable(csv);
      if (!found.length) throw new Error("no usable stations");
      table = { at: ctx.now(), sites: found };
      ctx.log(`bison-fute-flow: ${found.length} stations with a stretch of road`);
    } catch (err) {
      // the stations rarely change: keep the ones we have and try again in an hour
      if (!table) throw new Error(`station table: ${(err as Error).message}`);
      ctx.log(`bison-fute-flow: keeping the old station table: ${(err as Error).message}`);
      table.at = ctx.now() - TABLE_TTL_MS + 3600_000;
    }
    return table.sites;
  }

  return {
    info: {
      id: "bison-fute-flow",
      name: "Bison Futé – vitesses sur le réseau national",
      country: "FR",
      publisher: "Bison Futé, directions interdépartementales des routes",
      license: "Licence Ouverte 2.0",
      attribution: "Bison Futé / DIR (Licence Ouverte 2.0)",
      homepage: "https://www.bison-fute.gouv.fr/donnees-sur-la-circulation-du.html",
      provides: ["flow"],
      pollIntervalS: 360,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const known = await sites(ctx);
      const wanted = new Set(known.map((s) => s.id));
      const values = new Map<string, QtvValue>();
      const stream = await fetchStream(`${BASE}/qtvDir.xml`, { userAgent: ctx.userAgent });
      await streamRecords(stream, "siteMeasurements", (node) => {
        const parsed = parseQtvValue(node);
        if (parsed && wanted.has(parsed.id)) values.set(parsed.id, parsed.value);
      });
      const { errors, ...snapshot } = await qtvSnapshot(known, values, ctx.matcher, ctx.now());
      if (errors) ctx.log(`bison-fute-flow: ${errors} map-matching requests failed`);
      return snapshot;
    },
  };
}

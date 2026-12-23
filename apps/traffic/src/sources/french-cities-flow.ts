import type { Position } from "@openwebmap/shared";
import {
  type HamburgClass,
  type HamburgSegment,
  hamburgSnapshot,
  segmentKey,
} from "./hamburg-flow.ts";
import type { SourceContext, SourceSnapshot, TrafficSource } from "./types.ts";

/**
 * The traffic state of the streets of two French cities, as GeoJSON lines from their open data
 * portals (Opendatasoft, no registration). Same idea as Verkehrslage Hamburg, so the matching
 * and the rules for what slows the router are the same (`hamburgSnapshot`).
 *
 * The lines run the way the traffic drives (checked 2026-12-23 on dual carriageways: 126 of 126
 * in Bordeaux, 93 of 95 in Rennes, the other two unclear).
 *
 * - **Bordeaux** (`bordeaux-flow`): 687 segments with a state only: the ring road and the main streets.
 * - **Rennes** (`rennes-flow`): 2,859 segments with km/h from floating cars (Autoroutes Trafic),
 *   the number of cars and the state, 3 minutes old.
 */

const exportUrl = (portal: string, dataset: string) =>
  `https://${portal}/api/explore/v2.1/catalog/datasets/${dataset}/exports/geojson`;

/** Both are updated within minutes; what is older is a sensor that stopped. */
const MAX_AGE_MS = 20 * 60_000;
/**
 * Rennes: one car at full speed shows that a road is free, one slow car may be parking. Half of
 * the values rest on a single car (1,242 of 2,859 on 2026-12-23).
 */
const MIN_CARS_FOR_JAM = 2;

type Properties = Record<string, unknown>;
type Reading = Pick<HamburgSegment, "state" | "speedKph"> & { at: unknown };

/** One of Bordeaux's features; undefined without a known state ("INCONNU"). */
export function bordeauxReading(p: Properties): Reading | undefined {
  const states: Record<string, HamburgClass> = {
    FLUIDE: "fliessend",
    DENSE: "dicht",
    // the only class for a jam, so not taken for the worst of Hamburg's two
    EMBOUTEILLE: "zäh",
  };
  const state = states[String(p.etat)];
  return state && { state, at: p.mdate };
}

/** One of Rennes' features; undefined without a state, or for a slow-down only one car reports. */
export function rennesReading(p: Properties): Reading | undefined {
  const speedKph = p.averagevehiclespeed;
  if (typeof speedKph !== "number") return undefined;
  const crawling = speedKph < Number(p.vitesse_maxi) * 0.2;
  const states: Record<string, HamburgClass> = {
    freeFlow: "fliessend",
    heavy: "dicht",
    congested: crawling ? "gestaut" : "zäh",
  };
  const state = states[String(p.trafficstatus)];
  if (state !== "fliessend" && !(Number(p.vehicleprobemeasurement) >= MIN_CARS_FOR_JAM))
    return undefined;
  return state && { state, speedKph, at: p.datetime };
}

const isPosition = (p: unknown): p is Position =>
  Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** The segments with a current reading. Pure. */
export function parseCityFlow(
  json: unknown,
  read: (p: Properties) => Reading | undefined,
  source: string,
  idKey: string,
  now: number,
): HamburgSegment[] {
  const features = (json as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) throw new Error(`${source}: no features`);
  return features.flatMap(
    (f: { geometry?: { coordinates?: unknown }; properties?: Properties }) => {
      const p = f.properties ?? {};
      const reading = read(p);
      const at = Date.parse(String(reading?.at));
      const coords = f.geometry?.coordinates;
      const line = Array.isArray(coords) ? coords.filter(isPosition) : [];
      if (!reading || !(now - at <= MAX_AGE_MS) || line.length < 2 || !p[idKey]) return [];
      const { state, speedKph } = reading;
      return {
        key: segmentKey(line),
        id: `${source}:${p[idKey]}`,
        line,
        state,
        measuredAt: new Date(at).toISOString(),
        ...(speedKph === undefined ? {} : { speedKph }),
      };
    },
  );
}

function cityFlowSource(
  info: Pick<
    TrafficSource["info"],
    "id" | "name" | "publisher" | "license" | "attribution" | "homepage"
  >,
  url: string,
  read: (p: Properties) => Reading | undefined,
  idKey: string,
): TrafficSource {
  return {
    info: { ...info, country: "FR", provides: ["flow"], pollIntervalS: 300 },
    async poll(ctx: SourceContext): Promise<SourceSnapshot> {
      const res = await fetch(url, {
        headers: { "user-agent": ctx.userAgent },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
      const segments = parseCityFlow(await res.json(), read, info.id, idKey, ctx.now());
      // a portal that stopped updating must not look like a city without traffic
      if (!segments.length) throw new Error(`${info.id}: no current readings`);
      const { matchErrors, pending, ...snapshot } = await hamburgSnapshot(
        segments,
        ctx.matcher,
        ctx.now(),
        undefined,
        info.id,
      );
      if (matchErrors) ctx.log(`${info.id}: ${matchErrors} map-matching requests failed`);
      if (pending) ctx.log(`${info.id}: match budget used up, ${pending} segments next poll`);
      return snapshot;
    },
  };
}

export const createBordeauxFlowSource = () =>
  cityFlowSource(
    {
      id: "bordeaux-flow",
      name: "Bordeaux Métropole – état du trafic",
      publisher: "Bordeaux Métropole",
      license: "Licence Ouverte",
      attribution: "Bordeaux Métropole (Licence Ouverte)",
      homepage: "https://opendata.bordeaux-metropole.fr/explore/dataset/ci_trafi_l/",
    },
    exportUrl("opendata.bordeaux-metropole.fr", "ci_trafi_l"),
    bordeauxReading,
    "gid",
  );

export const createRennesFlowSource = () =>
  cityFlowSource(
    {
      id: "rennes-flow",
      name: "Rennes Métropole – état du trafic",
      publisher: "Rennes Métropole",
      license: "ODbL 1.0",
      attribution: "Rennes Métropole (ODbL)",
      homepage:
        "https://data.rennesmetropole.fr/explore/dataset/etat-du-trafic-en-temps-reel/information/",
    },
    exportUrl("data.rennesmetropole.fr", "etat-du-trafic-en-temps-reel"),
    rennesReading,
    "predefinedlocationreference",
  );

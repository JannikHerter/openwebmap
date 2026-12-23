import type { Position } from "@openwebmap/shared";
import {
  type EdgeReading,
  type HamburgClass,
  type HamburgSegment,
  hamburgSnapshot,
  segmentKey,
} from "./hamburg-flow.ts";
import {
  type EdgeSpeed,
  mapConcurrent,
  type SourceContext,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * The traffic state of the streets of three French cities, as GeoJSON lines from their open data
 * portals (Opendatasoft, no registration). Same idea as Verkehrslage Hamburg, so the matching
 * and the rules for what slows the router are the same (`hamburgSnapshot`).
 *
 * The lines run the way the traffic drives (checked 2026-12-23 on dual carriageways: 126 of 126
 * in Bordeaux, 93 of 95 in Rennes, the other two unclear).
 *
 * - **Bordeaux** (`bordeaux-flow`): 687 segments with a state only: the ring road and the main streets.
 * - **Rennes** (`rennes-flow`): 2,859 segments with km/h from floating cars (Autoroutes Trafic),
 *   the number of cars and the state, 3 minutes old.
 * - **Strasbourg** (`strasbourg-flow`): about 390 segments of the city's traffic control (SIRAC) with
 *   a state, the vehicles counted and how long the detectors were occupied.
 */

const exportUrl = (portal: string, dataset: string) =>
  `https://${portal}/api/explore/v2.1/catalog/datasets/${dataset}/exports/geojson`;

/** All are updated within minutes; what is older is a sensor that stopped. */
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

/**
 * Vehicles an hour below which Strasbourg's detectors don't tell a jam: someone parked on one, or
 * waits on it for a green light.
 */
const MIN_FLOW_FOR_JAM = 100;

/**
 * One of Strasbourg's features; undefined for
 * - a detector that sends nothing: its rate is -1, its state "dense" or free all the same;
 * - a cycle path: "Cyclistes …" or "Cyc. …", and some without a telling name. They count, but
 *   have no speed (`vitessebrp`), which every road with a count has;
 * - a slow-down where hardly anything drives: nothing in the last minutes, or too little over
 *   the last half hour (`debitlisse`, vehicles an hour). A detector that hangs looks like that.
 */
export function strasbourgReading(p: Properties): Reading | undefined {
  const states: Record<string, HamburgClass> = { 1: "fliessend", 2: "dicht", 3: "zäh" };
  const state = states[String(p.etat)];
  const flow = Number(p.debitlisse);
  if (!state || !(Number(p.taux ?? -1) >= 0)) return undefined;
  if (/^cy/i.test(String(p.name)) || (flow > 0 && !(Number(p.vitessebrp) > 0))) return undefined;
  if (state !== "fliessend" && !(Number(p.debit) > 0 && flow >= MIN_FLOW_FOR_JAM)) return undefined;
  return { state, at: p.ts };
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

/**
 * The speeds of the slow edges. Half of Rennes' segments are shorter than 76 m, and an edge can be
 * over a kilometre long: a jam on its last 13 m must not slow all of it. So an edge's speed is
 * its length over the time it takes: the slow parts at their speed, the rest at Valhalla's.
 */
export async function coveredSpeeds(
  readings: readonly EdgeReading[],
  matcher: Pick<SourceContext["matcher"], "locate">,
): Promise<Map<number, EdgeSpeed>> {
  const byEdge = new Map<number, EdgeReading[]>();
  for (const r of readings) {
    const known = byEdge.get(r.edge.id);
    if (known) known.push(r);
    else byEdge.set(r.edge.id, [r]);
  }
  const speeds = new Map<number, EdgeSpeed>();
  await mapConcurrent([...byEdge.values()], 4, async (all) => {
    const slow = all.filter((r) => r.speed).sort((a, b) => b.edge.lengthM - a.edge.lengthM);
    const [main] = slow;
    if (!main?.speed) return;
    const { id, speedKph: usualKph } = main.edge;
    // the match says how much of its first and last edge it covers, not how long they are
    const near = main.whole ? [] : await matcher.locate(main.at, 5).catch(() => []);
    const lengthM = main.whole ? main.edge.lengthM : near.find((e) => e.id === id)?.lengthM;
    if (!lengthM) return;
    const covered = all.reduce((sum, r) => sum + r.edge.lengthM, 0);
    // (segments that overlap count by their share)
    const share = Math.min(1, lengthM / covered);
    let time = (lengthM - Math.min(lengthM, covered)) / usualKph;
    for (const r of all) time += (r.edge.lengthM * share) / (r.speed?.speedKph ?? usualKph);
    const speedKph = lengthM / time;
    if (speedKph < usualKph * 0.85) speeds.set(id, { ...main.speed, speedKph });
  });
  return speeds;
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
      const readings: EdgeReading[] = [];
      const { matchErrors, pending, ...snapshot } = await hamburgSnapshot(
        segments,
        ctx.matcher,
        ctx.now(),
        undefined,
        info.id,
        readings,
      );
      snapshot.edgeSpeeds = await coveredSpeeds(readings, ctx.matcher);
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

export const createStrasbourgFlowSource = () =>
  cityFlowSource(
    {
      id: "strasbourg-flow",
      name: "Strasbourg – SIRAC, trafic en temps réel",
      publisher: "Ville et Eurométropole de Strasbourg",
      license: "Licence Ouverte",
      attribution: "Ville et Eurométropole de Strasbourg (Licence Ouverte)",
      homepage: "https://data.strasbourg.eu/explore/dataset/sirac_flux_trafic/",
    },
    exportUrl("data.strasbourg.eu", "sirac_flux_trafic"),
    strasbourgReading,
    "ident",
  );

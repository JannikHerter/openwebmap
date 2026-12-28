import type { Position } from "@openwebmap/shared";
import { describeError } from "@openwebmap/shared/errors";
import {
  descendants,
  fetchStream,
  numberOf,
  path,
  streamRecords,
  textOf,
  type XmlNode,
} from "../xml.ts";
import {
  type ChainPoint,
  chainDirection,
  chainHeadings,
  type Detector,
  detectorSnapshot,
} from "./detectors.ts";
import type { SourceSnapshot, TrafficSource } from "./types.ts";

/**
 * CITA (Luxembourg motorway traffic centre): speed, occupancy and flow of ~250 motorway
 * detectors, DATEX II v2 MeasuredDataPublication, one file per road, new every 5 minutes.
 * CC0 (https://data.public.lu/en/datasets/5c701a900f7fb027d89849db/).
 *
 * Quirks:
 * - Site ids are `<road>.<carriageway>.<metres>`: `A1.GT.35069` and `A1.TG.35069` are the two
 *   directions at the same point. Main carriageways come in pairs whose codes are reversed
 *   (GT/TG, GW/WG, …); ramps have other codes and are left out.
 * - Detectors in tunnels have the tunnel in the code: `<from>T<tunnel><to>`, e.g. `A7.FTGRN`
 *   and `A7.NTGRF` (Grouft tunnel), `A1.GTHOT`/`A1.TTHOG` (Howald). They lie on
 *   the main carriageway `<from><to>` (A7.FN): their metres continue its kilometre points and
 *   their ALERT-C direction is its one (checked on all roads 2026-12-09), so they join it.
 * - `directionBoundOnLinearSection` (inbound/outbound) can't be trusted (both directions of the
 *   A13 carry the same one), so the driving direction comes from the geometry: the opposite
 *   carriageway lies to the left (`chainDirection`).
 * - A site without vehicles in the period has no speed and no position: it is left out of that
 *   poll, and its neighbours link past it.
 */

const ROADS = ["a1", "a3", "a4", "a6", "a7", "a13", "b40"] as const;
/**
 * How far a tunnel detector may lie from its matched tube (`maxSnapM`). Inside tunnels the
 * feed's positions and OSM's tubes (mapped without GPS) differ more than outside: up to 15.9 m
 * in the Grouft tunnel (2026-12-09), where the opposite tube was at least 24 m away, outside
 * this allowance. Matching in driving direction makes the opposite (one-way) tube unlikely
 * too, as long as the chain's direction is right.
 */
const TUNNEL_SNAP_M = 20;
const BASE = "https://www.cita.lu/info_trafic/datex/trafficstatus_";

export interface CitaSite {
  id: string;
  road: string;
  code: string;
  /** Metres along the road. */
  along: number;
  position: Position;
  speedKph?: number;
  measuredAt: string;
}

/**
 * Fewer vehicles than this per hour and the speed is dropped: one truck or maintenance
 * vehicle at night would otherwise slow the motorway around it (as `MIN_VEHICLES` for MIV:
 * 3 vehicles in 5 minutes). On a Sunday morning (2026-12-06) 4 of 236 sites with a speed
 * were below it.
 */
export const MIN_FLOW_PER_H = 36;

/**
 * Whether speed, flow and occupancy can be true together. Density = flow / speed, and the
 * occupancy follows from the density (≈ 0.6 % per vehicle/km with ~6 m per vehicle). The feed's
 * flow is over all lanes and its occupancy per lane, so good readings imply up to ~4× the
 * measured occupancy (2026-12-06: at most 3.6×); a broken speed implied 30× (4 km/h at 801
 * veh/h and 3 % occupancy, A1.GT.6130), which would have been a jam in routing.
 */
export function plausibleSpeed(speedKph: number, flowPerH?: number, occupancyPct?: number) {
  if (flowPerH !== undefined && flowPerH < MIN_FLOW_PER_H) return false;
  if (flowPerH === undefined || occupancyPct === undefined) return true;
  return ((flowPerH / speedKph) * 0.6) / (occupancyPct + 1) <= 10;
}

/** One `siteMeasurements` element. */
export function parseCitaSite(node: XmlNode): CitaSite | undefined {
  const id = path(node, "measurementSiteReference")?.attrs.id;
  const measuredAt = textOf(path(node, "measurementTimeDefault"));
  const parts = /^([A-Z]+\d+)\.([A-Z0-9]+)\.(\d+)$/.exec(id ?? "");
  if (!id || !parts || !measuredAt || Number.isNaN(Date.parse(measuredAt))) return undefined;
  let position: Position | undefined;
  let speedKph: number | undefined;
  let flowPerH: number | undefined;
  let occupancyPct: number | undefined;
  for (const data of descendants(node, "basicData")) {
    const shown = path(data, "pertinentLocation", "locationForDisplay");
    const lat = numberOf(path(shown, "latitude"));
    const lon = numberOf(path(shown, "longitude"));
    if (!position && lat !== undefined && lon !== undefined) position = [lon, lat];
    if (data.attrs.type === "TrafficSpeed") {
      const speed = numberOf(path(data, "averageVehicleSpeed", "speed"));
      if (speed !== undefined && speed > 0 && speed < 250) speedKph = speed;
    }
    if (data.attrs.type === "TrafficFlow")
      flowPerH = numberOf(path(data, "vehicleFlow", "vehicleFlowRate"));
    if (data.attrs.type === "TrafficConcentration")
      occupancyPct = numberOf(path(data, "occupancy", "percentage"));
  }
  if (speedKph !== undefined && !plausibleSpeed(speedKph, flowPerH, occupancyPct))
    speedKph = undefined;
  if (
    !position ||
    !(position[0] > 5.6 && position[0] < 6.6 && position[1] > 49.3 && position[1] < 50.3)
  )
    return undefined;
  const site: CitaSite = {
    id,
    road: parts[1] as string,
    code: parts[2] as string,
    along: Number(parts[3]),
    position,
    measuredAt: new Date(measuredAt).toISOString(),
  };
  if (speedKph !== undefined) site.speedKph = speedKph;
  return site;
}

const reversed = (s: string) => [...s].reverse().join("");

/** The carriageway a site code is on: a tunnel tube `<from>T<tunnel><to>` is on `<from><to>`. */
export function citaCarriageway(code: string): string {
  const tunnel = /^([A-Z])T[A-Z]{2}([A-Z])$/.exec(code);
  return tunnel ? `${tunnel[1]}${tunnel[2]}` : code;
}

/**
 * The detectors of the main carriageways (with their tunnel tubes): chains whose reversed code
 * exists on the same road, each with the direction found against that opposite chain. Chains
 * without a clear direction are left out.
 */
export function citaDetectors(sites: readonly CitaSite[]): Detector[] {
  const chains = new Map<string, Array<CitaSite & ChainPoint>>();
  for (const s of sites) {
    const key = `${s.road}.${citaCarriageway(s.code)}`;
    const list = chains.get(key);
    if (list) list.push(s);
    else chains.set(key, [s]);
  }
  const out: Detector[] = [];
  for (const [key, chain] of chains) {
    const first = chain[0] as CitaSite;
    const opposite = chains.get(`${first.road}.${reversed(citaCarriageway(first.code))}`);
    if (!opposite || opposite === chain || chain.length < 2) continue;
    const direction = chainDirection(chain, opposite);
    if (!direction) continue;
    for (const [point, heading] of chainHeadings(chain, direction)) {
      const s = point as CitaSite;
      const d: Detector = { id: s.id, chain: key, position: s.position, heading };
      if (citaCarriageway(s.code) !== s.code) d.maxSnapM = TUNNEL_SNAP_M;
      if (s.speedKph !== undefined) {
        d.speedKph = s.speedKph;
        d.measuredAt = s.measuredAt;
      }
      out.push(d);
    }
  }
  return out;
}

export function createCitaFlowSource(): TrafficSource {
  return {
    info: {
      id: "cita-flow",
      name: "CITA – motorway detector speeds (Luxembourg)",
      country: "LU",
      publisher: "Administration des ponts et chaussées – CITA",
      license: "CC0 1.0",
      attribution: "CITA / Administration des ponts et chaussées",
      homepage: "https://data.public.lu/en/datasets/5c701a900f7fb027d89849db/",
      provides: ["flow"],
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites: CitaSite[] = [];
      const failed: string[] = [];
      for (const road of ROADS) {
        try {
          const stream = await fetchStream(`${BASE}${road}`, { userAgent: ctx.userAgent });
          await streamRecords(stream, "siteMeasurements", (node) => {
            const site = parseCitaSite(node);
            if (site) sites.push(site);
          });
        } catch (err) {
          failed.push(`${road}: ${describeError(err)}`);
        }
      }
      if (failed.length === ROADS.length) throw new Error(`CITA: ${failed.join("; ")}`);
      if (failed.length) ctx.log(`cita-flow: ${failed.join("; ")}`);
      const detectors = citaDetectors(sites);
      const snapshot = await detectorSnapshot("cita-flow", detectors, ctx.matcher, ctx.now());
      if (snapshot.matchErrors)
        ctx.log(`cita-flow: ${snapshot.matchErrors} map-matching requests failed`);
      if (snapshot.pending)
        ctx.log(`cita-flow: match budget used up, ${snapshot.pending} links next poll`);
      const { matchErrors: _e, pending: _p, ...result } = snapshot;
      return result;
    },
  };
}

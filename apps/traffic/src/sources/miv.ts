import type { Position } from "@openwebmap/shared";
import { describeError } from "@openwebmap/shared/errors";
import { childrenNamed, fetchStream, path, streamRecords, textOf, type XmlNode } from "../xml.ts";
import { type Detector, detectorSnapshot, type Heading, laneHeading } from "./detectors.ts";
import type { SourceContext, SourceSnapshot, TrafficSource } from "./types.ts";

/**
 * Meten-in-Vlaanderen (MIV, Agentschap Wegen en Verkeer – Verkeerscentrum): 1-minute values of
 * ~5,100 loop detectors (one per lane) on the Flemish motorways and some regional roads.
 * Modellicentie Gratis Hergebruik v1.0 (free reuse with attribution).
 *
 * - configuratie/xml: the detectors (`meetpunt`) with carriageway (`Ident_8`), lane
 *   (`Rijstrook`) and position. Changes rarely; loaded once a day.
 * - verkeersdata: per detector and vehicle class the count and mean speed of the last minute.
 *
 * Quirks:
 * - Plain http: the https certificate chain is incomplete (no intermediate certificate).
 * - `Kmp_Rsys` is not a usable kilometre point (E19 "kmpt 3.3" has 0,335, "kmpt 13.3" 1,354),
 *   so detectors are ordered by position and the driving direction comes from the lanes:
 *   R10 is the rightmost lane, higher numbers lie further left (R09/R08 are extra lanes on the
 *   right).
 * - Decimal commas in the configuration.
 * - Speeds 251 (initial value), 252 (no vehicles) and 254 (not computable) are not speeds.
 */

const BASE = "http://miv.opendata.belfla.be/miv";
const CONFIG_TTL_MS = 24 * 3600_000;
/**
 * A cross-section's minute needs this many vehicles: one truck at 85 km/h on a quiet night
 * would otherwise slow the motorway around it.
 */
export const MIN_VEHICLES = 3;
/** A lane's minute this much older than its cross-section's newest is left out (a stuck lane). */
const LANE_SKEW_MS = 5 * 60_000;

export interface MivLane {
  id: string;
  /** Carriageway: road number + direction (`A0010001`). */
  carriageway: string;
  /** Kilometre point as written (only used to group the lanes of a cross-section). */
  kmp: string;
  /** Lane number, R10 = rightmost. */
  lane: number;
  position: Position;
}

const decimal = (s: string | undefined) => Number((s ?? "").replace(",", "."));

/**
 * One `meetpunt` of the configuration, or undefined when it isn't a lane of a main carriageway
 * (`Ident_8` ending in 0001/0002; ramps and junctions have other suffixes, lanes other than
 * `R…` are hard shoulders, bus and rush-hour lanes).
 */
export function parseMivLane(node: XmlNode): MivLane | undefined {
  const id = node.attrs.unieke_id;
  const carriageway = textOf(path(node, "Ident_8"));
  const kmp = textOf(path(node, "Kmp_Rsys"));
  const lane = /^R(\d\d)$/.exec(textOf(path(node, "Rijstrook")) ?? "")?.[1];
  const lon = decimal(textOf(path(node, "lengtegraad_EPSG_4326")));
  const lat = decimal(textOf(path(node, "breedtegraad_EPSG_4326")));
  if (!id || !carriageway || !kmp || !lane || !/000[12]$/.test(carriageway)) return undefined;
  if (!(lon > 2 && lon < 6.5 && lat > 50 && lat < 52)) return undefined;
  return { id, carriageway, kmp, lane: Number(lane), position: [lon, lat] };
}

export interface CrossSection {
  id: string;
  carriageway: string;
  /** Lane ids, rightmost first. */
  lanes: string[];
  position: Position;
  heading: Heading;
}

/**
 * Groups the lanes into cross-sections (same carriageway and kilometre point) with their
 * driving direction; cross-sections whose lanes give no direction (one lane, implausible
 * spacing) are left out.
 */
export function mivCrossSections(lanes: readonly MivLane[]): CrossSection[] {
  const groups = new Map<string, MivLane[]>();
  for (const lane of lanes) {
    const key = `${lane.carriageway}-${decimal(lane.kmp)}`;
    const list = groups.get(key);
    if (list) list.push(lane);
    else groups.set(key, [lane]);
  }
  const out: CrossSection[] = [];
  for (const [id, group] of groups) {
    group.sort((a, b) => a.lane - b.lane);
    const heading = laneHeading(group.map((l) => l.position));
    if (!heading) continue;
    const n = group.length;
    const lon = group.reduce((s, l) => s + l.position[0], 0) / n;
    const lat = group.reduce((s, l) => s + l.position[1], 0) / n;
    out.push({
      id,
      carriageway: (group[0] as MivLane).carriageway,
      lanes: group.map((l) => l.id),
      position: [lon, lat],
      heading,
    });
  }
  return out;
}

export interface MivValue {
  /** Vehicles in the minute. */
  count: number;
  /** Σ count / speed over the vehicle classes, for the harmonic mean over all of them. */
  inverseSpeedSum: number;
  measuredAt: string;
}

/**
 * The valid values of one `meetpunt` of verkeersdata: only when the detector is available,
 * not defect, valid and current, and only vehicle classes with vehicles and a real speed.
 * Undefined when nothing is left (e.g. no vehicles this minute).
 */
export function parseMivValue(node: XmlNode): { id: string; value: MivValue } | undefined {
  const id = node.attrs.unieke_id;
  const measuredAt = textOf(path(node, "tijd_waarneming"));
  const flag = (name: string) => textOf(path(node, name));
  if (!id || !measuredAt || Number.isNaN(Date.parse(measuredAt))) return undefined;
  if (flag("beschikbaar") !== "1" || flag("defect") !== "0" || flag("geldig") !== "0")
    return undefined;
  if (flag("actueel_publicatie") === "0") return undefined;
  let count = 0;
  let inverseSpeedSum = 0;
  for (const data of childrenNamed(node, "meetdata")) {
    const n = Number(textOf(path(data, "verkeersintensiteit")));
    const v = Number(textOf(path(data, "voertuigsnelheid_harmonisch")));
    if (!(n > 0) || !(v > 0 && v <= 250)) continue;
    count += n;
    inverseSpeedSum += n / v;
  }
  if (count === 0) return undefined;
  return { id, value: { count, inverseSpeedSum, measuredAt } };
}

/**
 * The detectors for `detectorSnapshot`: each cross-section with the harmonic mean speed over
 * the vehicles of all its lanes (the space-mean speed, what a driver experiences) and the
 * newest observation time; lanes more than `LANE_SKEW_MS` older than that are left out, so a
 * stuck lane can't pass the age check on its neighbours' time. Without a speed when its lanes
 * counted fewer than `MIN_VEHICLES`.
 */
export function mivDetectors(
  sections: readonly CrossSection[],
  values: ReadonlyMap<string, MivValue>,
): Detector[] {
  return sections.map((s) => {
    const d: Detector = {
      id: s.id,
      chain: s.carriageway,
      position: s.position,
      heading: s.heading,
    };
    const lanes = s.lanes.flatMap((lane) => values.get(lane) ?? []);
    const newest = Math.max(...lanes.map((v) => Date.parse(v.measuredAt)));
    let count = 0;
    let inverse = 0;
    for (const v of lanes) {
      if (Date.parse(v.measuredAt) < newest - LANE_SKEW_MS) continue;
      count += v.count;
      inverse += v.inverseSpeedSum;
    }
    if (count >= MIN_VEHICLES && inverse > 0 && Number.isFinite(newest)) {
      d.speedKph = count / inverse;
      d.measuredAt = new Date(newest).toISOString();
    }
    return d;
  });
}

export function createMivSource(): TrafficSource {
  let config: { at: number; sections: CrossSection[] } | undefined;

  async function loadConfig(ctx: SourceContext): Promise<CrossSection[]> {
    if (config && ctx.now() - config.at < CONFIG_TTL_MS) return config.sections;
    const lanes: MivLane[] = [];
    try {
      const stream = await fetchStream(`${BASE}/configuratie/xml`, { userAgent: ctx.userAgent });
      await streamRecords(stream, "meetpunt", (node) => {
        const lane = parseMivLane(node);
        if (lane) lanes.push(lane);
      });
      if (!lanes.length) throw new Error("no usable lanes");
    } catch (err) {
      // a failed refresh keeps the configuration we have (detectors rarely change) and is
      // tried again in an hour, not every poll
      if (!config) throw new Error(`MIV configuration: ${describeError(err)}`);
      ctx.log(`miv: configuration refresh failed, keeping the old one: ${describeError(err)}`);
      config.at = ctx.now() - CONFIG_TTL_MS + 3600_000;
      return config.sections;
    }
    const sections = mivCrossSections(lanes);
    config = { at: ctx.now(), sections };
    ctx.log(`miv: configuration loaded (${lanes.length} lanes, ${sections.length} cross-sections)`);
    return sections;
  }

  return {
    info: {
      id: "miv",
      name: "Meten-in-Vlaanderen – loop detector speeds",
      country: "BE",
      publisher: "Agentschap Wegen en Verkeer – Vlaams Verkeerscentrum",
      license: "Modellicentie Gratis Hergebruik v1.0",
      attribution: "Agentschap Wegen en Verkeer (Modellicentie Gratis Hergebruik)",
      homepage:
        "https://www.vlaanderen.be/datavindplaats/catalogus/meten-in-vlaanderen-minuutwaarden-verkeersmetingen",
      provides: ["flow"],
      pollIntervalS: 120,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sections = await loadConfig(ctx);
      const values = new Map<string, MivValue>();
      const stream = await fetchStream(`${BASE}/verkeersdata`, { userAgent: ctx.userAgent });
      await streamRecords(stream, "meetpunt", (node) => {
        const parsed = parseMivValue(node);
        if (parsed) values.set(parsed.id, parsed.value);
      });
      const detectors = mivDetectors(sections, values);
      const snapshot = await detectorSnapshot("miv", detectors, ctx.matcher, ctx.now());
      if (snapshot.matchErrors)
        ctx.log(`miv: ${snapshot.matchErrors} map-matching requests failed`);
      if (snapshot.pending)
        ctx.log(`miv: match budget used up, ${snapshot.pending} links next poll`);
      const { matchErrors: _e, pending: _p, ...result } = snapshot;
      return result;
    },
  };
}

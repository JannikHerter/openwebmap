import { flowLevel } from "@openwebmap/shared";
import { transverseMercator } from "@openwebmap/shared/projections";
import { lineAround, POINT_RADIUS_M, POINT_REACH_M } from "../road-point.ts";
import { germanTime } from "../schedule.ts";
import type { LocatedEdge } from "../valhalla.ts";
import { child, fetchStream, numberOf, streamRecords, textOf, type XmlNode } from "../xml.ts";
import { plausibleSpeed } from "./cita-flow.ts";
import {
  addSlowEdge,
  type ChainPoint,
  chainDirection,
  chainHeadings,
  type Heading,
  MAX_VALUE_AGE_MS,
} from "./detectors.ts";
import { emptySnapshot, flowCompactor, forEachConcurrent, type TrafficSource } from "./types.ts";

const URL = "https://informo.madrid.es/informo/tmadrid/pm.xml";
// ETRS89 / UTM zone 30N (EPSG:25830)
const unproject = transverseMercator({ lon0: -3, k0: 0.9996, x0: 500_000, y0: 0 });

interface Site extends ChainPoint {
  id: string;
  speedKph?: number;
}

/**
 * PM + carriageway (1 inner, 2 outer) + hectometre + position (1 main carriageway).
 * Other codes include slip roads, parallel roads and approaches to Madrid. Keep a detector
 * without a usable speed for the direction of its neighbours.
 */
export function parseMadridSite(pm: XmlNode): Site | undefined {
  const id = textOf(child(pm, "descripcion"));
  if (!id || !/^PM[12]\d{3}1$/.test(id)) return undefined;
  const metres = (key: string) => Number(textOf(child(pm, key))?.replace(",", "."));
  const x = metres("st_x");
  const y = metres("st_y");
  if (!(x > 400_000 && x < 500_000 && y > 4_400_000 && y < 4_500_000)) return undefined;
  const site: Site = { id, position: unproject(x, y), along: Number(id.slice(3, 6)) };
  const speed = numberOf(child(pm, "velocidad"));
  const flow = numberOf(child(pm, "intensidad"));
  const occupancy = numberOf(child(pm, "ocupacion"));
  if (
    textOf(child(pm, "error")) === "N" &&
    speed &&
    speed > 0 &&
    speed < 250 &&
    flow !== undefined &&
    occupancy !== undefined &&
    occupancy >= 0 &&
    occupancy <= 100 &&
    plausibleSpeed(speed, flow, occupancy)
  )
    site.speedKph = speed;
  return site;
}

/** Madrid and Berlin keep the same clock, including the summer time changes. */
function fileTime(text: string) {
  const [, d, m, y, h, min, s] =
    /^(\d\d?)\/(\d\d?)\/(\d{4}) (\d\d?):(\d\d):(\d\d)$/.exec(text) ?? [];
  if (!y) return Number.NaN;
  return germanTime(Number(y), Number(m), Number(d), Number(h), Number(min)) + Number(s) * 1000;
}

/** The inner ring goes with increasing kilometres. Require the positions to agree, too:
 * Madrid warns that some detectors still have old codes. */
export function madridReadings(sites: Site[]) {
  const inner = sites.filter((s) => s.id[2] === "1");
  const outer = sites.filter((s) => s.id[2] === "2");
  const readings = [];
  for (const [chain, opposite, direction] of [
    [inner, outer, 1],
    [outer, inner, -1],
  ] as const) {
    if (chainDirection(chain, opposite) !== direction) continue;
    const headings = chainHeadings(chain, direction);
    for (const site of chain) {
      const heading = headings.get(site);
      if (heading && site.speedKph) readings.push({ ...site, speedKph: site.speedKph, heading });
    }
  }
  return readings;
}

/** Only an unambiguous edge of the ring itself, driving the way the detectors say. */
export function madridEdge([east, north]: Heading, near: readonly LocatedEdge[]) {
  const [edge, other] = near;
  if (!edge || edge.distanceM > 6 || (other && other.distanceM - edge.distanceM < 8)) return;
  if (edge.use !== "road" || !edge.names.includes("M-30") || edge.heading === undefined) return;
  const angle = (edge.heading * Math.PI) / 180;
  if (east * Math.sin(angle) + north * Math.cos(angle) >= Math.cos(Math.PI / 4)) return edge;
}

export function createMadridFlowSource(): TrafficSource {
  return {
    info: {
      id: "madrid-flow",
      name: "Madrid – tráfico en tiempo real (M-30, datos adaptados)",
      country: "ES",
      publisher: "Ayuntamiento de Madrid",
      license: "CC BY 4.0 · modified by OpenWebMap",
      attribution: "Ayuntamiento de Madrid (CC BY 4.0), modified",
      homepage: "https://datos.madrid.es/dataset/202087-0-trafico-intensidad",
      provides: ["flow"],
      pollIntervalS: 300,
    },
    async poll(ctx) {
      const sites: Site[] = [];
      let at = Number.NaN;
      const stream = await fetchStream(URL, ctx);
      await streamRecords(stream, ["fecha_hora", "pm"], (node) => {
        if (node.name === "fecha_hora") at = fileTime(node.text.trim());
        else {
          const site = parseMadridSite(node);
          if (site) sites.push(site);
        }
      });
      // Drop stale speeds immediately. TrafficState marks an empty flow as a failed refresh.
      if (!(Math.abs(ctx.now() - at) <= MAX_VALUE_AGE_MS)) return emptySnapshot();
      const measuredAt = new Date(at).toISOString();
      const readings = madridReadings(sites);
      const snapshot = emptySnapshot();
      snapshot.dataAt = at;
      snapshot.itemCount = readings.length;
      const compact = flowCompactor();
      let errors = 0;
      await forEachConcurrent(readings, 6, async (r) => {
        let near: readonly LocatedEdge[];
        try {
          near = await ctx.matcher.locate(r.position, POINT_RADIUS_M);
        } catch {
          errors++;
          return;
        }
        const edge = madridEdge(r.heading, near);
        if (!edge?.speedKph || !edge.lengthM || !edge.polyline) return;
        const coordinates = lineAround(edge, POINT_REACH_M);
        if (coordinates.length < 2) return;
        const freeFlowKph = edge.speedLimitKph ?? edge.speedKph;
        const id = `madrid-flow:${r.id}`;
        snapshot.matchedCount++;
        snapshot.flow.push(
          compact({
            id,
            source: "madrid-flow",
            speedKph: r.speedKph,
            freeFlowKph,
            level: flowLevel(r.speedKph, freeFlowKph),
            measuredAt,
            geometry: { type: "LineString", coordinates },
            ...(edge.roadClass ? { roadClass: edge.roadClass } : {}),
          }),
        );
        // No extrapolation onto adjoining roads or across long gaps between detectors.
        if (edge.lengthM <= 2 * POINT_REACH_M)
          addSlowEdge(
            snapshot.edgeSpeeds,
            { id: edge.id, speedKph: edge.speedKph },
            r.speedKph,
            freeFlowKph,
            id,
          );
      });
      if (errors) ctx.log(`madrid-flow: ${errors} map-matching requests failed`);
      return snapshot;
    },
  };
}

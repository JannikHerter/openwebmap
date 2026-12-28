import { flowLevel } from "@openwebmap/shared";
import { describeError } from "@openwebmap/shared/errors";
import { greekGridToWgs84 } from "@openwebmap/shared/projections";
import type { Matcher } from "../matcher.ts";
import { edgeOfPoint, type RoadPoint } from "../road-point.ts";
import { localParts } from "../schedule.ts";
import type { MatchedEdge } from "../valhalla.ts";
import { fetchStream, streamRecords } from "../xml.ts";
import {
  addSlowEdge,
  type ChainPoint,
  chainHeadings,
  REACH_M,
  referenceSpeed,
} from "./detectors.ts";
import { emptySnapshot, flowCompactor, forEachConcurrent, type TrafficSource } from "./types.ts";

const SITES =
  "https://data.nap.gov.gr/api/3/action/datastore_search?resource_id=4cb08ab4-435a-4d03-bc7f-a9c9172b8740&limit=1000";
const LIVE = "https://nap.imet.gr/attiki-odos/attiki-odos.xml";

// VDS chain, letter on its kilometre posts and whether traffic drives towards increasing
// kilometres. Checked against the directed motorways in OSM. The compass names alone would
// point across the road in bends. EWPM has inconsistent posts and ramps have no such chain.
const chains = new Map<string, [string, 1 | -1]>([
  ["ESS_Eastbound", ["A", 1]],
  ["ESS_Westbound", ["E", -1]],
  ["IWPM_Mesogion", ["M", 1]],
  ["IWPM_Katehaki", ["K", -1]],
  ["IWPM_W_Vrilissia", ["B", 1]],
  ["IWPM_W_Imittos", ["Y", -1]],
  ["IWPM_E_Rafina", ["P", 1]],
  ["IWPM_E_Stavros", ["X", -1]],
]);

interface Site {
  "Device ID": string;
  Roadname: string;
  Description: string;
  X: string;
  Y: string;
}

export function attikiSites(json: unknown): Map<string, RoadPoint> {
  const result = (json as { result?: { records?: Site[]; total?: number } } | null)?.result;
  if (!Array.isArray(result?.records) || result.total !== result.records.length)
    throw new Error("Attiki Odos: incomplete detector table");
  const groups = new Map<string, (ChainPoint & { id: string })[]>();
  const ids = new Set<string>();
  for (const row of result.records) {
    const id = row["Device ID"];
    if (!/^\d+$/.test(id)) continue;
    if (ids.has(id)) throw new Error("Attiki Odos: duplicate detector");
    ids.add(id);
    const chain = chains.get(row.Roadname);
    const post = /^VDS ([A-Z]) (\d+\.\d+)$/.exec(row.Description);
    if (!chain || post?.[1] !== chain[0]) continue;
    const position = greekGridToWgs84(Number(row.X), Number(row.Y));
    if (!(position[0] > 23.4 && position[0] < 24.1 && position[1] > 37.8 && position[1] < 38.2))
      continue;
    const list = groups.get(row.Roadname) ?? [];
    list.push({ id, position, along: Number(post[2]) });
    groups.set(row.Roadname, list);
  }
  const sites = new Map<string, RoadPoint>();
  for (const [name, [, direction]] of chains) {
    const list = groups.get(name) ?? [];
    const headings = chainHeadings(list, direction);
    for (const point of list) {
      const h = headings.get(point);
      if (h)
        sites.set(point.id, {
          position: point.position,
          bearing: Math.round((Math.atan2(h[0], h[1]) * 180) / Math.PI),
        });
    }
  }
  if (!sites.size) throw new Error("Attiki Odos: no numbered motorway detectors");
  return sites;
}

// End of the one-minute period in Athens local time. Discard the repeated hour at the
// autumn clock change: the same stamped file could also be an hour old.
function measuredTime(stamp: string, now: number): string | undefined {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00$/.test(stamp)) return;
  const times = [2, 3]
    .map((h) => Date.parse(`${stamp}Z`) - h * 3600_000)
    .filter((t) => {
      if (!Number.isFinite(t)) return false;
      const p = localParts(t, "Europe/Athens");
      return (
        new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)).toISOString() ===
        `${stamp}.000Z`
      );
    });
  const t = times[0];
  if (times.length === 1 && t !== undefined && t <= now && now - t <= 3 * 60_000)
    return new Date(t).toISOString();
}

export async function attikiSpeeds(xml: AsyncIterable<Uint8Array | string>, now: number) {
  const values = new Map<string, { speed: number; measuredAt: string }>();
  const times = new Map<string, string | undefined>();
  const ids = new Set<string>();
  await streamRecords(xml, "oneMinuteData", (root) => {
    for (const { name, attrs } of root.children) {
      const { unitID: id, timestamp, status } = attrs;
      if (name !== "vdsData" || !id || !timestamp) continue;
      if (ids.has(id)) {
        values.delete(id);
        continue;
      }
      ids.add(id);
      const speed = Number(attrs.speed),
        flow = Number(attrs.trafficFlow),
        occupancy = Number(attrs.occupancy);
      // A working detector can have as little as 20 s of data. Even then require ≥3 vehicles.
      if (
        status !== "1" ||
        !(
          speed >= 1 &&
          speed <= 160 &&
          flow >= 540 &&
          flow <= 12000 &&
          occupancy >= 0 &&
          occupancy <= 100
        )
      )
        continue;
      if (!times.has(timestamp)) times.set(timestamp, measuredTime(timestamp, now));
      const measuredAt = times.get(timestamp);
      if (measuredAt) values.set(id, { speed, measuredAt });
    }
  });
  return values;
}

export async function attikiSnapshot(
  sites: ReadonlyMap<string, RoadPoint>,
  values: Awaited<ReturnType<typeof attikiSpeeds>>,
  matcher: Pick<Matcher, "locate">,
) {
  const snapshot = emptySnapshot(),
    compact = flowCompactor();
  const measured = new Map<
    number,
    { edge: MatchedEdge; pace: number; count: number; origin: string }
  >();
  let errors = 0;
  await forEachConcurrent([...values], 4, async ([key, { speed, measuredAt }]) => {
    const point = sites.get(key);
    if (!point) return;
    snapshot.itemCount++;
    // Do not look past a closer ramp or the other carriageway for a matching bearing.
    const near = await matcher.locate(point.position, 15).catch(() => {
      errors++;
      return [];
    });
    const first = near[0];
    if (!first || first.distanceM > 10 || (near[1] && near[1].distanceM - first.distanceM < 3))
      return;
    const match = edgeOfPoint(point, [first]);
    const edge = match?.edges[0];
    if (!match || edge?.roadClass !== "motorway" || edge.use !== "road") return;
    snapshot.matchedCount++;
    const id = `attiki-odos:${key}`;
    const freeFlowKph = referenceSpeed(edge);
    snapshot.flow.push(
      compact({
        source: "attiki-odos",
        id,
        speedKph: speed,
        freeFlowKph,
        measuredAt,
        level: flowLevel(speed, freeFlowKph),
        roadClass: edge.roadClass,
        geometry: { type: "LineString", coordinates: match.shape },
      }),
    );
    // As with NDW, a short queue at one detector mustn't slow several kilometres of motorway.
    const group = measured.get(edge.id) ?? { edge, pace: 0, count: 0, origin: id };
    group.pace += 1 / speed;
    group.count++;
    measured.set(edge.id, group);
  });
  for (const { edge, pace, count, origin } of measured.values()) {
    if (edge.lengthM <= count * 2 * REACH_M)
      addSlowEdge(snapshot.edgeSpeeds, edge, count / pace, referenceSpeed(edge), origin);
  }
  return { ...snapshot, errors };
}

export function createAttikiOdosSource(): TrafficSource {
  let table: { refreshAt: number; sites: Map<string, RoadPoint> } | undefined;
  return {
    info: {
      id: "attiki-odos",
      name: "Attiki Odos – VDS",
      country: "GR",
      publisher: "Attiki Odos",
      license: "ODbL 1.0",
      attribution: "Attiki Odos, Greek National Access Point (ODbL 1.0, map-matched)",
      homepage:
        "https://data.nap.gov.gr/dataset/traffic-data-from-vehicle-detection-sensors-in-attiki-odos",
      provides: ["flow"],
      pollIntervalS: 60,
    },
    async poll(ctx) {
      if (!table || ctx.now() >= table.refreshAt) {
        try {
          const res = await fetch(SITES, {
            headers: { "user-agent": ctx.userAgent },
            signal: AbortSignal.timeout(20000),
          });
          if (!res.ok) throw new Error(`Attiki Odos sites: HTTP ${res.status}`);
          table = { refreshAt: ctx.now() + 24 * 3600_000, sites: attikiSites(await res.json()) };
        } catch (err) {
          if (!table) throw err;
          ctx.log(`attiki-odos: keeping the known sites: ${describeError(err)}`);
          table.refreshAt = ctx.now() + 3600_000;
        }
      }
      const xml = await fetchStream(LIVE, {
        userAgent: ctx.userAgent,
        signal: AbortSignal.timeout(20000),
      });
      const { errors, ...snapshot } = await attikiSnapshot(
        table.sites,
        await attikiSpeeds(xml, ctx.now()),
        ctx.matcher,
      );
      if (errors) ctx.log(`attiki-odos: ${errors} map-matching requests failed`);
      return snapshot;
    },
  };
}

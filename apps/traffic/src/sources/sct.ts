import { readFileSync } from "node:fs";
import type { Position, TrafficEvent } from "@openwebmap/shared";
import { distanceToLineM } from "../polyline.ts";
import { child, fetchStream, streamRecords, textOf, type XmlNode } from "../xml.ts";
import { applyStretches, freshJam, type StretchItem, speedWithQueue } from "./stretches.ts";
import { reportTime, type SourceSnapshot, type TrafficSource } from "./types.ts";

/**
 * Traffic reports of the Servei Català de Trànsit: queues, closures after accidents, fog and
 * works on all roads of Catalonia, which the DGT's feed (`dgt.ts`) leaves out.
 * https://analisi.transparenciacatalunya.cat/d/uyam-bs37
 *
 * Quirks (from seven readings on 23 and 24 December 2026):
 * - A report has its road, its two kilometres and one point somewhere on the stretch: at an end, in
 *   the middle, or beside it. Where the kilometres are comes from the kilometre posts of
 *   Spain's transport network (`catalonia-posts.txt`, made by scripts/data/catalonia-posts.ts).
 * - `data` is the time of the version. The last two digits of `identificador` count the versions.
 * - Works that close a road (`Calçada tallada`) say nothing reliable about when: the C-28 over the
 *   Bonaigua is closed nine hours a day and comes as closed for months. They aren't applied.
 */

const URL = "http://www.gencat.cat/transit/opendata/incidenciesGML.xml";

/** Queues get a new version now and then; of four, three were still there after 90 minutes. */
const JAM_MAX_MS = 4 * 3600_000;
/** After an accident a road is closed for hours. */
const CLOSURE_MAX_MS = 12 * 3600_000;
/** On the ring roads and motorways around Barcelona, where most queues are. */
const FREE_KPH = 80;
/**
 * How far a report's point may be from the road between its posts. Of 141 reports 90 are within
 * 220 m, then comes none until 430 m: another road with the same kilometres.
 */
const MAX_OFF_M = 250;
/** Closed for lorries only. */
const LIMITED = /cami[oó]|pesants|\bMMA\b|\d ?t\b|tones/i;

/** A route's kilometre posts, by their kilometre. */
export type Route = ReadonlyMap<number, Position>;

/** `catalonia-posts.txt`: a route per line, `<km> <lon> <lat>` in turn, each less the one before. */
export function readRoutes(text: string): Route[] {
  return text
    .split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const n = line.split(" ").map(Number);
      const route = new Map<number, Position>();
      let [km, lon, lat] = [0, 0, 0];
      for (let i = 0; i + 2 < n.length; i += 3) {
        km += n[i] as number;
        lon += n[i + 1] as number;
        lat += n[i + 2] as number;
        route.set(km, [lon / 1e5, lat / 1e5]);
      }
      return route;
    });
}

/**
 * The posts from one kilometre to another (rising), on the route that passes `near`. The ends move
 * to a whole kilometre, outwards or inwards, and to the next one inwards where that has no post.
 */
export function postsBetween(
  routes: readonly Route[],
  fromKm: number,
  toKm: number,
  near: Position,
  outwards: boolean,
): { posts: Position[]; km: number } | undefined {
  const [low, high] = outwards ? [Math.floor, Math.ceil] : [Math.ceil, Math.floor];
  let best: { posts: Position[]; km: number } | undefined;
  let bestM = MAX_OFF_M;
  for (const route of routes) {
    const first = route.has(low(fromKm)) ? low(fromKm) : low(fromKm) + 1;
    const last = route.has(high(toKm)) ? high(toKm) : high(toKm) - 1;
    if (first >= last || !route.has(first) || !route.has(last)) continue;
    const posts: Position[] = [];
    for (let km = first; km <= last; km++) {
      const post = route.get(km);
      if (post) posts.push(post);
    }
    const offM = distanceToLineM(near, posts);
    if (offM > bestM) continue;
    bestM = offM;
    best = { posts, km: last - first };
  }
  return best;
}

const CAUSES: Record<string, string> = {
  Accident: "accident",
  Avaria: "vehicleObstruction",
};

function kindOf(type: string, text: string): Pick<TrafficEvent, "kind" | "measure"> {
  if (type === "Obres") return { kind: "roadworks", measure: "MaintenanceWorks" };
  if (type !== "Retenció") return { kind: "hazard" };
  if (/calçada tallada/i.test(text)) return { kind: "closure", measure: "carriagewayClosures" };
  if (/retencions|congestió/i.test(text)) return { kind: "jam", measure: "AbnormalTraffic" };
  return { kind: "slow-traffic" };
}

/** One `mct2_v_afectacions_data` → one report. Pure, unit-tested. */
export function parseSct(
  record: XmlNode,
  routes: readonly Route[],
  now: number,
): StretchItem | undefined {
  const field = (name: string) => textOf(child(record, name)) ?? "";
  const id = field("identificador");
  const road = field("carretera");
  const text = field("descripcio");
  const type = field("descripcio_tipus");
  const at = textOf(child(child(child(record, "geom"), "Point"), "coordinates"))
    ?.split(",")
    .map(Number);
  if (!id || !road || !text || at?.length !== 2 || !at.every(Number.isFinite)) return undefined;
  const point = at as Position;

  const [startKm, endKm] = [field("pk_inici"), field("pk_fi")].map((km) =>
    km ? Number(km) : Number.NaN,
  ) as [number, number];
  const { kind, measure } = kindOf(type, text);
  const cause = field("causa");
  const note = field("cap_a");
  const updatedAt = field("data");
  const event: TrafficEvent = {
    id: `sct:${id.slice(0, -2)}`,
    source: "sct",
    kind,
    title: `${road} – ${text}`,
    description: [
      ...(cause && cause !== text ? [cause] : []),
      ...(startKm >= 0 && endKm >= 0 ? [`km ${startKm} – ${endKm}`] : []),
      ...(note ? [note] : []),
    ],
    road,
    active: true,
    blocking: false,
    geometry: { type: "Point", coordinates: point },
    updatedAt: reportTime(updatedAt, now),
  };
  if (measure) event.measure = measure;
  if (CAUSES[cause]) event.cause = CAUSES[cause];

  const item: StretchItem = { event };
  const way = field("sentit");
  const both = way === "Ambdos sentits";
  const rising = way === "Creixent";
  // (a direction that contradicts the kilometres: no telling which is right)
  if (!both && !(rising ? startKm < endKm : way === "Decreixent" && startKm > endKm)) return item;
  const stretch = postsBetween(
    routes,
    Math.min(startKm, endKm),
    Math.max(startKm, endKm),
    point,
    kind !== "closure",
  );
  if (!stretch) return item;
  const posts = both || rising ? stretch.posts : stretch.posts.toReversed();
  item.stretch = {
    from: posts[0] as Position,
    to: posts.at(-1) as Position,
    via: posts.slice(1, -1),
    both,
    road,
    lengthM: stretch.km * 1000,
  };

  if (kind === "closure" && both) event.measure = "roadClosed";
  if (kind === "closure" && !LIMITED.test(note) && freshJam(updatedAt, now, CLOSURE_MAX_MS))
    item.closure = "hard";
  if (kind === "jam" && freshJam(updatedAt, now, JAM_MAX_MS))
    item.jamKph = speedWithQueue(stretch.km, Math.abs(endKm - startKm), FREE_KPH);
  return item;
}

export function createSctSource(): TrafficSource {
  let routes: Route[] | undefined;
  return {
    info: {
      id: "sct",
      name: "Servei Català de Trànsit – incidències viàries",
      country: "ES",
      publisher: "Servei Català de Trànsit",
      license: "Llicència oberta d'ús d'informació - Catalunya",
      attribution:
        "Generalitat de Catalunya. Departament d'Interior i Seguretat Pública. Servei Català de Trànsit " +
        "(Llicència oberta d'ús d'informació - Catalunya); km: obra derivada de IGR-RT 2026 (CC BY 4.0 scne.es)",
      homepage: "https://analisi.transparenciacatalunya.cat/d/uyam-bs37",
      provides: ["events", "closures"],
      // "Contínua"; 120 KB
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      routes ??= readRoutes(
        readFileSync(new globalThis.URL("catalonia-posts.txt", import.meta.url), "utf8"),
      );
      const items: StretchItem[] = [];
      const known = routes;
      const stream = await fetchStream(URL, { userAgent: ctx.userAgent });
      const count = await streamRecords(stream, "mct2_v_afectacions_data", (record) => {
        const item = parseSct(record, known, now);
        if (item) items.push(item);
      });
      // (there are always works somewhere)
      if (!count) throw new Error("sct: no reports in the file");
      return applyStretches(items, ctx, "sct");
    },
  };
}

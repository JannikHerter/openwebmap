import type { TrafficEvent } from "@openwebmap/shared";
import { type Datex3Record, parseDatex3Record } from "../datex3.ts";
import { roadKey } from "../stretch.ts";
import { childrenNamed, fetchStream, streamRecords, type XmlNode } from "../xml.ts";
import { BLOCKING_TYPES } from "./ndw-closures.ts";
import { days, durationMs, jamSpeedKph, kindOf, rampOnly } from "./situations.ts";
import {
  applyStretches,
  FrozenCheck,
  forEveryone,
  freshJam,
  maybeForgotten,
  type StretchItem,
} from "./stretches.ts";
import { reportTime, type SourceSnapshot, type TrafficSource } from "./types.ts";

/**
 * Traffic reports of Spain's Dirección General de Tráfico: closures, slow traffic, works,
 * accidents and stranded vehicles on the state, regional and provincial roads (Catalonia and
 * the Basque Country run their own services). DATEX II v3.7 SituationPublication.
 * https://nap.dgt.es/en/dataset/incidencias-dgt-datex2-v3-7
 *
 * Locations: a stretch by its two ends (`tpegLinearLocation`: coordinates, road number,
 * kilometre points, `tpegDirectionRoad` = the way the kilometres run), or one point. No text.
 *
 * Quirks:
 * - `to` comes before `from` in the XML; `from` → `to` is the driving direction.
 * - A closed carriageway doesn't mean that nobody gets through: the other records of the
 *   situation tell. Works on a dual carriageway close one side and lead its traffic over the
 *   other (`useOfSpecifiedLanesOrCarriagewaysAllowed`, or lanes closed there). A closed
 *   two-lane road comes as `roadClosed`, or as `carriagewayClosures` once per direction.
 * - Records without an end can be years old.
 */

const URL = "https://nap.dgt.es/datex2/v3/dgt/SituationPublication/datex2_v37.xml";

/** A closure of one direction only that lasts longer is a works layout, not a closed road. */
const ONE_WAY_MAX_MS = days(30);
/** Closures that last longer than this get a penalty instead (records nobody ended). */
const HARD_MAX_MS = days(365);
/** Queues are never updated, so this counts from the first report. */
const JAM_MAX_MS = 4 * 3600_000;

/** Fallback titles; the app shows the translated `measure` where there is one. */
const TITLES: Record<string, string> = {
  roadClosed: "Carretera cortada",
  carriagewayClosures: "Calzada cortada",
  laneClosures: "Carril cortado",
  narrowLanes: "Carriles estrechos",
  singleAlternateLineTraffic: "Paso alternativo",
  newRoadworksLayout: "Obras: nuevo trazado",
  lanesDeviated: "Carriles desviados",
  intermittentShortTermClosures: "Cortes intermitentes",
  weightRestrictionInOperation: "Restricción de peso",
  slowTraffic: "Circulación lenta",
  heavyTraffic: "Tráfico denso",
  SpeedManagement: "Límite de velocidad temporal",
  WinterDrivingManagement: "Cadenas o neumáticos de invierno obligatorios",
  VehicleObstruction: "Vehículo detenido",
  GeneralObstruction: "Obstáculo en la calzada",
  Accident: "Accidente",
  AbnormalTraffic: "Retención",
  MaintenanceWorks: "Obras",
  RoadOrCarriagewayOrLaneManagement: "Restricción de circulación",
};

/** What a `GenericSituationRecord` ("incident") is about, from its cause. */
const INCIDENTS: Record<string, string> = {
  vehicleObstruction: "VehicleObstruction",
  accident: "Accident",
  obstruction: "GeneralObstruction",
};

/** Codes the apps have words for (`apps/web/src/traffic/labels.ts`). */
const MEASURES = new Set([
  "roadClosed",
  "carriagewayClosures",
  "laneClosures",
  "MaintenanceWorks",
  "GeneralObstruction",
  "VehicleObstruction",
  "Accident",
  "AbnormalTraffic",
]);

const isClosure = (r: Datex3Record) =>
  r.type === "RoadOrCarriagewayOrLaneManagement" && BLOCKING_TYPES.has(r.subtype ?? "");

/** On the same road, at kilometres that overlap. */
function sameRoad(a: Datex3Record, b: Datex3Record): boolean {
  if (!a.roadName || !b.roadName || roadKey(a.roadName) !== roadKey(b.roadName)) return false;
  const [p, q] = [a.stretch?.km, b.stretch?.km];
  return !p || !q || (Math.min(...p) < Math.max(...q) && Math.min(...q) < Math.max(...p));
}

/**
 * Whether the records of a situation say that nobody gets through on this closure's stretch:
 * the whole road is closed, or each direction in a record of its own; a single direction only
 * when nothing else is arranged for its traffic and it doesn't last.
 */
function closesRoad(r: Datex3Record, situation: readonly Datex3Record[], now: number): boolean {
  if (!isClosure(r) || !forEveryone(r) || rampOnly(r) || r.compliance === "advisory") return false;
  if (r.subtype === "roadClosed" || r.stretch?.both) return true;
  const opposite = situation.some(
    (o) =>
      o !== r &&
      o.active &&
      isClosure(o) &&
      forEveryone(o) &&
      sameRoad(o, r) &&
      (o.stretch?.both || (!!o.stretch?.side && o.stretch.side !== r.stretch?.side)),
  );
  if (opposite) return true;
  const arranged = situation.some(
    (o) => o.type === "RoadOrCarriagewayOrLaneManagement" && !isClosure(o),
  );
  return !arranged && durationMs(r, now) <= ONE_WAY_MAX_MS;
}

const km = (n: number) => n.toLocaleString("es-ES", { maximumFractionDigits: 1 });

/** The records of one `situation` → reports. Pure, unit-tested. */
export function classifyDgt(situation: readonly Datex3Record[], now: number): StretchItem[] {
  const records = situation.filter((r) => !r.ended);
  const out: StretchItem[] = [];
  for (const r of records) {
    const at = r.stretch?.from ?? r.point;
    if (!at) continue;
    const type = r.type === "GenericSituationRecord" ? (INCIDENTS[r.cause ?? ""] ?? "") : r.type;
    const label = TITLES[r.subtype ?? ""] ?? TITLES[type] ?? "Incidencia";
    const measure = [r.subtype, type].find((m) => m && MEASURES.has(m));
    const event: TrafficEvent = {
      id: `dgt:${r.id}`,
      source: "dgt",
      kind: kindOf({ type, ...(r.subtype ? { subtype: r.subtype } : {}) }),
      title: r.roadName ? `${r.roadName} – ${label}` : label,
      description: r.stretch?.km ? [`km ${km(r.stretch.km[0])} – ${km(r.stretch.km[1])}`] : [],
      active: r.active,
      blocking: false,
      geometry: { type: "Point", coordinates: at },
      updatedAt: reportTime(r.versionAt, now),
    };
    if (measure) event.measure = measure;
    if (r.cause) event.cause = r.cause;
    if (r.roadName) event.road = r.roadName;
    if (r.destination) event.direction = r.destination;
    if (r.startsAt) event.startsAt = r.startsAt;
    if (r.endsAt) event.endsAt = r.endsAt;
    const ramp = rampOnly(r);
    if (ramp) event.rampOnly = true;

    const item: StretchItem = { event };
    if (r.stretch && !ramp) item.stretch = r.stretch;
    const lastsMs = durationMs(r, now);
    if (item.stretch && closesRoad(r, records, now)) {
      const closure = lastsMs > HARD_MAX_MS || maybeForgotten(r, now) ? "soft" : "hard";
      if (r.active) item.closure = closure;
      else if (closure === "hard") item.closesLater = true;
      if (lastsMs > ONE_WAY_MAX_MS) item.sparesMotorways = true;
    }
    const jamKph = r.active && freshJam(r.versionAt, now, JAM_MAX_MS) ? jamSpeedKph(r) : undefined;
    if (item.stretch && jamKph !== undefined) item.jamKph = jamKph;
    out.push(item);
  }
  return out;
}

export function parseSituation(situation: XmlNode, now: number): Datex3Record[] {
  return childrenNamed(situation, "situationRecord")
    .map((r) => parseDatex3Record(r, { now }))
    .filter((r): r is Datex3Record => !!r);
}

export function createDgtSource(): TrafficSource {
  return {
    // its licence isn't confirmed: the portal was down (docs/data-sources/traffic.md)
    optIn: true,
    info: {
      id: "dgt",
      name: "DGT – incidencias de tráfico (España)",
      country: "ES",
      publisher: "Dirección General de Tráfico (DGT)",
      license: "Not confirmed",
      attribution: "Origen de los datos: Dirección General de Tráfico",
      homepage: "https://nap.dgt.es/en/dataset/incidencias-dgt-datex2-v3-7",
      provides: ["events", "closures"],
      // written every minute; 5 MB of XML, 180 KB gzipped
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const items: StretchItem[] = [];
      const frozen = new FrozenCheck();
      const stream = await fetchStream(URL, { userAgent: ctx.userAgent });
      await streamRecords(stream, "situation", (situation) => {
        const records = parseSituation(situation, now);
        frozen.see(records);
        items.push(...classifyDgt(records, now));
      });
      frozen.verify(now);
      return applyStretches(items, ctx, "dgt");
    },
  };
}

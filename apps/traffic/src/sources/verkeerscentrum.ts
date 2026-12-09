import type { TrafficEvent } from "@openwebmap/shared";
import type { Datex3Record } from "../datex3.ts";
import {
  type Classified,
  createSituationSource,
  days,
  durationMs,
  geometryOf,
  jamSpeedKph,
  kindOf,
  rampOnly,
} from "./situations.ts";
import { reportTime, type TrafficSource } from "./types.ts";

/**
 * Verkeerscentrum Vlaanderen (Flemish traffic centre, AWV) — incidents, queues, roadworks
 * on the Flemish motorways and AWV's regional roads, DATEX II v3 SituationPublication.
 * https://www.verkeerscentrum.be/uitwisseling/datex2v3full (`datex2v3` has the motorways only)
 *
 * Modellicentie Gratis Hergebruik v1.0 (free reuse with attribution, AWV 2026-12-09).
 *
 * Quirks:
 * - All geometry is Belgian Lambert 72 (EPSG:31370), also inside <latitude>/<longitude>.
 * - No road names, no comments; locations are directional (ALERT-C codes + LineString),
 *   the lines drawn against the direction of traffic.
 * - Every record is "advisory", even roadClosed, so closures are only penalised, never
 *   hard-blocked, and only when short-lived (long ones are lane layouts of big works).
 */

const URL = "https://www.verkeerscentrum.be/uitwisseling/datex2v3full";

const TITLES: Record<string, string> = {
  roadClosed: "Wegafsluiting",
  carriagewayClosures: "Rijbaanafsluiting",
  laneClosures: "Rijstrookafsluiting",
  narrowLanes: "Versmalde rijstroken",
  newRoadworksLayout: "Gewijzigde rijstrookindeling",
  queuingTraffic: "File",
  stationaryTraffic: "Stilstaand verkeer",
  slowTraffic: "Traag verkeer",
  brokenDownVehicle: "Pechverhelping",
  temporaryTrafficLights: "Tijdelijke verkeerslichten",
};

const TYPE_TITLES: Record<string, string> = {
  MaintenanceWorks: "Wegenwerken",
  ConstructionWorks: "Wegenwerken",
  Accident: "Ongeval",
  VehicleObstruction: "Voertuig op de weg",
  GeneralObstruction: "Hindernis op de weg",
  NonWeatherRelatedRoadConditions: "Gevaarlijk wegdek",
  AbnormalTraffic: "File",
  RoadOrCarriagewayOrLaneManagement: "Verkeersmaatregel",
};

const SOFT_MAX_MS = days(60);

export function classifyVerkeerscentrum(record: Datex3Record, now: number): Classified | undefined {
  // The feed draws each line from the head of the event back upstream: reversed, it runs in
  // driving direction, as the matcher and the clients' on-route check expect (as given, it
  // matches the opposite carriageway or fails). Both closed directions come as two records.
  const lines = record.lines.map((line) => [...line].reverse());
  const geometry = geometryOf({ ...record, lines });
  if (!geometry) return undefined; // e.g. empty ReroutingManagement stubs
  const kind = kindOf(record);
  const closes = record.active && kind === "closure" && durationMs(record, now) <= SOFT_MAX_MS;
  const title =
    (record.subtype && TITLES[record.subtype]) ?? TYPE_TITLES[record.type] ?? "Verkeersinfo";

  const description = [...record.comments];
  if (record.queueLengthM)
    description.push(`Lengte: ${(record.queueLengthM / 1000).toFixed(1)} km`);

  const event: TrafficEvent = {
    id: `verkeerscentrum:${record.id}`,
    source: "verkeerscentrum",
    kind,
    title,
    description,
    active: record.active,
    blocking: false,
    geometry,
    updatedAt: reportTime(record.versionAt, now),
  };
  if (closes) event.penalized = true;
  if (record.startsAt) event.startsAt = record.startsAt;
  if (record.endsAt) event.endsAt = record.endsAt;

  const jamKph = record.active ? jamSpeedKph(record) : undefined;
  return {
    event,
    lines,
    rampOnly: rampOnly(record),
    oneWay: true,
    ...(closes ? { closure: "soft" as const } : {}),
    ...(jamKph !== undefined ? { jamKph } : {}),
  };
}

export function createVerkeerscentrumSource(): TrafficSource {
  return createSituationSource({
    url: URL,
    classify: classifyVerkeerscentrum,
    defaultCrs: "EPSG:31370",
    info: {
      id: "verkeerscentrum",
      name: "Verkeerscentrum Vlaanderen (Flanders)",
      country: "BE",
      publisher: "Agentschap Wegen en Verkeer – Vlaams Verkeerscentrum",
      license: "Modellicentie Gratis Hergebruik v1.0",
      attribution: "© Vlaams Verkeerscentrum",
      homepage:
        "https://www.vlaanderen.be/datavindplaats/catalogus/datex2-feed-verkeerscentrum-vlaanderen",
      provides: ["events", "closures"],
      pollIntervalS: 120,
    },
  });
}

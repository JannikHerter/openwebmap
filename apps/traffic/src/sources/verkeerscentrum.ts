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
 * on the Flemish motorway network, DATEX II v3 SituationPublication.
 * https://www.verkeerscentrum.be/uitwisseling/datex2v3
 *
 * OPT-IN: the catalogue lists the feed as public, but there is no explicit licence yet.
 * Enable it with TRAFFIC_SOURCES=all,verkeerscentrum once AWV has confirmed the terms
 * (docs/data-sources/traffic.md).
 *
 * Quirks:
 * - All geometry is Belgian Lambert 72 (EPSG:31370), also inside <latitude>/<longitude>.
 * - No road names, no comments; locations are directional (ALERT-C codes + LineString).
 * - Every record is "advisory", even roadClosed, so closures are only penalised, never
 *   hard-blocked, and only when short-lived (long ones are lane layouts of big works).
 */

const URL = "https://www.verkeerscentrum.be/uitwisseling/datex2v3";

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
  const geometry = geometryOf(record);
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
    lines: record.lines,
    rampOnly: rampOnly(record),
    ...(closes ? { closure: "soft" as const } : {}),
    ...(jamKph !== undefined ? { jamKph } : {}),
  };
}

export function createVerkeerscentrumSource(): TrafficSource {
  return createSituationSource({
    url: URL,
    classify: classifyVerkeerscentrum,
    defaultCrs: "EPSG:31370",
    optIn: true,
    info: {
      id: "verkeerscentrum",
      name: "Verkeerscentrum Vlaanderen (Flanders)",
      country: "BE",
      publisher: "Agentschap Wegen en Verkeer – Vlaams Verkeerscentrum",
      license: "Public feed, licence not yet confirmed (opt-in)",
      attribution: "© Vlaams Verkeerscentrum",
      homepage:
        "https://www.vlaanderen.be/datavindplaats/catalogus/datex2-feed-verkeerscentrum-vlaanderen",
      provides: ["events", "closures"],
      pollIntervalS: 120,
    },
  });
}

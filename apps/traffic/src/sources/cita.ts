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
 * CITA (Luxembourg motorway traffic centre) — active and planned events on Luxembourg
 * motorways, DATEX II v3.6 SituationPublication, CC0.
 * https://data.public.lu/en/datasets/cita-evenements-trafic-en-datex-ii-v3-6/
 *
 * Locations: LinearLocation with a GML LineString (EPSG:4326, "lat lon") in driving
 * direction, plus road name (A13) and destination text. Impact is given as lane counts.
 */

const URL = "https://cita.lu/info_trafic/datex/situationrecord36";

const TITLES: Record<string, string> = {
  MaintenanceWorks: "Travaux d'entretien",
  ConstructionWorks: "Chantier",
  GeneralObstruction: "Obstacle",
  VehicleObstruction: "Véhicule sur la chaussée",
  EquipmentOrSystemFault: "Panne d'équipement",
  Accident: "Accident",
  AbnormalTraffic: "Bouchon",
  RoadOrCarriagewayOrLaneManagement: "Restriction de circulation",
};

/**
 * Closes the road in routing only when the carriageway is fully blocked (no operational
 * lane, or a carriageway/road-blocked constriction) and the record is recent. Long-running
 * records are display-only: the feed contains e.g. a "0 operational lanes" A3 works record
 * running since 2023 — a temporary lane layout (traffic moved to a crossover), not a
 * multi-year motorway closure. Real long-term closures are mapped in OSM anyway.
 */
const HARD_MAX_MS = days(30);

export function classifyCita(record: Datex3Record, now: number): Classified | undefined {
  const geometry = geometryOf(record);
  if (!geometry) return undefined;
  const fullyBlocked =
    record.operationalLanes === 0 ||
    record.constriction === "carriagewayBlocked" ||
    record.constriction === "roadBlocked";
  const routable = fullyBlocked && durationMs(record, now) <= HARD_MAX_MS;
  const closes = record.active && routable;
  const kind = fullyBlocked ? "closure" : kindOf(record);
  const label = fullyBlocked ? "Chaussée fermée" : (TITLES[record.type] ?? "Info trafic");
  // the app shows this code in the user's language; the French title is the fallback
  const measure = fullyBlocked
    ? "carriagewayClosures"
    : TITLES[record.type]
      ? record.type
      : undefined;

  const description = [...record.comments];
  if (record.operationalLanes !== undefined && record.lanesRestricted)
    description.push(
      `Voies fermées : ${record.lanesRestricted}, ouvertes : ${record.operationalLanes}`,
    );

  const event: TrafficEvent = {
    id: `cita:${record.id}`,
    source: "cita",
    kind,
    title: record.roadName ? `${record.roadName} – ${label}` : label,
    description,
    active: record.active,
    blocking: closes,
    geometry,
    updatedAt: reportTime(record.versionAt, now),
  };
  if (measure) event.measure = measure;
  if (routable) event.routable = true;
  if (rampOnly(record)) event.rampOnly = true;
  if (record.roadName) event.road = record.roadName;
  if (record.destination) event.direction = record.destination;
  if (record.startsAt) event.startsAt = record.startsAt;
  if (record.endsAt) event.endsAt = record.endsAt;

  const jamKph = record.active ? jamSpeedKph(record) : undefined;
  return {
    event,
    lines: record.lines,
    rampOnly: rampOnly(record),
    ...(closes ? { closure: "hard" as const } : {}),
    ...(jamKph !== undefined ? { jamKph } : {}),
  };
}

export function createCitaSource(): TrafficSource {
  return createSituationSource({
    url: URL,
    classify: classifyCita,
    info: {
      id: "cita",
      name: "CITA – événements trafic (Luxembourg)",
      country: "LU",
      publisher: "CITA, Administration des ponts et chaussées",
      license: "CC0 1.0",
      attribution: "© CITA / data.public.lu",
      homepage: "https://data.public.lu/en/datasets/cita-evenements-trafic-en-datex-ii-v3-6/",
      provides: ["events", "closures"],
      // the feed updates every minute; the file is small (~80 KB)
      pollIntervalS: 120,
    },
  });
}

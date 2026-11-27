import type { Position } from "@openwebmap/shared";
import { lambert72ToWgs84 } from "./lambert72.ts";
import {
  child,
  childrenNamed,
  copyString,
  descendants,
  numberOf,
  path,
  textOf,
  type XmlNode,
} from "./xml.ts";

/**
 * Generic reader for DATEX II v3 `SituationPublication` records with coordinate geometry
 * (GML LineStrings and/or point coordinates). Used by the Luxembourg (CITA) and Flanders
 * (Verkeerscentrum) sources; NDW closures has its own, older parser.
 *
 * It only extracts fields — deciding what closes a road is up to each source, because
 * publishers fill the same fields with very different meanings (see the sources).
 */

export type Crs = "EPSG:4326" | "EPSG:31370";

export interface Datex3Record {
  id: string;
  /** xsi:type without prefix, e.g. "MaintenanceWorks". */
  type: string;
  /** Type-specific detail, e.g. roadMaintenanceType or abnormalTrafficType. */
  subtype?: string;
  validityStatus?: string;
  startsAt?: string;
  endsAt?: string;
  /** In force at `now` (validity status + overall period + valid periods). */
  active: boolean;
  /** When the publisher last changed the record (situationRecordVersionTime). */
  versionAt?: string;
  compliance?: string;
  operationalLanes?: number;
  lanesRestricted?: number;
  constriction?: string;
  roadName?: string;
  destination?: string;
  carriageways: string[];
  comments: string[];
  queueLengthM?: number;
  /** Linear locations in WGS84 [lon, lat], each at least two points. */
  lines: Position[][];
  /** First point location, if any (WGS84). */
  point?: Position;
  /** probabilityOfOccurrence, e.g. "certain" or "riskOf". */
  probability?: string;
  /** operatorActionStatus of network management records, e.g. "implemented". */
  actionStatus?: string;
  /** First externalLocationCode of the location (e.g. a RIS-index bridge code). */
  locationCode?: string;
}

const SUBTYPE_FIELDS = [
  "roadOrCarriagewayOrLaneManagementType",
  "roadMaintenanceType",
  "constructionWorkType",
  "abnormalTrafficType",
  "accidentType",
  "vehicleObstructionType",
  "obstructionType",
  "equipmentOrSystemFaultType",
  "nonWeatherRelatedRoadConditionType",
  "poorEnvironmentType",
  "generalNetworkManagementType",
];

function crsOf(srsName: string | undefined, fallback: Crs): Crs {
  if (!srsName) return fallback;
  if (srsName.includes("31370")) return "EPSG:31370";
  if (srsName.includes("4326")) return "EPSG:4326";
  return fallback;
}

/** GML posList → [lon, lat]. EPSG:4326 lists are "lat lon", EPSG:31370 lists are "x y". */
export function parsePosList(text: string | undefined, crs: Crs): Position[] {
  if (!text) return [];
  const n = text.trim().split(/\s+/).map(Number);
  const out: Position[] = [];
  for (let i = 0; i + 1 < n.length; i += 2) {
    const a = n[i] as number;
    const b = n[i + 1] as number;
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    out.push(crs === "EPSG:31370" ? lambert72ToWgs84(a, b) : [b, a]);
  }
  return out;
}

function inPeriods(spec: XmlNode | undefined, now: number): boolean {
  const start = Date.parse(textOf(child(spec, "overallStartTime")) ?? "");
  const end = Date.parse(textOf(child(spec, "overallEndTime")) ?? "");
  if (Number.isFinite(start) && now < start) return false;
  if (Number.isFinite(end) && now >= end) return false;
  const periods = childrenNamed(spec, "validPeriod");
  if (!periods.length) return true;
  return periods.some((p) => {
    const a = Date.parse(textOf(child(p, "startOfPeriod")) ?? "");
    const b = Date.parse(textOf(child(p, "endOfPeriod")) ?? "");
    return (!Number.isFinite(a) || a <= now) && (!Number.isFinite(b) || now < b);
  });
}

// Contact details of road crews sometimes end up in public comments ("GSM:621…").
const PHONE = /\b(GSM|Tel|Tél|Tél\.|Phone)\s*[:.]?\s*\+?\d[\d\s/.-]{5,}\d/gi;

function cleanComment(text: string): string {
  // replace() returns its input when nothing matched: copy, it outlives the record
  return copyString(text.replace(PHONE, "").replace(/\s+/g, " ").trim());
}

export interface ParseOptions {
  now: number;
  /** CRS for geometry without srsName (point coordinates). */
  defaultCrs?: Crs;
}

/** Parses one `situationRecord` node. Pure. */
export function parseDatex3Record(
  record: XmlNode,
  { now, defaultCrs = "EPSG:4326" }: ParseOptions,
): Datex3Record | undefined {
  const id = record.attrs.id;
  const rawType = record.attrs.type;
  if (!id || !rawType) return undefined;
  const type = rawType.slice(rawType.indexOf(":") + 1);

  let subtype: string | undefined;
  for (const field of SUBTYPE_FIELDS) {
    subtype = textOf(child(record, field));
    if (subtype) break;
  }

  const validity = child(record, "validity");
  const spec = child(validity, "validityTimeSpecification");
  const validityStatus = textOf(child(validity, "validityStatus"));
  // "active" / "definedByValidityTimeSpec": the time spec decides (an "active" record whose
  // end time has passed is a leftover); "suspended" / "planned": not in force
  const active =
    validityStatus !== "suspended" && validityStatus !== "planned" && inPeriods(spec, now);

  const location = child(record, "locationReference");
  const lines = descendants(location, "gmlLineString")
    .map((gml) => parsePosList(textOf(child(gml, "posList")), crsOf(gml.attrs.srsName, defaultCrs)))
    .filter((l) => l.length >= 2);

  let point: Position | undefined;
  const coords = descendants(location, "pointCoordinates")[0];
  const lat = numberOf(child(coords, "latitude"));
  const lon = numberOf(child(coords, "longitude"));
  if (lat !== undefined && lon !== undefined) {
    // Flanders puts Lambert 72 y/x into <latitude>/<longitude>
    const lambert = defaultCrs === "EPSG:31370" || Math.abs(lat) > 90 || Math.abs(lon) > 180;
    point = lambert ? lambert72ToWgs84(lon, lat) : [lon, lat];
  }

  const roadInfo = descendants(location, "roadInformation")[0];
  const carriageways = descendants(location, "carriageway")
    .map((n) => (n.children.length ? undefined : textOf(n)))
    .filter((v): v is string => !!v);
  const comments = descendants(child(record, "generalPublicComment"), "value")
    .map((n) => cleanComment(n.text))
    .filter(Boolean);

  const out: Datex3Record = {
    id,
    type,
    active,
    carriageways: [...new Set(carriageways)],
    comments,
    lines,
  };
  if (subtype) out.subtype = subtype;
  if (validityStatus) out.validityStatus = validityStatus;
  const versionAt = textOf(child(record, "situationRecordVersionTime"));
  if (versionAt) out.versionAt = versionAt;
  const startsAt = textOf(child(spec, "overallStartTime"));
  const endsAt = textOf(child(spec, "overallEndTime"));
  if (startsAt) out.startsAt = startsAt;
  if (endsAt) out.endsAt = endsAt;
  const compliance = textOf(child(record, "complianceOption"));
  if (compliance) out.compliance = compliance;
  const operational = numberOf(path(record, "impact", "numberOfOperationalLanes"));
  const restricted = numberOf(path(record, "impact", "numberOfLanesRestricted"));
  if (operational !== undefined) out.operationalLanes = operational;
  if (restricted !== undefined) out.lanesRestricted = restricted;
  const constriction = textOf(child(record, "trafficConstrictionType"));
  if (constriction) out.constriction = constriction;
  const roadName = textOf(child(roadInfo, "roadName"));
  const destination = textOf(child(roadInfo, "roadDestination"));
  if (roadName) out.roadName = roadName;
  if (destination) out.destination = destination;
  const queue = numberOf(child(record, "queueLength"));
  if (queue !== undefined) out.queueLengthM = queue;
  if (point) out.point = point;
  const probability = textOf(child(record, "probabilityOfOccurrence"));
  if (probability) out.probability = probability;
  const actionStatus = textOf(child(record, "operatorActionStatus"));
  if (actionStatus) out.actionStatus = actionStatus;
  const locationCode = textOf(descendants(location, "externalLocationCode")[0]);
  if (locationCode) out.locationCode = locationCode;
  return out;
}

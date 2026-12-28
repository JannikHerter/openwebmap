import type { BBox } from "@openwebmap/shared";
import {
  type Bulletin,
  features,
  inside,
  instant,
  json,
  type Notice,
  noticeSource,
  string,
} from "./notices.ts";

// The publisher's flattened view has one feature per measure. Only the main record
// and an explicit closure can add information we display. Never use projected GML here.
const URL =
  "https://ogckart-sn1.atlas.vegvesen.no/datex_3_1/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=datex_3_1%3ASituationSimple_v2&maxFeatures=4000&outputFormat=application%2Fjson&CQL_FILTER=%28IS_MAIN_RECORD%3D1%20OR%20ROAD_OR_CARRIAGEWAY_OR_LANE_MANAGEMENT_TYPE%3D%27roadClosed%27%29";
const NORWAY: BBox = [4, 57.8, 31.4, 71.3];
const HAZARDS = new Set([
  "InfrastructureDamageObstruction",
  "EnvironmentalObstruction",
  "GeneralObstruction",
  "VehicleObstruction",
  "AnimalPresenceObstruction",
]);

export function parseVegvesen(value: unknown): Bulletin {
  const reports = new Map<string, Notice>();
  let dataAt: number | undefined;
  for (const { p, geometry } of features(value)) {
    if (typeof p.PUB_ID !== "number" || (dataAt !== undefined && dataAt !== p.PUB_ID * 1000))
      throw new Error("missing or inconsistent WFS publication time");
    dataAt = p.PUB_ID * 1000;
    // ACTIVE answers whether a subperiod is in force. It is also zero for continuous
    // reports. The daily windows and exceptions aren't in this view.
    if (
      p.NUM_PERIODS !== 0 ||
      p.CONFIDENTIALITY !== "noRestriction" ||
      p.PROBABILITY !== "certain" ||
      p.VEHICLE_USAGE !== null
    )
      continue;
    const id = string(p.SITUATION_ID);
    const start = instant(p.START_TIME);
    const end = instant(p.END_TIME);
    const changed = instant(p.LAST_UPDATE_TIME);
    const description = string(p.DESCRIPTION);
    if (!/^[\w.-]{1,120}$/.test(id) || !(start < end && changed <= dataAt + 60000) || !description)
      continue;
    const coords = geometry.coordinates;
    // Don't draw a straight connection between unrelated pieces of a MultiLineString.
    const line =
      geometry.type === "LineString" && Array.isArray(coords) && coords.length >= 2
        ? coords
        : geometry.type === "Point"
          ? [coords]
          : geometry.type === "MultiLineString"
            ? [[p.COORDINATES_FOR_DISPLAY_LONGITUDE, p.COORDINATES_FOR_DISPLAY_LATITUDE]]
            : [];
    if (!line.length || !line.every((pt) => inside(pt, NORWAY))) continue;
    const type = string(p.SITUATION_TYPE);
    const code = p.ROAD_OR_CARRIAGEWAY_OR_LANE_MANAGEMENT_TYPE;
    // This view drops vehicle dimensions. Even roadClosed can be just for lorries.
    // Keep the original Norwegian message, including any exceptions, untranslated.
    const closed =
      type === "RoadOrCarriagewayOrLaneManagement" &&
      ((code === "roadClosed" &&
        /^(?:Vegarbeid|Skade på vegnett|Uvær), vegen er stengt\.(?:\|Omkjøring er skiltet\.)?$/.test(
          description,
        )) ||
        (code === "closedPermanentlyForTheWinter" && description.startsWith("Vinterstengt.")));
    if (!closed && (p.IS_MAIN_RECORD !== 1 || reports.has(id))) continue;
    const notice: Notice = {
      id,
      start,
      end,
      changed,
      line,
      road: string(p.ROAD_NUMBER) || undefined,
      description: [string(p.LOCATION_DESCRIPTION), ...description.split("|")].filter(Boolean),
    };
    if (closed) notice.kind = "closure";
    else if (type === "Accident")
      Object.assign(notice, { kind: "accident", title: "Accident", measure: "Accident" });
    else if (type === "WeatherRelatedRoadConditions" || type === "PoorEnvironmentConditions") {
      notice.kind = "hazard";
      notice.title = description.split("|")[0] || description;
    } else if (HAZARDS.has(type))
      Object.assign(notice, {
        kind: "hazard",
        title: "Obstruction",
        measure: "GeneralObstruction",
      });
    else if (type !== "MaintenanceWorks" && type !== "ConstructionWorks") continue;
    reports.set(id, notice);
  }
  if (!dataAt) throw new Error("empty Norway publication");
  return { notices: [...reports.values()], dataAt };
}

export const createVegvesenSource = () =>
  noticeSource(
    {
      id: "vegvesen",
      name: "Statens vegvesen – trafikkmeldinger",
      country: "NO",
      publisher: "Statens vegvesen",
      license: "NLOD 2.0 · bearbeidet av OpenWebMap",
      homepage:
        "https://www.vegvesen.no/fag/teknologi/apne-data/et-utvalg-apne-data/datex/hva-er-datex/",
      pollIntervalS: 300,
      maxDataAgeS: 1200,
    },
    async (ctx) => parseVegvesen(await json(URL, ctx)),
  );

import { type MessageKey, t } from "../lib/i18n.ts";

/** Measure codes of code-only feeds (NDW, CITA's record types) → words in the UI language. */
const MEASURES: Record<string, MessageKey> = {
  carriagewayClosures: "measureCarriageway",
  roadClosed: "measureRoad",
  laneClosures: "measureLanes",
  MaintenanceWorks: "measureMaintenance",
  ConstructionWorks: "measureConstruction",
  GeneralObstruction: "measureObstruction",
  VehicleObstruction: "measureVehicle",
  EquipmentOrSystemFault: "measureFault",
  Accident: "measureAccident",
  AbnormalTraffic: "measureJam",
  RoadOrCarriagewayOrLaneManagement: "measureRestriction",
  bridgeOpen: "measureBridgeOpen",
};

const CAUSES: Record<string, MessageKey> = {
  roadMaintenance: "causeMaintenance",
  constructionWork: "causeConstruction",
  roadworks: "causeConstruction",
  accident: "causeAccident",
  publicEvent: "causeEvent",
  infrastructureDamageObstruction: "causeDamage",
  vehicleObstruction: "causeObstruction",
  obstruction: "causeObstruction",
  poorEnvironmentConditions: "causeWeather",
};

/** A DATEX II code we have no words for: "roadSurfaceDamage" → "Road surface damage". */
function humanize(code: string): string {
  const words = code.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function causeLabel(code: string): string {
  const key = CAUSES[code];
  return key ? t(key) : humanize(code);
}

/**
 * The feed's title, or for code-only feeds the measure in the user's language: "A13 – Road
 * works" (with the road), "Road closed – Gemeente Utrecht" (NDW: with the road authority).
 */
export function eventTitle(
  p: {
    title: string;
    source?: string;
    road?: string;
    measure?: string;
    rampOnly?: boolean;
    /** The feed's lines; a JSON string in map feature properties. */
    description: string | string[];
  },
  /** `tSpeech` for what the voice says (English in an Arabic UI). */
  tr: (key: MessageKey) => string = t,
): string {
  const key = p.measure ? MEASURES[p.measure] : undefined;
  if (!key) return p.title;
  let lines: string[] = [];
  try {
    lines =
      typeof p.description === "string" ? (JSON.parse(p.description) as string[]) : p.description;
  } catch {
    // no lines
  }
  // NDW's and GIPOD's first line is the road authority that set the measure
  const authority = p.source === "ndw-closures" || p.source === "gipod" ? lines[0] : undefined;
  const label = `${tr(key)}${p.rampOnly ? ` (${tr("measureRamp")})` : ""}`;
  return `${p.road ? `${p.road} – ` : ""}${label}${authority ? ` – ${authority}` : ""}`;
}

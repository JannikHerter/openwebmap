import type { TrafficEvent } from "@openwebmap/shared";
import { type ClosureTrust, trustOf } from "./ndw-closures.ts";
import { jamSpeedKph, kindOf } from "./situations.ts";

/**
 * Traffic reports of the German police traffic reporting offices (Landesmeldestellen, "LMS"):
 * the messages radio stations read out. Baden-Württemberg's (`bw-incidents`) and Hamburg's
 * (`hamburg`) feeds come from the same system and carry the same text in three lines:
 *
 *   Stuttgart, Ulmer Straße, Richtung Talstraße/Gaisburger Brücke     where (road, direction)
 *   zwischen Neckarwiesenstraße und Köslerstraße                      the stretch
 *   gesperrt, Baustelle, eine Umleitung ist eingerichtet, bis …       what, until when
 *
 * The record types are DATEX II's (`RoadOrCarriagewayOrLaneManagement` + `roadClosed`, …).
 */

export interface LmsText {
  /** The first line: road, place and direction. */
  title: string;
  description: string[];
  /** "B10", "L1100", "A7" at the start of the first line. */
  road?: string;
}

export function lmsText(text: string | undefined): LmsText {
  const lines = (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim().slice(0, 500))
    .filter(Boolean);
  const [title = "", ...description] = lines;
  const out: LmsText = { title, description };
  const road = /^([ABLK]) ?(\d{1,4}[a-z]?)\b/.exec(title);
  if (road) out.road = `${road[1]}${road[2]}`;
  return out;
}

/** Record types → the cause the app translates (`causeLabel`). */
export const LMS_CAUSES: Record<string, string> = {
  MaintenanceWorks: "roadMaintenance",
  ConstructionWorks: "constructionWork",
  PublicEvent: "publicEvent",
  InfrastructureDamageObstruction: "infrastructureDamageObstruction",
  Accident: "accident",
  VehicleObstruction: "vehicleObstruction",
  GeneralObstruction: "obstruction",
  PoorEnvironmentConditions: "poorEnvironmentConditions",
  WeatherRelatedRoadConditions: "poorEnvironmentConditions",
};

/**
 * The report's kind. `AbnormalTraffic` without a queue type is no jam here: "Abbiegen nach
 * links nicht möglich", the detour traffic next to a closure.
 */
export function lmsKind(type: string, subtype: string | undefined): TrafficEvent["kind"] {
  if (type === "AbnormalTraffic" && jamSpeedKph({ type, subtype }) === undefined) return "other";
  return kindOf({ type, subtype });
}

/** "in beiden Richtungen gesperrt": both directions, whichever way the line is drawn. */
export const bothDirections = (text: string) => /\bin beiden Richtungen\b/i.test(text);

/** The first line names one direction ("Richtung Bremen", "stadteinwärts"). */
export const oneDirection = (title: string) => /\bRichtung\b|\bstadt(ein|aus)wärts\b/i.test(title);

/**
 * Only the ramp is closed: "Ausfahrt Stuttgart-Stammheim" as the stretch, or "Einfahrt
 * gesperrt" as what happens. The line may run along the road the ramp leaves.
 */
export const rampText = (description: string[]) =>
  description.some((l) => /^(Aus|Ein|Auf|Ab)fahrt\b/.test(l));

/**
 * Times of day only in the text ("zwischen Fr 17:00 Uhr und Mo 09:00 Uhr", "nachts",
 * "jeweils von 9 bis 15 Uhr"): the feed's period runs through, the closure doesn't.
 */
const PART_TIME =
  /\b(jeweils|nachts|tagsüber|täglich|werktags|an Wochenenden|zwischen (Mo|Di|Mi|Do|Fr|Sa|So)\b|\d{1,2}(:\d{2})? Uhr und \d{1,2}(:\d{2})? Uhr|von \d{1,2}(:\d{2})? bis \d{1,2}(:\d{2})? Uhr)/i;

export const partTime = (text: string) => PART_TIME.test(text);

/**
 * One lane closed, traffic taking turns through the other ("halbseitig gesperrt,
 * Blockabfertigung", "… wechselseitig mit Ampel"): roadworks in the way, no closure.
 */
const ONE_LANE_ALTERNATING =
  /\bhalbseitig\b[^\n]*(gesperrt|Sperrung)|\b(Blockabfertigung|wechselseitig|einspurig\w* (befahrbar|Verkehrsführung))\b/i;

export const oneLaneAlternating = (text: string) =>
  ONE_LANE_ALTERNATING.test(text) && !bothDirections(text) && !/\bVollsperrung\b/i.test(text);

/**
 * How far a closure is trusted for routing: as the German road authorities' closures are
 * (docs/research/2026-12-long-closures.md), however long its planned period (an event of a
 * week or more only gets the penalty; a report without an end counts until now, and a year of
 * that only gets the penalty too), but only the penalty when the
 * text limits it to certain times, or leaves one direction open without saying up front which
 * one is closed.
 */
export function lmsTrust(
  id: string,
  cause: string | undefined,
  start: number,
  end: number,
  text: string,
  now: number,
): ClosureTrust {
  if (partTime(text)) return "soft";
  // "gesperrt … Einbahnstraßenregelung stadteinwärts" without the closed direction up front:
  // which way stays open can't be told from the line
  const [title = ""] = text.split(/\r?\n/);
  if (/Einbahnstraßenregelung/i.test(text) && !oneDirection(title)) return "soft";
  // open-ended reports (an accident, until the police clear it) count from their start: one
  // still open after a year was forgotten, while planned works of a year are real
  const planned = Number.isFinite(end);
  return trustOf(id, undefined, cause, start, planned ? end : now, planned);
}

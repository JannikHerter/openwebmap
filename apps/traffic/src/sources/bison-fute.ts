import type { TrafficEvent } from "@openwebmap/shared";
import { type Datex3Record, parseDatex3Record } from "../datex3.ts";
import {
  child,
  childrenNamed,
  copyString,
  fetchStream,
  path,
  streamRecords,
  textOf,
  type XmlNode,
} from "../xml.ts";
import { BLOCKING_TYPES } from "./ndw-closures.ts";
import { days, durationMs, jamSpeedKph, kindOf } from "./situations.ts";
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
 * Bison Futé (France): traffic reports of the national road directorates (DIR) on the national
 * roads and motorways without tolls: closures, queues, works, accidents, winter roads. DATEX II
 * v2 SituationPublication in a SOAP envelope, Licence Ouverte 2.0.
 * https://www.bison-fute.gouv.fr/donnees-sur-la-circulation-du.html
 *
 * Locations: a stretch by its two ends (`tpegLinearLocation`: coordinates, compass direction,
 * the road number as `linkName` of either end), or one point. Queues also give their length.
 * The records use the names of DATEX II v3, so `datex3.ts` reads them.
 *
 * Quirks:
 * - Ended records stay in the file for a while (`lifeCycleManagement/end`).
 * - Comments come by type: `internalNote` isn't for the public, `locationDescriptor` says in
 *   words what the location says ("De Brest vers Paris" is the direction), only `description`
 *   is about the event.
 * - `closedPermanentlyForTheWinter` (mountain passes) is a point: shown, not closed in routing.
 */

const URL =
  "https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/Evenementiel-DIR/grt/RRN/content.xml";

/** As for the DGT (`dgt.ts`): one direction closed for longer is a works layout … */
const ONE_WAY_MAX_MS = days(30);
/** … and a closure older than this gets a penalty only. */
const HARD_MAX_MS = days(365);
/**
 * Queues are updated while they last: in the file of 2026-12-23 the last word on each was at
 * most 93 min older than the file, which itself is up to an hour old.
 */
const JAM_MAX_MS = 2 * 3600_000;

/** Fallback titles; the app shows the translated `measure` where there is one. */
const TITLES: Record<string, string> = {
  roadClosed: "Route fermée",
  carriagewayClosures: "Chaussée fermée",
  closedPermanentlyForTheWinter: "Route fermée pour l'hiver",
  laneClosures: "Voie fermée",
  narrowLanes: "Voies rétrécies",
  contraflow: "Basculement de circulation",
  singleAlternateLineTraffic: "Circulation alternée",
  weightRestrictionInOperation: "Restriction de tonnage",
  MaintenanceWorks: "Travaux",
  ConstructionWorks: "Travaux",
  GeneralObstruction: "Obstacle",
  EnvironmentalObstruction: "Obstacle",
  InfrastructureDamageObstruction: "Chaussée endommagée",
  VehicleObstruction: "Véhicule sur la chaussée",
  AnimalPresenceObstruction: "Animaux sur la chaussée",
  Accident: "Accident",
  AbnormalTraffic: "Bouchon",
  WeatherRelatedRoadConditions: "Conditions hivernales",
  WinterDrivingManagement: "Équipements d'hiver obligatoires",
  SpeedManagement: "Limitation de vitesse",
  ReroutingManagement: "Déviation",
  RoadOrCarriagewayOrLaneManagement: "Restriction de circulation",
};

/** Codes the apps have words for (`apps/web/src/traffic/labels.ts`). */
const MEASURES = new Set([
  "roadClosed",
  "carriagewayClosures",
  "laneClosures",
  "MaintenanceWorks",
  "ConstructionWorks",
  "GeneralObstruction",
  "VehicleObstruction",
  "Accident",
  "AbnormalTraffic",
]);

export interface BisonFuteRecord extends Datex3Record {
  /** `description` comments, without the standard sentence. */
  texts: string[];
  /** "De Brest vers Paris" */
  towards?: string;
}

function commentsOf(record: XmlNode, type: string): string[] {
  return childrenNamed(record, "generalPublicComment")
    .filter((c) => textOf(child(c, "commentType")) === type)
    .flatMap((c) => textOf(path(c, "comment", "values", "value")) ?? [])
    .map((t) => copyString(t.replace(/\s+/g, " ").trim()));
}

export function parseBisonFute(situation: XmlNode, now: number): BisonFuteRecord[] {
  return childrenNamed(situation, "situationRecord").flatMap((node) => {
    const record = parseDatex3Record(node, { now });
    if (!record) return [];
    // the length of a queue is along the road, like kilometre points
    if (record.stretch && record.queueLengthM) record.stretch.lengthM = record.queueLengthM;
    const texts = commentsOf(node, "description")
      .map((t) => t.replace(/\s*La mesure est obligatoire\.?/g, "").trim())
      .filter(Boolean);
    const towards = commentsOf(node, "locationDescriptor").find((t) => /^De .+ vers /.test(t));
    return [{ ...record, texts, ...(towards ? { towards } : {}) }];
  });
}

const isClosure = (r: Datex3Record) =>
  r.type === "RoadOrCarriagewayOrLaneManagement" && BLOCKING_TYPES.has(r.subtype ?? "");
const onRamps = (r: Datex3Record) => r.carriageways.some((c) => /slip/i.test(c));

/** The records of one `situation` → reports. Pure, unit-tested. */
export function classifyBisonFute(
  situation: readonly BisonFuteRecord[],
  now: number,
): StretchItem[] {
  const records = situation.filter((r) => !r.ended);
  // the traffic of a closed carriageway runs on the other one
  const contraflow = records.some((r) => r.subtype === "contraflow");
  const out: StretchItem[] = [];
  for (const r of records) {
    const at = r.stretch?.from ?? r.point;
    if (!at) continue;
    const label = TITLES[r.subtype ?? ""] ?? TITLES[r.type] ?? "Info trafic";
    const measure = [r.subtype, r.type].find((m) => m && MEASURES.has(m));
    const winter = r.subtype === "closedPermanentlyForTheWinter";
    const event: TrafficEvent = {
      id: `bison-fute:${r.id}`,
      source: "bison-fute",
      kind: winter ? "closure" : kindOf(r),
      title: r.roadName ? `${r.roadName} – ${label}` : label,
      description: r.texts,
      active: r.active,
      blocking: false,
      geometry: { type: "Point", coordinates: at },
      updatedAt: reportTime(r.versionAt, now),
    };
    if (measure) event.measure = measure;
    if (r.roadName) event.road = r.roadName;
    if (r.towards) event.direction = r.towards;
    if (r.startsAt) event.startsAt = r.startsAt;
    if (r.endsAt) event.endsAt = r.endsAt;
    const ramps = onRamps(r);
    if (ramps) event.rampOnly = true;

    const item: StretchItem = { event };
    if (r.stretch && !ramps) item.stretch = r.stretch;
    const lastsMs = durationMs(r, now);
    if (
      item.stretch &&
      isClosure(r) &&
      forEveryone(r) &&
      // (records here are kept up to date, so one nobody touches has been forgotten)
      !maybeForgotten(r, now) &&
      r.compliance !== "advisory" &&
      !contraflow &&
      (item.stretch.both || lastsMs <= ONE_WAY_MAX_MS)
    ) {
      const closure = lastsMs > HARD_MAX_MS ? "soft" : "hard";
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

export function createBisonFuteSource(): TrafficSource {
  return {
    info: {
      id: "bison-fute",
      name: "Bison Futé – événements sur le réseau national",
      country: "FR",
      publisher: "Bison Futé, directions interdépartementales des routes",
      license: "Licence Ouverte 2.0",
      attribution: "Bison Futé / DIR (Licence Ouverte 2.0)",
      homepage: "https://www.bison-fute.gouv.fr/donnees-sur-la-circulation-du.html",
      provides: ["events", "closures"],
      // the file is written once an hour; 1.6 MB of XML, 85 KB gzipped
      pollIntervalS: 600,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const items: StretchItem[] = [];
      const frozen = new FrozenCheck();
      const stream = await fetchStream(URL, { userAgent: ctx.userAgent });
      await streamRecords(stream, "situation", (situation) => {
        const records = parseBisonFute(situation, now);
        frozen.see(records);
        items.push(...classifyBisonFute(records, now));
      });
      frozen.verify(now);
      return applyStretches(items, ctx, "bison-fute");
    },
  };
}

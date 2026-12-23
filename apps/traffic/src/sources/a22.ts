import type { Position, TrafficEvent } from "@openwebmap/shared";
import type { TpegStretch } from "../tpeg.ts";
import { applyStretches, freshJam, type StretchItem } from "./stretches.ts";
import { reportTime, type SourceSnapshot, type TrafficSource } from "./types.ts";

/**
 * Traffic reports of the A22, the Brenner motorway (Brenner – Verona – Modena): queues, closed
 * sections, works, closed ramps. Published by the operator (Autostrada del Brennero) through the
 * Open Data Hub of South Tyrol, CC0, no registration.
 * https://docs.opendatahub.com/
 *
 * Locations: a stretch by its two ends and their kilometres, or one point.
 *
 * Quirks:
 * - What a report says is only in its Italian text, from a fixed vocabulary ("coda di 2 km",
 *   "chiusura tratto stradale", "chiusura svincolo in entrata").
 * - The line always runs southwards (kilometre 0 is the Brenner), whatever direction the report
 *   is about. Should that ever change, the compass doesn't notice near Bolzano, where the road
 *   runs east to west. Its points lie on the motorway (median 4 m, 97 % within 50 m), up to 1 km apart.
 * - Closed toilets, empty petrol pumps and speed cameras come as traffic reports too.
 * - `EndTime` of a report without a planned end is set once the operator drops it. A few never are.
 */

const URL = "https://tourism.api.opendatahub.com/v1/Announcement";

/** Queues: half of them end within 2 h, 95 % within 8, and two stood for weeks. */
const JAM_MAX_MS = 6 * 3600_000;
/** Reports without an end that nobody has touched for this long were forgotten. */
const OPEN_MAX_MS = 60 * 24 * 3600_000;
/** Sections are closed for a night: 9 hours at most. Longer means certain hours, or not everyone. */
const CLOSURE_MAX_MS = 24 * 3600_000;
/** "nella fascia oraria 22:00 - 05:00", "mezzi > 7,5 t", "veicoli pesanti", "autocarri" */
const LIMITED =
  /fascia oraria|\bmezzi\b|\d ?t\b|tonnellat|autocarr|autotren|autoarticolat|veicoli pesanti|\btir\b|camion/i;
const QUEUE_KPH = 20;
/** Where the section a queue is reported for isn't queued. */
const FREE_KPH = 110;
/** A queue of unknown length on a longer section than this could be anywhere. */
const MAX_VAGUE_KM = 5;

export interface OdhAnnouncement {
  Id?: string;
  StartTime?: string;
  EndTime?: string;
  LastChange?: string;
  Detail?: { it?: { BaseText?: string } };
  Geo?: { position?: { Geometry?: string } };
  Mapping?: {
    ProviderA22Open?: { MetroInizio?: string; MetroFine?: string; Iddirezione?: string };
  };
}

/** The positions of "LINESTRING (11.5 47.0, 11.4 46.9)" or "POINT (11.5 47.0)". */
export function wktPositions(wkt: string | undefined): Position[] {
  return [...(wkt ?? "").matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map(
    (m): Position => [Number(m[1]), Number(m[2])],
  );
}

type Report = Pick<TrafficEvent, "kind"> & {
  title: string;
  measure?: string;
  rampOnly?: true;
};

/** What a report is about, in the order the texts have to be asked; undefined = not traffic. */
function reportOf(text: string): Report | undefined {
  const has = (re: RegExp) => re.test(text);
  if (has(/are[ae] (?:di servizio|camper)|servizi igienici|colonnin|controlli velocità/i))
    return undefined;
  if (has(/chiusura tratto stradale/i))
    return { kind: "closure", title: "Tratto chiuso", measure: "carriagewayClosures" };
  if (has(/chiusura svincolo|allacciamento chiuso/i))
    return { kind: "closure", title: "Svincolo chiuso", measure: "roadClosed", rampOnly: true };
  if (has(/uscita obbligatoria/i)) return { kind: "closure", title: "Uscita obbligatoria" };
  if (has(/cod[ae] di mezzi pesanti/i)) return { kind: "hazard", title: "Coda di mezzi pesanti" };
  // (over 10 to 130 km, "con code" or "code a tratti" somewhere in them)
  if (has(/rallentat|code a tratti/i)) return { kind: "slow-traffic", title: "Rallentamenti" };
  // ("codeper traffico intensotra": words run together now and then)
  if (has(/\bcod[ae]|traffico bloccato/i))
    return { kind: "jam", title: "Coda", measure: "AbnormalTraffic" };
  if (has(/divieto di transito/i)) return { kind: "hazard", title: "Divieto di transito" };
  if (has(/di carreggiata|lavori|cantiere|corsia/i))
    return { kind: "roadworks", title: "Lavori", measure: "MaintenanceWorks" };
  if (has(/incidente/i)) return { kind: "accident", title: "Incidente", measure: "Accident" };
  if (has(/\bnev/i)) return { kind: "hazard", title: "Neve" };
  if (has(/nebbia/i)) return { kind: "hazard", title: "Nebbia" };
  return { kind: "hazard", title: "Avviso" };
}

/** Average speed over a section of `km` with a queue of `queueKm` in it. */
function speedWithQueue(km: number, queueKm: number): number {
  const queued = Math.min(km, queueKm);
  return Math.round(km / (queued / QUEUE_KPH + (km - queued) / FREE_KPH));
}

const CAUSES: ReadonlyArray<readonly [RegExp, string]> = [
  [/incidente/i, "accident"],
  [/lavori/i, "roadMaintenance"],
  [/in panne|in fiamme/i, "vehicleObstruction"],
  [/\bnev|nebbia/i, "poorEnvironmentConditions"],
];

/** "Dalle ore 21:00 del 25/11/2026 alle ore 06:00 del 26/11/2026 ", "delle 17:23 - " */
const TIMES =
  /^(?:dalle ore \S+ del \S+(?: alle ore \S+ del \S+)?|(?:delle|alle) \S+(?: del \S+)?)[ -]+/i;

/** One announcement → one report. Pure, unit-tested. */
export function parseA22(a: OdhAnnouncement, now: number): StretchItem | undefined {
  const text = (a.Detail?.it?.BaseText ?? "").replace(/\s+/g, " ").trim();
  const southwards = wktPositions(a.Geo?.position?.Geometry);
  const report = text && reportOf(text);
  if (!a.Id || !southwards.length || !report) return undefined;
  const start = Date.parse(a.StartTime ?? "");
  const end = Date.parse(a.EndTime ?? "");
  if (now >= end || (!Number.isFinite(end) && !freshJam(a.LastChange, now, OPEN_MAX_MS)))
    return undefined;

  const place = a.Mapping?.ProviderA22Open;
  const kms = [Number(place?.MetroInizio), Number(place?.MetroFine)];
  const lengthKm = Math.abs((kms[1] as number) - (kms[0] as number));
  const way = place?.Iddirezione;
  const north = way === "Nord";
  const line = north ? southwards.toReversed() : southwards;
  const [from, to] = [line[0] as Position, line.at(-1) as Position];

  // "Dalle ore 21:00 alle ore 06:00 dal 04/05/2026 al 10/05/2026": every night, not all along
  const daily = /^dalle ore \S+ alle ore \S+ dal /i.test(text);
  const event: TrafficEvent = {
    id: `a22:${a.Id.replace(/^.*:/, "")}`,
    source: "a22",
    kind: report.kind,
    title: `A22 – ${report.title}`,
    // (the times are in `startsAt` and `endsAt`)
    description: [daily ? text : text.replace(TIMES, "")],
    road: "A22",
    active: !(start > now),
    blocking: false,
    geometry: { type: "Point", coordinates: from },
    updatedAt: reportTime(a.LastChange, now),
  };
  if (report.measure) event.measure = report.measure;
  if (report.rampOnly) event.rampOnly = true;
  const cause = CAUSES.find(([re]) => re.test(text))?.[1];
  if (cause) event.cause = cause;
  if (way === "Nord" || way === "Sud") event.direction = north ? "Brennero" : "Modena";
  if (a.StartTime) event.startsAt = a.StartTime;
  if (a.EndTime) event.endsAt = a.EndTime;

  const item: StretchItem = { event };
  const both = way === "Entrambe";
  if (!(lengthKm > 0) || !(north || both || way === "Sud")) return item;
  item.stretch = {
    from,
    to,
    via: line.slice(1, -1),
    both,
    road: "A22",
    lengthM: lengthKm * 1000,
    ...(both ? {} : { compassDeg: north ? 0 : 180 }),
  } satisfies TpegStretch;

  // (false too without a start or an end)
  const oneNight = end - start > 0 && end - start <= CLOSURE_MAX_MS && !daily;
  if (report.measure === "carriagewayClosures" && oneNight && !LIMITED.test(text)) {
    if (event.active) item.closure = "hard";
    else item.closesLater = true;
  }
  if (report.kind === "jam" && event.active && freshJam(a.LastChange, now, JAM_MAX_MS)) {
    const stated = /\bdi (\d+(?:[.,]\d+)?) ?km/i.exec(text)?.[1];
    if (stated) item.jamKph = speedWithQueue(lengthKm, Number(stated.replace(",", ".")));
    else if (lengthKm <= MAX_VAGUE_KM) item.jamKph = QUEUE_KPH;
  }
  return item;
}

export function createA22Source(): TrafficSource {
  return {
    info: {
      id: "a22",
      name: "A22 – Autostrada del Brennero",
      country: "IT",
      publisher: "Autostrada del Brennero SpA / Open Data Hub (NOI Techpark)",
      license: "CC0",
      attribution: "Autostrada del Brennero (Open Data Hub, CC0)",
      homepage: "https://opendatahub.com/",
      provides: ["events", "closures"],
      // the Open Data Hub reads the operator's reports every 10 min; 3 KB gzipped
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      // `begin`: what hasn't ended by then, announced closures included
      const query = new URLSearchParams({
        source: "a22",
        begin: new Date(now).toISOString(),
        pagesize: "500",
        removenullvalues: "true",
      });
      const res = await fetch(`${URL}?${query}`, {
        headers: { "user-agent": ctx.userAgent },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`GET ${URL} -> HTTP ${res.status}`);
      const { Items } = (await res.json()) as { Items?: OdhAnnouncement[] };
      if (!Array.isArray(Items)) throw new Error("a22: no list of announcements");
      const items = Items.flatMap((a) => parseA22(a, now) ?? []);
      return applyStretches(items, ctx, "a22");
    },
  };
}

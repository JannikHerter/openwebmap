import type { Position } from "@openwebmap/shared";
import { lineLengthM } from "../polyline.ts";
import { QUIET_S, type Site, SiteFile, siteItems, textLines, verifyAlive, WORKS } from "./sites.ts";
import { applyItems, days } from "./situations.ts";
import type { SourceInfo, SourceSnapshot, TrafficSource } from "./types.ts";

/**
 * Closures and roadworks in CIFS ("Closure and Incident Feed Specification"), the JSON that Waze
 * takes from cities and road authorities. https://developers.google.com/waze/data-feed/cifs-specification
 * Written for navigation apps: a closure has its road's line and says whether both directions are
 * closed. One parser, a source per publisher:
 *
 * - `zagreb`: the city's closures. Open, no registration, Otvorena dozvola.
 *   https://data.zagreb.hr/dataset/prometnice
 * - `charente-maritime`: the French department's roads. Open, no registration, Licence Ouverte 2.0.
 *   https://www.data.gouv.fr/datasets/6a2952bcef9be60f2616f426/
 *
 * Quirks:
 * - `polyline` is "lat lon lat lon …", drawn along the road, in driving direction only where
 *   `direction` is ONE_DIRECTION.
 * - Zagreb: a bare array, without ids and dates of change (the file has one: `Last-Modified`), times named `expected…Time`.
 * - Charente-Maritime: a site is several incidents ("1541_1", "1541_2"), the phases of one site have
 *   the same dates ("Travaux réseaux eaux potables Phase 2") though they follow each other, and a
 *   road's number may carry the part it is of ("D212e2", "D735eb1"). 46 of 65 records had the same
 *   `updatetime`: "untouched for a year" (`siteItems`) says little here.
 * - Zagreb's records name the street only, Charente-Maritime's the street or the road's number:
 *   either can speak against a match (`contradicts`).
 */

export interface CifsIncident {
  id?: string;
  type?: string;
  subtype?: string;
  street?: string;
  polyline?: string;
  direction?: string;
  starttime?: string;
  endtime?: string;
  expectedStartTime?: string;
  expectedEndTime?: string;
  updatetime?: string;
  description?: string;
  /** Hours of the day the incident is limited to. */
  schedule?: unknown;
}

/** The fields we read, all of them texts. */
const TEXTS = [
  ...["id", "type", "subtype", "street", "polyline", "direction", "updatetime", "description"],
  ...["starttime", "endtime", "expectedStartTime", "expectedEndTime"],
];

/** The record, undefined for a malformed one: a single one must not cost all the others. */
function incidentOf(entry: unknown): CifsIncident | undefined {
  const i = (entry as { incident?: unknown } | null)?.incident ?? entry;
  if (typeof i !== "object" || i === null) return undefined;
  const record: Record<string, unknown> = { ...i };
  if (typeof record.id === "number") record.id = String(record.id);
  const readable = TEXTS.every((key) => record[key] == null || typeof record[key] === "string");
  return readable ? (record as CifsIncident) : undefined;
}

/** Water, power and gas are laid metre by metre: nobody digs up more than this at once. */
const PIPES_M = 1000;

export function cifsLine(polyline: string | undefined): Position[] {
  const n = (polyline ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  // (a number missing somewhere: latitude and longitude would change places from there on)
  if (n.length % 2) return [];
  const line: Position[] = [];
  for (let i = 0; i < n.length; i += 2) {
    const [lat, lon] = [n[i] as number, n[i + 1] as number];
    // (one position that can't be read: the rest of the line may be off by one number)
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return [];
    const last = line.at(-1);
    if (last?.[0] !== lon || last[1] !== lat) line.push([lon, lat]);
  }
  return line;
}

const KINDS: Record<string, Pick<Site, "kind" | "title" | "measure">> = {
  ROAD_CLOSED: { kind: "closure", title: "Road closed", measure: "roadClosed" },
  ACCIDENT: { kind: "accident", title: "Accident", measure: "Accident" },
};

const HAZARD = { kind: "hazard", title: "Obstruction", measure: "GeneralObstruction" } as const;
const WORK = /travaux|chantier|raccordement|am[ée]nagement|r[ée]fection|construction|works/i;

/** What drivers report to Waze, not what a road authority plans or knows better than we do. */
const REPORTS = new Set(["JAM", "POLICE", "CHIT_CHAT"]);

function kindOf({ type = "", subtype, description }: CifsIncident) {
  const works = WORK.test(`${subtype} ${description}`);
  return KINDS[type] ?? (type === "HAZARD" && !works ? HAZARD : WORKS);
}

function closingOf(i: CifsIncident, line: Position[], start: number, end: number): Site["closes"] {
  if (i.type !== "ROAD_CLOSED") return "none";
  if (i.direction !== "BOTH_DIRECTIONS" && i.direction !== "ONE_DIRECTION") return "none";
  // only at some hours, or nobody says since when or until when
  if (i.schedule || !Number.isFinite(start) || !Number.isFinite(end)) return "none";
  const text = i.description ?? "";
  const inParts = /\bphase ?\d/i.test(text);
  const pipes = /\br[ée]seaux?\b|raccordement/i.test(text) && lineLengthM(line) > PIPES_M;
  return inParts || pipes ? "soft" : "hard";
}

/** The feed's incidents. Pure, unit-tested. */
export function parseCifs(body: Buffer): Site[] {
  const feed = JSON.parse(body.toString("utf8")) as unknown;
  const list = Array.isArray(feed) ? feed : (feed as { incidents?: unknown })?.incidents;
  if (!Array.isArray(list)) throw new Error("no incidents in the answer");
  let unreadable = 0;
  const sites = list.flatMap((entry): Site[] => {
    const i = incidentOf(entry);
    if (i && REPORTS.has(i.type ?? "")) return [];
    const line = cifsLine(i?.polyline);
    if (!i || line.length === 0) {
      unreadable++;
      return [];
    }
    const start = Date.parse(i.starttime ?? i.expectedStartTime ?? "");
    const end = Date.parse(i.endtime ?? i.expectedEndTime ?? "");
    const street = i.street?.trim() ?? "";
    const closes = closingOf(i, line, start, end);
    const site: Site = {
      id: i.id ?? `${street}-${i.starttime ?? i.expectedStartTime}`.replace(/[^\p{L}\d]+/gu, "-"),
      ...kindOf(i),
      closes,
      // "Non renseigné": not filled in
      description: textLines(
        street,
        !/^non renseigné$/i.test(i.description ?? "") && i.description,
      ),
      line,
      start,
      end,
      changed: Date.parse(i.updatetime ?? ""),
    };
    const siteKey = /^(\d+)_\d+$/.exec(i.id ?? "")?.[1];
    if (siteKey) site.siteKey = siteKey;
    if (i.direction === "ONE_DIRECTION") site.oneWay = true;
    if (i.subtype === "ROAD_CLOSED_CONSTRUCTION") site.cause = "constructionWork";
    // ("D212e2" is a road of its own, "D735eb1" only a slip road of the D735)
    if (/^[DN]\d+(e\d+)?$/i.test(street)) site.road = street.toUpperCase();
    else if (street && !/^[DN]\d+\w*$/i.test(street)) site.street = street;
    return [site];
  });
  // the format has changed: an empty answer would open every closed road
  if (unreadable && !sites.length) throw new Error(`none of ${unreadable} incidents is readable`);
  return sites;
}

/** Zagreb writes its file every 3 minutes, changed or not. */
const ZAGREB_STOPPED_MS = days(1);

/** Fails a poll whose file is old; one whose server doesn't say so is taken as it is. */
function verifyWritten(writtenAt: number | undefined, now: number): number | undefined {
  if (writtenAt !== undefined && now - writtenAt > ZAGREB_STOPPED_MS)
    throw new Error(`the file was last written ${new Date(writtenAt).toISOString()}`);
  return writtenAt;
}

/** Zagreb's roads and Charente-Maritime's. `verify` fails for a file that has stopped. */
function cifsSource(
  info: Omit<SourceInfo, "provides">,
  url: string,
  verify: (file: SiteFile, sites: readonly Site[], now: number) => number | undefined,
): TrafficSource {
  const file = new SiteFile(url, parseCifs);
  let toldUndated = false;
  return {
    info: { ...info, provides: ["events", "closures"] },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await file.read(ctx.userAgent);
      const now = ctx.now();
      const dataAt = verify(file, sites, now);
      if (dataAt === undefined && !toldUndated) {
        toldUndated = true;
        ctx.log(`${info.id}: the file has no date, nobody would notice that it stopped`);
      }
      const snapshot = await applyItems(siteItems(info.id, sites, now), ctx, info.id);
      return dataAt === undefined ? snapshot : { ...snapshot, dataAt };
    },
  };
}

export const createZagrebSource = (): TrafficSource =>
  cifsSource(
    {
      id: "zagreb",
      name: "Grad Zagreb",
      country: "HR",
      publisher: "Grad Zagreb",
      license: "Otvorena dozvola",
      attribution: "Grad Zagreb (Otvorena dozvola)",
      homepage: "https://data.zagreb.hr/dataset/prometnice",
      // written every 3 minutes, 5 KB, never a "304"
      pollIntervalS: 600,
    },
    "https://data.zagreb.hr/dataset/7ff5514d-0a1f-4f6c-86bd-8ed9a3c55eee/resource/e48b6992-add0-45a1-ae95-c5d97d8db259/download/data.json",
    // (its records have no dates of change)
    (file, _sites, now) => verifyWritten(file.writtenAt, now),
  );

export const createCharenteMaritimeSource = (): TrafficSource =>
  cifsSource(
    {
      id: "charente-maritime",
      name: "Département de la Charente-Maritime",
      country: "FR",
      publisher: "Département de la Charente-Maritime",
      license: "Licence Ouverte 2.0",
      attribution: "Département de la Charente-Maritime (Licence Ouverte 2.0)",
      homepage: "https://www.data.gouv.fr/datasets/6a2952bcef9be60f2616f426/",
      // written once a night; an unchanged file is a "304"
      pollIntervalS: 3600,
      maxDataAgeS: QUIET_S,
    },
    // (data.gouv.fr's address of the current file, which changes every night)
    "https://www.data.gouv.fr/api/1/datasets/r/363890cb-b506-4551-ae10-4f50e738fb36",
    (_file, sites, now) => verifyAlive(sites, now),
  );

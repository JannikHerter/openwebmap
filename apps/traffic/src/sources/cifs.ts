import type { Position } from "@openwebmap/shared";
import { lineLengthM } from "../polyline.ts";
import { type Site, SiteFile, siteItems, textLines, verifyAlive, WORKS } from "./sites.ts";
import { applyItems } from "./situations.ts";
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
 * - Zagreb: a bare array, without ids and dates of change, times named `expected…Time`.
 * - Charente-Maritime: a site is several incidents ("1541_1", "1541_2"), the phases of one site have
 *   the same dates ("Travaux réseaux eaux potables Phase 2") though they follow each other, and a
 *   road's number may carry the part it is of ("D212e2", "D735eb1").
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

/** Water, power and gas are laid metre by metre: nobody digs up more than this at once. */
const PIPES_M = 1000;

function lineOf(polyline: string | undefined): Position[] {
  const n = (polyline ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const line: Position[] = [];
  for (let i = 0; i + 1 < n.length; i += 2) {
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

function closingOf(i: CifsIncident, line: Position[], end: number): Site["closes"] {
  if (i.type !== "ROAD_CLOSED" || !i.direction) return "none";
  // only at some hours, or nobody says until when
  if (i.schedule || !Number.isFinite(end)) return "none";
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
  return list.flatMap((entry): Site[] => {
    const i: CifsIncident = entry?.incident ?? entry ?? {};
    const line = lineOf(i.polyline);
    if (line.length === 0) return [];
    const start = Date.parse(i.starttime ?? i.expectedStartTime ?? "");
    const end = Date.parse(i.endtime ?? i.expectedEndTime ?? "");
    const street = i.street?.trim() ?? "";
    const closes = closingOf(i, line, end);
    const site: Site = {
      id: i.id ?? `${street}-${i.starttime ?? i.expectedStartTime}`.replace(/[^\p{L}\d]+/gu, "-"),
      ...(KINDS[i.type ?? ""] ?? WORKS),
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
    // "D212e2" is a road of its own, "eb1" a slip road of the D735
    const road = /^([DN]\d+)(e\d+)?(eb\d+)?$/i.exec(street);
    if (road) site.road = `${road[1]}${road[2] ?? ""}`.toUpperCase();
    return [site];
  });
}

/** Zagreb's roads and Charente-Maritime's: `verify` looks at a poll's records. */
function cifsSource(
  info: Omit<SourceInfo, "provides">,
  url: string,
  verify?: (sites: readonly Site[], now: number) => void,
): TrafficSource {
  const file = new SiteFile(url, parseCifs);
  return {
    info: { ...info, provides: ["events", "closures"] },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await file.read(ctx.userAgent);
      const now = ctx.now();
      verify?.(sites, now);
      return applyItems(siteItems(info.id, sites, now), ctx, info.id);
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
    // (no dates of change to tell a stopped file by: but every closure has its end, months away)
    "https://data.zagreb.hr/dataset/7ff5514d-0a1f-4f6c-86bd-8ed9a3c55eee/resource/e48b6992-add0-45a1-ae95-c5d97d8db259/download/data.json",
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
    },
    // (data.gouv.fr's address of the current file, which changes every night)
    "https://www.data.gouv.fr/api/1/datasets/r/363890cb-b506-4551-ae10-4f50e738fb36",
    verifyAlive,
  );

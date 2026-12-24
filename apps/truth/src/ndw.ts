import { createReadStream } from "node:fs";
import { createGunzip } from "node:zlib";
import type { Position } from "@openwebmap/shared";
import type { Truth } from "./check.ts";

/**
 * Measured travel times of the Netherlands (NDW, CC0): `reistijden_configuratie_meetlocaties`
 * has the stretches with their lines, `reistijden_meetgegevens` one minute's times. DATEX II v3.
 *
 * Our live traffic reads the car data and, from another file, the speeds at the loops. It never reads
 * the cameras. Which of them may judge which engine: `checkDrive`.
 */
export interface Stretch {
  id: string;
  by: "camera" | "loop" | "car-data";
  name: string;
  line: Position[];
  lengthM: number;
  mainRoad: boolean;
}

export interface MeasuredTime {
  id: string;
  /** When, ISO. */
  at: string;
  seconds: number;
  /** The publisher's time without traffic. */
  normalS?: number;
  /** Standard deviation of the vehicles' times, for cameras. */
  spreadS?: number;
  /** Vehicles, for cameras; the share of known pieces (0–100) for car data. */
  inputs?: number;
  /** 0–100. */
  quality?: number;
}

const BY: Record<string, Stretch["by"]> = { anpr: "camera", lus: "loop", fcd: "car-data" };

/** The records of a big XML file one after another, each as text. */
export async function* records(file: string, element: string): AsyncGenerator<string> {
  const end = `</${element}>`;
  const utf8 = new TextDecoder();
  let rest = "";
  for await (const chunk of createReadStream(file).pipe(createGunzip())) {
    const parts = (rest + utf8.decode(chunk as Buffer, { stream: true })).split(end);
    rest = parts.pop() ?? "";
    yield* parts;
  }
}

const first = (xml: string, re: RegExp) => re.exec(xml)?.[1];
const number = (text: string | undefined) => (text === undefined ? undefined : Number(text));

export function parseStretch(xml: string): Stretch | undefined {
  const id = first(xml, /<roa:measurementSite [^>]*?id="([^"]+)"/);
  const by =
    BY[first(xml, /measurementEquipmentTypeUsed>.*?<com:value [^>]*>([^<]+)</s)?.trim() ?? ""];
  if (!id || !by) return undefined;
  const line: Position[] = [];
  for (const [, list] of xml.matchAll(/<loc:posList>([^<]+)</g)) {
    const n = (list ?? "").trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < n.length; i += 2) {
      const [lat, lon] = [n[i] as number, n[i + 1] as number];
      const last = line.at(-1);
      if (last?.[0] !== lon || last[1] !== lat) line.push([lon, lat]);
    }
  }
  let lengthM = 0;
  for (const [, m] of xml.matchAll(/<loc:lengthAffected>([^<]+)</g)) lengthM += Number(m);
  if (line.length < 2 || !(lengthM > 0)) return undefined;
  return {
    id,
    by,
    name: first(xml, /measurementSiteName>.*?<com:value [^>]*>([^<]*)</s) ?? "",
    line,
    lengthM,
    mainRoad: xml.includes("<loc:carriageway>mainCarriageway<"),
  };
}

export function parseTime(xml: string): MeasuredTime | undefined {
  const id = first(xml, /measurementSiteReference [^>]*?id="([^"]+)"/);
  const at = first(xml, /<roa:timeValue>([^<]+)</);
  const now = /<roa:travelTime\b([^>]*)>\s*<roa:duration>([^<]+)</.exec(xml);
  const seconds = Number(now?.[2]);
  // -1: nothing was measured. "estimated": the cameras' guess when no car passed
  if (!id || !at || !(seconds > 0) || xml.includes("travelTimeType>estimated<")) return undefined;
  const attrs = now?.[1] ?? "";
  return {
    id,
    at,
    seconds,
    normalS: number(first(xml, /<roa:normallyExpectedTravelTime\b[^>]*>\s*<roa:duration>([^<]+)</)),
    inputs: number(first(attrs, /numberOfInputValuesUsed="([^"]+)"/)),
    spreadS: number(first(attrs, /standardDeviation="([^"]+)"/)),
    quality: number(first(attrs, /supplierCalculatedDataQuality="([^"]+)"/)),
  };
}

/** Student's t for 2, 3, … 10 degrees of freedom (95 %): three cars say little about their spread. */
const T = [4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23];

/** How far the mean of a few cars may be from that of all, as a share of it (95 %). */
function cameraRange(t: MeasuredTime): number {
  const cars = t.inputs ?? 0;
  const factor = T[cars - 3] ?? 1.96 + 2.6 / (cars - 1);
  return (factor * (t.spreadS ?? 0)) / Math.sqrt(cars) / t.seconds;
}

/** Good enough to call us wrong with? */
export function isTrusted(s: Stretch, t: MeasuredTime): boolean {
  if (s.by === "camera") return (t.inputs ?? 0) >= 3 && cameraRange(t) < 0.5;
  if (s.by === "car-data") return (t.quality ?? 0) >= 60;
  return s.mainRoad;
}

/**
 * How far off the measurement itself may be, from comparing them with each other on the same roads
 * (24 December 2026, docs/truth.md): against cameras in Rotterdam car data was 9 % too fast in the
 * median and 31 % for the worst tenth, because it misses part of the wait at lights; on motorways
 * 4 % too fast against loops, for the worst tenth 10 %.
 */
export function truthOf(s: Stretch, t: MeasuredTime, inTown: boolean): Truth {
  const own = 0.05 + (s.by === "camera" ? cameraRange(t) : 0);
  const [low, high] =
    s.by !== "car-data" ? [1 - own, 1 + own] : inTown ? [0.95, 1.3] : [0.97, 1.08];
  return {
    value: t.seconds,
    low: t.seconds * low,
    high: t.seconds * high,
    source: `ndw-${s.by}`,
    method: "measured",
    // Without live traffic none of it is an input. With it: see checkDrive.
    heldOut: true,
  };
}

import { gunzipSync } from "node:zlib";
import type { WarningSeverity } from "@openwebmap/shared";
import { childrenOf, parseXml, textOf, type XmlNode } from "@openwebmap/shared/xml";
import { type Alert, type DirectCap, readCap, type Warned } from "./meteoalarm.ts";

export const AEMET =
  "https://www.aemet.es/documentos_d/eltiempo/prediccion/avisos/rss/CAP_AFAE_ATOM.xml";
export const FMI = "https://alerts.fmi.fi/cap/feed/atom_fi-FI.xml";
const ARCHIVE =
  /^https:\/\/www\.aemet\.es\/documentos_d\/eltiempo\/prediccion\/avisos\/cap\/Z_CAP_C_LEMM_(\d{14})_AFAE\.tar\.gz$/;

// AEMET Meteoalerta annex 3, FMI CAP profile 1.1. The descriptions vary by language.
const EVENTS = {
  aemet: new Map(
    Object.entries({
      PR: "RAIN",
      NE: "SNOWFALL",
      VI: "WIND",
      TO: "THUNDERSTORM",
      AT: "HEAT",
      BT: "FROST",
      CO: "COASTAL",
      AL: "AVALANCHE",
      GA: "WIND",
      RI: "COASTAL",
      NI: "FOG",
      VS: "DUST",
      DH: "MELT",
    }),
  ),
  fmi: new Map(
    Object.entries({
      coldWeather: "FROST",
      forestFireWeather: "FIRE",
      hotWeather: "HEAT",
      pedestrianSafety: "PEDESTRIAN",
      rain: "RAIN",
      seaIcing: "MARINE",
      seaThunderstorm: "THUNDERSTORM",
      seaWaterHeight: "MARINE",
      seaWaveHeight: "MARINE",
      seaWind: "WIND",
      thunderstorm: "THUNDERSTORM",
      trafficWeather: "ROAD",
      wind: "WIND",
    }),
  ),
};
const LEVELS = new Map<string, WarningSeverity>([
  ["Moderate", "moderate"],
  ["Severe", "severe"],
  ["Extreme", "extreme"],
]);
type Source = DirectCap["source"];

function classify(info: XmlNode, source: Source) {
  const level = textOf(info, "severity") ?? "";
  if (level === "Minor") return;
  const severity = LEVELS.get(level);
  if (!severity) throw new Error("unknown CAP severity");
  const event = childrenOf(info, "eventCode")[0];
  const name = event && textOf(event, "valueName");
  const known =
    source === "aemet"
      ? name === "AEMET-Meteoalerta fenomeno"
      : name?.startsWith("profile:cap:https://alerts.fmi.fi/cap/profile/");
  const code = event && known ? textOf(event, "value")?.split(";")[0] : "";
  return { severity, group: EVENTS[source].get(code ?? "") ?? "OTHER" };
}

export interface Snapshot {
  published: number;
  warnings: Warned[];
  missing: number[];
}

/** A complete publication replaces the previous one, even if a cancellation has since
 * disappeared. Within it, resolve references before filtering on severity and expiry. */
function snapshot(
  source: Source,
  nodes: Iterable<XmlNode>,
  published: number,
  now: number,
): Snapshot {
  const alerts = new Map<string, Alert>();
  const replaced = new Set<string>();
  const spanish = source === "aemet";
  const sender = spanish ? "http://www.aemet.es" : "urn:oid:2.49.0.0.246.0";
  const service = spanish ? "Fuente: AEMET" : "Finnish Meteorological Institute";
  const profile: DirectCap = { source, classify: (info) => classify(info, source) };
  for (const node of nodes) {
    const id = textOf(node, "identifier");
    const sent = Date.parse(textOf(node, "sent") ?? "");
    if (
      !id ||
      !/^[\w.:-]{1,160}$/.test(id) ||
      textOf(node, "sender") !== sender ||
      !(sent <= published + 60_000) ||
      alerts.has(id) ||
      alerts.size >= 3000
    )
      throw new Error("invalid CAP identity or issue time");
    if (textOf(node, "status") !== "Actual" || textOf(node, "scope") !== "Public") continue;
    const type = textOf(node, "msgType");
    if (type !== "Alert" && type !== "Update" && type !== "Cancel") continue;
    if (type !== "Cancel" && !childrenOf(node, "info").length) throw new Error("missing CAP info");
    const alert = readCap(node, id, service, {}, profile);
    for (const previous of alert.replaces) if (previous !== id) replaced.add(previous);
    alerts.set(id, alert);
  }
  const warnings: Warned[] = [];
  const missing: number[] = [];
  for (const [id, alert] of alerts) {
    if (replaced.has(id)) continue;
    missing.push(...alert.unplaced.filter((end) => end > now));
    for (const w of alert.warnings) {
      const start = Date.parse(w.warning.onset ?? "");
      const end = w.expires;
      if (!end || !(start < end) || end > published + 7 * 86400_000 || !w.warning.headline)
        throw new Error("invalid CAP warning or time range");
      if (end <= now) continue;
      for (const shape of w.shapes) {
        const [west, south, east, north] = shape.bbox;
        const outside = spanish
          ? west < -20 || south < 26 || east > 6 || north > 45
          : west < 15 || south < 55 || east > 33 || north > 72;
        if (
          outside ||
          west >= east ||
          south >= north ||
          shape.polygons.some(
            ([r]) => !r || r.length > 100_000 || r[0] !== r.at(-2) || r[1] !== r.at(-1),
          )
        )
          throw new Error("invalid CAP polygon");
      }
      warnings.push(w);
    }
  }
  return { published, warnings, missing };
}

function feedOf(xml: string, id: string, now: number) {
  const feed = childrenOf(parseXml(xml), "feed")[0];
  if (!feed || textOf(feed, "id") !== id) throw new Error("wrong Atom feed");
  const published = Date.parse(textOf(feed, "updated") ?? "");
  if (!(published <= now + 60_000 && published > now - 86400_000))
    throw new Error("stale Atom publication");
  return { published, entries: childrenOf(feed, "entry") };
}

export function parseFmi(xml: string, now: number): Snapshot {
  const { published, entries } = feedOf(xml, FMI, now);
  const nodes = entries.map((entry) => {
    const content = childrenOf(entry, "content")[0];
    const alert = content && childrenOf(content, "alert")[0];
    if (!alert || textOf(entry, "id") !== textOf(alert, "identifier"))
      throw new Error("missing or mismatched FMI alert");
    return alert;
  });
  return snapshot("fmi", nodes, published, now);
}

export function aemetPublication(xml: string, now: number) {
  const { published, entries } = feedOf(
    xml,
    "https://www.aemet.es/es/eltiempo/prediccion/avisos",
    now,
  );
  const entry = entries[0];
  const url = entry && childrenOf(entry, "link")[0]?.attrs.href;
  const stamp = new Date(published).toISOString().slice(0, 19).replace(/\D/g, "");
  if (!url || ARCHIVE.exec(url)?.[1] !== stamp)
    throw new Error("no current national AEMET archive");
  return { published, url };
}

// AEMET sends ordinary tar members. Never extract paths or follow links. A truncated
// archive isn't an all-clear, even if the first few alerts were readable.
function* members(data: Buffer) {
  const tar = gunzipSync(data, { maxOutputLength: 32_000_000 });
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (!header[0]) {
      if (at && at + 1024 <= tar.length && !tar.subarray(at).some(Boolean)) return;
      break;
    }
    const field = (start: number, end: number) =>
      header.toString("utf8", start, end).split("\0")[0]?.trim() ?? "";
    const size = Number(`0o${field(124, 136)}`);
    const checksum = header.reduce((sum, n, i) => sum + (i >= 148 && i < 156 ? 32 : n), 0);
    if (
      !/^Z_CAP_C_LEMM_\d{14}_AFAZ\w+\.xml$/.test(field(0, 100)) ||
      header[156] !== 48 ||
      checksum !== Number(`0o${field(148, 156)}`) ||
      !(size > 0 && size <= 2_000_000)
    )
      break;
    at += 512;
    const alert = childrenOf(parseXml(tar.toString("utf8", at, at + size)), "alert")[0];
    if (!alert) break;
    yield alert;
    at += Math.ceil(size / 512) * 512;
  }
  throw new Error("incomplete or unexpected AEMET archive");
}

export const parseAemet = (data: Buffer, published: number, now: number) =>
  snapshot("aemet", members(data), published, now);

import { childrenOf, parseXml, textOf, type XmlNode } from "../weather/xml.ts";
import type { TideMoment } from "./near.ts";

/**
 * Tides in Norway: Kartverket's service answers for a place, not for a gauge. It has divided the
 * coast into zones, each with its gauge and how much earlier and higher the tide is there, and says
 * so where it doesn't know enough. So the publisher decides here what "near" is.
 */

const URL_BASE = "https://vannstand.kartverket.no/tideapi.php";
export const KARTVERKET_CREDIT = "Kartverket (CC BY 4.0)";
/** Less between high and low, and the wind moves the water more than the moon. Lower than for gauges
 * (near.ts): these times are the publisher's own for the place. */
export const KARTVERKET_MIN_RANGE_CM = 50;
const DAY = 86_400_000;

const find = (node: XmlNode | undefined, ...path: string[]): XmlNode | undefined =>
  path.reduce<XmlNode | undefined>((n, name) => n && childrenOf(n, name)[0], node);

/** Heights above chart datum, times in UTC. */
export function kartverketUrl(lon: number, lat: number, now: number): string {
  const day = (ms: number) => `${new Date(ms).toISOString().slice(0, 10)}T00:00`;
  return `${URL_BASE}?${new URLSearchParams({
    tide_request: "locationdata",
    lat: lat.toFixed(3),
    lon: lon.toFixed(3),
    datatype: "tab",
    refcode: "cd",
    lang: "en",
    // (the one before the next: is one missing?)
    fromtime: day(now - DAY),
    // (half a cycle of spring and neap tides: is there a tide at all?)
    totime: day(now + 15 * DAY),
    dst: "0",
    tzone: "0",
  })}`;
}

/** The permanent gauges; some zones' predictions are from others, which it doesn't list. */
export const KARTVERKET_STATIONS_URL = `${URL_BASE}?tide_request=stationlist&type=perm`;

/** Where the gauges stand, by code. */
export function parseKartverketStations(xml: string): Map<string, [lon: number, lat: number]> {
  const stations = new Map<string, [number, number]>();
  const info = find(parseXml(xml), "tide", "stationinfo");
  for (const { attrs } of info ? childrenOf(info, "location") : []) {
    const at: [number, number] = [Number(attrs.longitude), Number(attrs.latitude)];
    if (attrs.code && attrs.longitude && attrs.latitude && at.every(Number.isFinite))
      stations.set(attrs.code, at);
  }
  return stations;
}

export interface KartverketTides {
  station: string;
  /** The station's code in `parseKartverketStations`. */
  code: string;
  adjusted: boolean;
  events: TideMoment[];
}

/**
 * Undefined where there is no prediction ("too far away from the coast", "does not have sufficient
 * data") and where Kartverket hasn't rated how good it is (`qualityFlag` 0; 1: checked against
 * measurements, 2: good for most uses).
 */
export function parseKartverket(xml: string): KartverketTides | undefined {
  const answer = find(parseXml(xml), "tide", "locationdata");
  if (!answer) throw new Error("no tide data in the answer");
  const at = find(answer, "location")?.attrs;
  const data = childrenOf(answer, "data").find((d) => d.attrs.type === "prediction");
  if (!at?.name || !data || !["1", "2"].includes(data.attrs.qualityFlag ?? "")) return undefined;
  if (textOf(answer, "reflevelcode") !== "CD" || data.attrs.unit !== "cm") return undefined;
  const events = childrenOf(data, "waterlevel")
    .filter(({ attrs }) => attrs.flag === "high" || attrs.flag === "low")
    .map(
      ({ attrs }): TideMoment => [
        Date.parse(attrs.time ?? ""),
        attrs.flag === "high",
        attrs.value && Number.isFinite(Number(attrs.value)) ? Number(attrs.value) : null,
      ],
    )
    .filter(([t]) => Number.isFinite(t));
  return {
    // (`obsname` is the gauge that measures here; the prediction is `name`'s)
    station: at.name.slice(0, 120),
    code: at.code ?? "",
    adjusted: Number(at.delay) !== 0 || Number(at.factor) !== 1,
    events,
  };
}

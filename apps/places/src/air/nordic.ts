import { parseXml, textOf, type XmlNode } from "@openwebmap/shared/xml";
import { PHENOMENA, POLL_MS } from "./hourly.ts";
import { type Add, concentration, type Site } from "./observations.ts";

interface NorwegianValue {
  station: string;
  eoi: string;
  latitude: number;
  longitude: number;
  component: string;
  fromTime: string;
  toTime: string;
  value: number;
  unit: string;
  timestep: number;
  isValid: boolean;
}

export function norway(text: string, add: Add) {
  for (const r of JSON.parse(text) as NorwegianValue[]) {
    if (
      r.isValid !== true ||
      r.unit !== "µg/m³" ||
      r.timestep !== 3600 ||
      !/^NO\d{4}[A-Z]$/.test(r.eoi)
    )
      continue;
    const end = Date.parse(r.toTime);
    if (
      ![r.fromTime, r.toTime].every((t) => /T\d\d:00:00(?:Z|[+-]\d\d:00)$/.test(t)) ||
      end - Date.parse(r.fromTime) !== POLL_MS
    )
      continue;
    add(
      { id: r.eoi, name: r.station, lon: r.longitude, lat: r.latitude },
      end,
      r.component,
      r.value,
    );
  }
}

function* descendants(node: XmlNode, name: string): Generator<XmlNode> {
  for (const child of node.children) {
    if (child.name === name) yield child;
    else yield* descendants(child, name);
  }
}

/** FMI WFS multi-point coverage. Tuple N belongs to position N, not to station N. */
export function finland(text: string, add: Add) {
  const xml = parseXml(text);
  const sites = new Map<string, Site | undefined>();
  for (const p of descendants(xml, "Point")) {
    const id = /^point-(\d+)$/.exec(p.attrs.id ?? "")?.[1];
    const pos = textOf(p, "pos");
    const name = textOf(p, "name");
    if (!id || !pos || !name || !p.attrs.srsName?.endsWith("/EPSG/0/4258")) continue;
    const [lat, lon] = pos.split(/\s+/).map(Number);
    if (lat === undefined || lon === undefined) continue;
    const key = `${lat},${lon}`;
    sites.set(key, sites.has(key) ? undefined : { id, name, lat, lon });
  }
  const fields: Record<string, string> = {
    PM25_PT1H_avg: "PM2.5",
    PM10_PT1H_avg: "PM10",
    NO2_PT1H_avg: "NO2",
    O3_PT1H_avg: "O3",
  };
  for (const coverage of descendants(xml, "MultiPointCoverage")) {
    const domain = descendants(coverage, "SimpleMultiPoint").next().value;
    if (
      !domain?.attrs.srsName?.endsWith("crs=4258&time=unixtime") ||
      domain.attrs.srsDimension !== "3"
    )
      continue;
    const positions = textOf(domain, "positions")?.split(/\s+/) ?? [];
    const tuples =
      descendants(coverage, "doubleOrNilReasonTupleList").next().value?.text.trim().split(/\s+/) ??
      [];
    const codes = [...descendants(coverage, "field")].map((f) => fields[f.attrs.name ?? ""]);
    if (
      !codes.length ||
      positions.length % 3 ||
      (positions.length / 3) * codes.length !== tuples.length
    )
      throw new Error("FMI coverage dimensions");
    for (let i = 0; i < positions.length; i += 3) {
      const site = sites.get(`${Number(positions[i])},${Number(positions[i + 1])}`);
      if (!site) continue;
      codes.forEach((code, j) => {
        if (code)
          add(
            site,
            Number(positions[i + 2]) * 1000,
            code,
            concentration(tuples[(i / 3) * codes.length + j]),
          );
      });
    }
  }
}

interface SwedishSeries {
  primaryData: string;
  uom: string;
  lastValue?: { timestamp: number; value: number };
  parameters?: { procedure?: { label?: string }; phenomenon?: { id?: string } };
  station?: {
    properties?: { label?: string };
    geometry?: { type: string; coordinates?: number[] };
  };
}

export function sweden(text: string, pollutant: string, add: Add) {
  const code = PHENOMENA[pollutant]?.code;
  if (!code) return;
  for (const s of JSON.parse(text) as SwedishSeries[]) {
    if (
      s.primaryData !== "hour" ||
      s.uom !== "µg/m3" ||
      !s.lastValue ||
      s.parameters?.phenomenon?.id !== pollutant
    )
      continue;
    // The REST station id identifies a series location. The procedure carries the common EoI.
    const id = /^SPP-(SE(?:\d{4}[A-Z]|\d{5,6}))_/.exec(s.parameters.procedure?.label ?? "")?.[1];
    const name = s.station?.properties?.label;
    const [lon, lat] = s.station?.geometry?.coordinates ?? [];
    if (
      !id ||
      !name ||
      s.station?.geometry?.type !== "Point" ||
      lat === undefined ||
      lon === undefined
    )
      continue;
    add({ id, name, lon, lat }, s.lastValue.timestamp, code, s.lastValue.value);
  }
}

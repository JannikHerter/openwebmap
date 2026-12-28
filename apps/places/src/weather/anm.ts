import type { WarningSeverity } from "@openwebmap/shared";
import type { Snapshot } from "./national-cap.ts";
import { shapeOf } from "./shapes.ts";

export const ANM = "https://opendata.geo.meteoromania.ro/data/warnings/current.geojson";

interface Properties {
  feed: string;
  id: string;
  onset: string;
  expires: string;
  status: string;
  area_text?: string;
  message_text?: string;
  level?: number;
  level_name?: string;
  phenomena?: string;
  geometry_source?: string;
  extra?: { raw_fields?: Record<string, string> };
}
interface Collection {
  type: string;
  generated_at: string;
  source_status: Record<string, { checked_at: string; status: string; n_warnings: number }>;
  features: { properties: Properties; geometry: { type: string; coordinates: unknown } | null }[];
}

function ring(points: unknown) {
  if (!Array.isArray(points) || points.length < 4 || points.length > 50_000)
    throw new Error("bad ANM ring");
  const line = new Float32Array(points.length * 2);
  for (const [i, p] of points.entries()) {
    if (
      !Array.isArray(p) ||
      p.length !== 2 ||
      !Number.isFinite(p[0]) ||
      !Number.isFinite(p[1]) ||
      p[0] < 19 ||
      p[0] > 31 ||
      p[1] < 43 ||
      p[1] > 49
    )
      throw new Error("bad ANM coordinates");
    line.set(p, i * 2);
  }
  if (line[0] !== line.at(-2) || line[1] !== line.at(-1)) throw new Error("open ANM ring");
  return line;
}

const levels = new Map<string, WarningSeverity>([
  ["1:galben", "moderate"],
  ["2:portocaliu", "severe"],
  ["3:rosu", "extreme"],
]);
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

// The portal's GIS converter reports level 0 and no phenomenon even for a yellow
// warning. Use the independent text record's severity only with an exact match
// on time, places, phenomenon and the colour in the original GIS fields.
export function parseAnm(body: string, now: number): Snapshot {
  const data = JSON.parse(body) as Collection;
  const published = Date.parse(data.generated_at);
  const recent = (at: number) => at <= now + 60_000 && at > now - 600_000;
  if (
    data.type !== "FeatureCollection" ||
    !recent(published) ||
    !Array.isArray(data.features) ||
    data.features.length > 1000
  )
    throw new Error("invalid or stale ANM snapshot");
  const out: Snapshot = { published, warnings: [], missing: [] };
  const key = (p: Properties, area: string, phenomenon: string, colour: string) =>
    JSON.stringify([p.onset, p.expires, fold(area), fold(phenomenon), fold(colour)]);
  const active = (p: Properties) => {
    const start = Date.parse(p.onset),
      end = Date.parse(p.expires);
    if (!/^[a-f0-9]{16}$/.test(p.id) || !(start < end && end - start <= 86400_000))
      throw new Error("invalid ANM nowcast");
    return p.status === "active" && end > now;
  };
  const rows = (feed: string) => {
    const status = data.source_status[feed];
    const rows = data.features.filter((f) => f.properties.feed === feed);
    if (
      !status ||
      !recent(Date.parse(status.checked_at)) ||
      !["ok", "empty"].includes(status.status) ||
      rows.length !== status.n_warnings
    )
      throw new Error("incomplete ANM nowcasts");
    return rows.filter((f) => active(f.properties));
  };
  const texts = rows("nowcasting");
  const shapes = rows("nowcasting_gis");
  const matches = new Map<string, Properties | undefined>();
  for (const { properties: p } of texts) {
    const k = key(p, p.area_text ?? "", p.phenomena ?? "", p.level_name ?? "");
    matches.set(k, matches.has(k) ? undefined : p);
  }
  const used = new Set<string>();
  for (const { properties: p, geometry: g } of shapes) {
    const raw = p.extra?.raw_fields;
    const colour = raw?.avertizareNivelDenumire;
    const hazard = raw?.fenomenAvertizat;
    const area = p.message_text;
    const end = Date.parse(p.expires);
    out.missing.push(end);
    if (
      !g ||
      !colour ||
      !hazard ||
      !area ||
      p.geometry_source !== "feed" ||
      !Array.isArray(g.coordinates)
    )
      continue;
    const text = matches.get(key(p, area, hazard, colour));
    if (!text || used.has(text.id)) continue;
    const severity = levels.get(`${text.level}:${fold(colour)}`);
    if (!severity || (p.level && p.level !== text.level)) continue;
    const polygons =
      g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    if (!polygons.length || polygons.some((rings) => !Array.isArray(rings) || !rings.length))
      continue;
    const shape = shapeOf(polygons.map((rings: unknown[]) => rings.map(ring)));
    out.warnings.push({
      warning: {
        id: `anm:${p.id}`,
        source: "anm",
        severity,
        group: /^ceata\b/.test(fold(hazard)) ? "FOG" : "OTHER",
        lang: "ro",
        headline: hazard,
        description: area,
        onset: p.onset,
        expires: p.expires,
      },
      expires: end,
      shapes: [shape],
    });
    used.add(text.id);
    out.missing.pop();
  }
  for (const { properties: p } of texts)
    if (!used.has(p.id)) out.missing.push(Date.parse(p.expires));
  return out;
}

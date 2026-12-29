/** Shortlist OSM ways for manual inspection. See docs/research/gpx-access.md. */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseTracks } from "../../apps/web/src/importer/gpx.ts";
import { cumulative, type LngLat, pointAlong, snapWithin } from "../../apps/web/src/lib/geo.ts";

interface Element {
  type: string;
  id: number;
  tags?: Record<string, string>;
  geometry?: { lon: number; lat: number }[];
  members?: { type: string; ref: number }[];
}

// Sample the way, not the GPX. A crossing or a common endpoint is insufficient.
// Check progress on one recorded segment, in either direction, without jumping
// between distant visits to the same place on a loop.
function overlap(line: LngLat[], snap: ReturnType<typeof snapWithin>): number {
  const distances = cumulative(line);
  let best = 0;
  let start = 0;
  let first = 0;
  let last: number | undefined;
  let index = 0;
  for (let m = 0; m <= (distances.at(-1) ?? 0); m += 10) {
    const sample = pointAlong(line, distances, m, index);
    index = sample.index;
    const at = snap(sample.point)?.alongM;
    if (at !== undefined) {
      if (last === undefined || Math.abs(at - last) > 30) {
        start = m;
        first = at;
      }
      if (Math.abs(at - first) >= 0.8 * (m - start)) best = Math.max(best, m - start);
    }
    last = at;
  }
  return best;
}

export function accessCandidates(xml: string, elements: Element[]) {
  const segments = parseTracks(xml).flatMap((t) => t.segments.map((line) => snapWithin(line, 8)));
  if (!segments.length) throw new Error("No usable GPX tracks or routes");
  const routes = new Map<number, string[]>();
  for (const { type, id, tags, members } of elements) {
    if (type !== "relation" || !["hiking", "foot"].includes(tags?.route ?? "")) continue;
    for (const member of members ?? []) {
      if (member.type !== "way") continue;
      const names = routes.get(member.ref) ?? [];
      names.push(`${tags?.name ?? tags?.ref ?? "Unnamed"} (relation/${id})`);
      routes.set(member.ref, names);
    }
  }

  return elements.flatMap(({ type, id, tags, geometry }) => {
    if (type !== "way" || !tags?.highway || tags.area === "yes") return [];
    if (
      !/^(agricultural|forestry|agricultural;forestry|forestry;agricultural)$/.test(
        tags.access ?? "",
      )
    )
      return [];
    if (Object.keys(tags).some((k) => /^(foot$|foot:|access:)/.test(k))) return [];
    if (!geometry) throw new Error(`Missing geometry for way/${id}. Use out geom.`);
    const line: LngLat[] = geometry.map(({ lon, lat }) => [lon, lat]);
    let overlapM = 0;
    for (const snap of segments) overlapM = Math.max(overlapM, overlap(line, snap));
    if (overlapM < 40) return [];
    return [
      {
        way: `https://www.openstreetmap.org/way/${id}`,
        overlapM,
        access: tags.access,
        signs: Object.fromEntries(
          Object.entries(tags).filter(([k]) => k.startsWith("traffic_sign")),
        ),
        routes: routes.get(id) ?? [],
      },
    ];
  });
}

if (import.meta.main) {
  const [osm, ...files] = process.argv.slice(2);
  if (!osm || !files.length)
    throw new Error("Usage: node scripts/research/gpx-access.ts ways.json track.gpx ...");
  const data = JSON.parse(readFileSync(osm, "utf8"));
  if (data.remark) throw new Error(data.remark);
  const reports = files.map((file) => ({
    file: basename(file),
    candidates: accessCandidates(readFileSync(file, "utf8"), data.elements),
  }));
  console.log(JSON.stringify(reports, null, 2));
}

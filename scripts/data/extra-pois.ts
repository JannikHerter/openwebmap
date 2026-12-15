/**
 * The places the basemap leaves out, as points for our own POI layer (overlays.pmtiles, layer
 * `pois`; the web app's `pois_extra`): named `healthcare=*` and `office=*` objects without a
 * key the Protomaps basemap draws a POI for. Physiotherapists, psychotherapists, lawyers,
 * insurance agents and the Jobcenter are tagged that way; in central Köln they were 30 % of
 * the health places and nearly all offices (docs/map-style.md#pois).
 *
 * Input: osmium export (GeoJSONSeq with `@type`/`@id`) on stdin; output: GeoJSONSeq for
 * tippecanoe on stdout. Used by build-overlays.sh.
 */
type Position = number[];
interface Input {
  geometry?: { type: string; coordinates: unknown } | null;
  properties?: Record<string, unknown>;
}
export interface ExtraPoi {
  type: "Feature";
  /** OSM id × 10 + type (1 node, 2 way, 3 relation): unique in the layer, for feature-state. */
  id: number;
  geometry: { type: "Point"; coordinates: Position };
  properties: Record<string, string>;
}

/**
 * Keys the basemap makes a POI of (Protomaps basemaps, `Pois.java`): an object with one of
 * them is in its `pois` layer already, whatever else it has.
 */
const BASEMAP_KEYS = ["amenity", "shop", "craft", "tourism", "leisure", "historic", "attraction"];
const BASEMAP_TAGS: Record<string, string[]> = {
  aeroway: ["aerodrome"],
  railway: ["station"],
  highway: ["bus_stop"],
  natural: ["beach", "peak"],
};
/** The interface languages' names (web and Android) besides `name`. */
const NAME_KEYS = ["name", "name:en", "name:de", "name:nl", "name:fr", "name:tr", "name:ar"];
const TYPES: Record<string, number> = { node: 1, way: 2, relation: 3 };

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

/** The value that names the kind: `healthcare` before `office`; "yes" says nothing. */
function kindOf(tags: Record<string, unknown>): string | undefined {
  for (const key of ["healthcare", "office"]) {
    const v = text(tags[key]);
    if (v && v !== "yes") return v.split(";")[0]?.trim();
  }
  return undefined;
}

/**
 * The centre of an outer ring (area-weighted), and its area (for picking the largest).
 * Computed relative to the first corner: with whole degrees the cross products of a small
 * building cancel out, and its centre lands hundreds of metres away.
 */
function ringCentre(ring: Position[]): { at: Position; area: number } | undefined {
  const [ox = 0, oy = 0] = ring[0] ?? [];
  if (!ring[0]) return undefined;
  let a = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const [x0 = 0, y0 = 0] = ring[i] ?? [];
    const [x1 = 0, y1 = 0] = ring[i + 1] ?? [];
    const [ax, ay, bx, by] = [x0 - ox, y0 - oy, x1 - ox, y1 - oy];
    const cross = ax * by - bx * ay;
    a += cross;
    x += (ax + bx) * cross;
    y += (ay + by) * cross;
  }
  if (a === 0) return { at: [ox, oy], area: 0 };
  return { at: [ox + x / (3 * a), oy + y / (3 * a)], area: Math.abs(a / 2) };
}

/** A point for the object: itself, or the centre of its largest polygon. */
function pointOf(g: Input["geometry"]): Position | undefined {
  if (!g) return undefined;
  if (g.type === "Point") return g.coordinates as Position;
  const polygons =
    g.type === "Polygon"
      ? [g.coordinates as Position[][]]
      : g.type === "MultiPolygon"
        ? (g.coordinates as Position[][][])
        : [];
  let best: { at: Position; area: number } | undefined;
  for (const rings of polygons) {
    const c = rings[0] && ringCentre(rings[0]);
    if (c && (!best || c.area > best.area)) best = c;
  }
  return best && [Math.round(best.at[0] * 1e7) / 1e7, Math.round(best.at[1] * 1e7) / 1e7];
}

/** The object as a point of the extra POI layer, or undefined if it isn't one. */
export function extraPoi(f: Input): ExtraPoi | undefined {
  const tags = f.properties ?? {};
  const name = text(tags.name);
  const kind = kindOf(tags);
  if (!name || !kind) return undefined;
  if (BASEMAP_KEYS.some((k) => tags[k] !== undefined)) return undefined;
  if (Object.entries(BASEMAP_TAGS).some(([k, values]) => values.includes(String(tags[k]))))
    return undefined;
  const type = TYPES[String(tags["@type"])];
  const osm = tags["@id"];
  const at = pointOf(f.geometry);
  if (!type || typeof osm !== "number" || !at) return undefined;
  const properties: Record<string, string> = { kind };
  for (const key of NAME_KEYS) {
    const v = text(tags[key]);
    if (v) properties[key] = v;
  }
  return {
    type: "Feature",
    id: osm * 10 + type,
    geometry: { type: "Point", coordinates: at },
    properties,
  };
}

/**
 * The records of GeoJSONSeq, split at "\n" only: readline also ends a line at U+2028, which
 * OSM tags contain (a doctor's practice in the 2026-12 extract), and cuts the record there.
 */
async function* records(input: AsyncIterable<string>): AsyncGenerator<string> {
  let rest = "";
  for await (const chunk of input) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    yield* lines;
  }
  yield rest;
}

if (import.meta.main) {
  let count = 0;
  for await (const line of records(process.stdin.setEncoding("utf8"))) {
    if (!line.trim()) continue;
    // GeoJSONSeq may start records with the RS character (RFC 8142)
    const json = line.startsWith(String.fromCharCode(0x1e)) ? line.slice(1) : line;
    const poi = extraPoi(JSON.parse(json) as Input);
    if (!poi) continue;
    count++;
    process.stdout.write(`${JSON.stringify(poi)}\n`);
  }
  console.error(`${count} extra POIs`);
}

/**
 * Places for our own POI layer (overlays.pmtiles, layer `pois`, the web app's `pois_extra`):
 * named `healthcare=*` and `office=*` objects without a
 * key the Protomaps basemap draws a POI for. Physiotherapists, psychotherapists, lawyers,
 * insurance agents and the Jobcenter are tagged that way; in central Köln they were 30 % of
 * the health places and nearly all offices (docs/map-style.md#pois). Also public playgrounds,
 * unnamed toilet areas the basemap leaves out and places of worship OSM has no name for
 * and another source does (worship-names.ts); those no source knows stay off the map.
 *
 *   node extra-pois.ts [names.jsonl of build-worship-names.sh]
 *
 * Input: osmium export (GeoJSONSeq with `@type`/`@id`) on stdin; output: GeoJSONSeq for
 * tippecanoe on stdout. Used by build-overlays.sh.
 */
import { readFileSync } from "node:fs";
import { geoJsonSeq } from "./lines.ts";
import type { WorshipName } from "./worship-names.ts";

type Position = number[];
export interface Input {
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
const NAME_KEYS = [
  "name",
  ...["en", "de", "nl", "fr", "tr", "ar", "es", "it", "pl", "pt", "cs", "da", "sv"].map(
    (lang) => `name:${lang}`,
  ),
];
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

/** The playground case of apps/geocoder/src/facilities.rs public(), tested on the same tags.
 * The basemap's points lack access tags, so the style takes every playground from here. */
function publicPlayground(tags: Record<string, unknown>): boolean {
  const tag = (key: string) => text(tags[key])?.toLowerCase() ?? "";
  const open = (key: string) =>
    !Object.hasOwn(tags, key) || ["yes", "public", "permissive", "designated"].includes(tag(key));
  return (
    open("access") &&
    open("foot") &&
    !Object.hasOwn(tags, "access:conditional") &&
    !Object.hasOwn(tags, "foot:conditional") &&
    tag("construction") !== "playground" &&
    !["disused", "abandoned", "locked", "construction"].some((key) => tag(key) === "yes") &&
    !["broken", "closed", "out_of_order", "non-operational", "under_construction"].includes(
      tag("operational_status"),
    )
  );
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
export function pointOf(g: Input["geometry"]): Position | undefined {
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

/** Whether the basemap makes a POI of the (named) object. */
const inBasemap = (tags: Record<string, unknown>): boolean =>
  BASEMAP_KEYS.some((k) => tags[k] !== undefined) ||
  Object.entries(BASEMAP_TAGS).some(([k, values]) => values.includes(String(tags[k])));

/** What to draw, before copying the object's own names. */
function poiProperties(
  tags: Record<string, unknown>,
  names: ReadonlyMap<string, string>,
): Record<string, string> | undefined {
  if (tags.leisure === "playground")
    return publicPlayground(tags) ? { kind: "playground" } : undefined;
  if (text(tags.name)) {
    const kind = kindOf(tags);
    return kind && !inBasemap(tags) ? { kind } : undefined;
  }
  if (tags.amenity === "toilets" && tags["@type"] !== "node") {
    if (tags.access === "private" || tags.access === "no") return undefined;
    return { kind: "toilets" };
  }
  if (tags.amenity !== "place_of_worship") return undefined;
  const name = names.get(`${String(tags["@type"]).charAt(0).toUpperCase()}${tags["@id"]}`);
  if (!name) return undefined;
  const religion = text(tags.religion);
  return { kind: "place_of_worship", ...(religion ? { kind_detail: religion } : {}), name };
}

/**
 * The object as a point of the extra POI layer, or undefined if it isn't one. `worshipNames`:
 * the names for places of worship without one, by OSM id ("W123").
 */
export function extraPoi(
  f: Input,
  worshipNames: ReadonlyMap<string, string> = new Map(),
): ExtraPoi | undefined {
  const tags = f.properties ?? {};
  const properties = poiProperties(tags, worshipNames);
  if (!properties) return undefined;
  const type = TYPES[String(tags["@type"])];
  const osm = tags["@id"];
  const at = pointOf(f.geometry);
  if (!type || typeof osm !== "number" || !at) return undefined;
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

if (import.meta.main) {
  const lines = process.argv[2] ? readFileSync(process.argv[2], "utf8").split("\n") : [];
  const names = new Map(
    lines.filter(Boolean).map((line) => {
      const { osm, name } = JSON.parse(line) as WorshipName;
      return [osm, name] as const;
    }),
  );
  let count = 0;
  for await (const f of geoJsonSeq<Input>(process.stdin)) {
    const poi = extraPoi(f, names);
    if (!poi) continue;
    count++;
    process.stdout.write(`${JSON.stringify(poi)}\n`);
  }
  console.error(`${count} extra POIs`);
}

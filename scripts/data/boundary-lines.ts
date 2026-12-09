/**
 * Turns the admin boundaries (osmium export, GeoJSONSeq of (Multi)Polygons on stdin) into
 * outlines for tippecanoe (stdout): the selected place's outline on the map
 * (apps/web/src/place/PlaceOutline.tsx). Used by build-overlays.sh.
 *
 * Lines, not polygons: a line layer over a polygon in vector tiles also draws the edges where
 * the polygon was cut at the tile's border. Each outline appears from about two zooms out of
 * the zoom that fits it in a phone's width: a country from zoom 3, a village from zoom 9, so
 * no zoomed-out tile has to carry every municipality.
 */
import { createInterface } from "node:readline";

type Position = number[];
interface Input {
  geometry?: { type: string; coordinates: unknown } | null;
  properties?: Record<string, unknown>;
}
export interface Outline {
  type: "Feature";
  geometry: { type: "MultiLineString"; coordinates: Position[][] };
  properties: { osm: string };
  tippecanoe: { minzoom: number };
}

/** The archive's last zoom (build-overlays.sh -z); MapLibre overzooms beyond it. */
export const MAX_ZOOM = 13;
/** About a phone's map width in CSS pixels. */
const VIEW_PX = 400;

const mercatorY = (lat: number) =>
  Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360)) /
  (2 * Math.PI);

/** The first zoom an outline of this bounding box is in the tiles. */
export function minZoom(w: number, s: number, e: number, n: number): number {
  // the outline's size as a share of the 512 px wide world
  const share = Math.max((e - w) / 360, mercatorY(n) - mercatorY(s), 1e-9);
  const fits = Math.log2(VIEW_PX / (512 * share));
  return Math.max(0, Math.min(MAX_ZOOM, Math.floor(fits) - 2));
}

/**
 * One boundary relation as its outline, keyed like the web app's places ("r964239"); undefined
 * if it has no area. The export also has closed member ways of the relations: not places.
 */
export function outlineOf(f: Input): Outline | undefined {
  const g = f.geometry;
  const type = f.properties?.["@type"];
  const id = f.properties?.["@id"];
  if (!g || type !== "relation" || typeof id !== "number") return undefined;
  const polygons =
    g.type === "Polygon"
      ? [g.coordinates as Position[][]]
      : g.type === "MultiPolygon"
        ? (g.coordinates as Position[][][])
        : [];
  const rings = polygons.flat().filter((r) => r.length >= 4);
  if (!rings.length) return undefined;
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings)
    for (const [x = 0, y = 0] of ring) {
      w = Math.min(w, x);
      e = Math.max(e, x);
      s = Math.min(s, y);
      n = Math.max(n, y);
    }
  return {
    type: "Feature",
    geometry: { type: "MultiLineString", coordinates: rings },
    properties: { osm: `r${id}` },
    tippecanoe: { minzoom: minZoom(w, s, e, n) },
  };
}

if (import.meta.main) {
  let count = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    // GeoJSONSeq may start records with the RS character (RFC 8142)
    const text = line.startsWith(String.fromCharCode(0x1e)) ? line.slice(1) : line;
    const outline = outlineOf(JSON.parse(text) as Input);
    if (!outline) continue;
    count++;
    process.stdout.write(`${JSON.stringify(outline)}\n`);
  }
  console.error(`${count} outlines`);
}

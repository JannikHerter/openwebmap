import type { ExpressionSpecification } from "maplibre-gl";
import type { Place } from "../search/photon.ts";
import { withPart } from "./poiFilter.ts";

// Simple Indoor Tagging: -2-1 spans four floors, -2--1 only two. Keep names and
// implausible ranges literal. Bound expansion even for a malformed tag in a tile.
const RANGE = /^(-?\d{1,3}(?:\.\d+)?)-(-?\d{1,3}(?:\.\d+)?)$/;

function expandLevel(part: string): string[] {
  const match = RANGE.exec(part);
  if (!match) return [part];
  const [, start = "", end = ""] = match;
  const from = Number(start);
  const to = Number(end);
  if (from >= to || to - from > 250) return [part];
  // Include explicit landings, without guessing a spacing for intermediate ones.
  const levels = [start];
  for (let i = Math.floor(from) + 1; i < to; i++) levels.push(String(i));
  levels.push(end);
  return levels;
}

/** The floors of a single OSM level tag, including lists mixed with ranges. */
export function levelParts(value: string): string[] {
  return value.split(";").flatMap((part) => expandLevel(part.trim()));
}

/** The single levels in view, lowest first. */
export function levelsOf(values: string[]): string[] {
  const all = new Set(values.flatMap(levelParts));
  all.delete("");
  return [...all].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
}

/**
 * The ground floor, or the one nearest it (-1 under a street, 1 over an arcade). Named
 * levels ("UG") only when there is no other.
 */
export function nearestGround(levels: string[]): string | undefined {
  let best: string | undefined;
  for (const l of levels) {
    const n = Math.abs(Number(l));
    if (Number.isFinite(n) && (best === undefined || n < Math.abs(Number(best)))) best = l;
  }
  return best ?? levels[0];
}

/** Whether an OSM `level` value includes `level`. */
export function isOnLevel(value: string, level: string): boolean {
  return levelParts(value).includes(level);
}

/** Match the original tags in the tile. The same floor can occur in several lists and ranges. */
export function onLevel(level: string, values: string[]): ExpressionSpecification {
  const tags = values.filter((v) => v !== level && isOnLevel(v, level)).sort();
  return ["in", ["to-string", ["get", "level"]], ["literal", [level, ...tags]]];
}

type Box = [[number, number], [number, number]];

/** The parts of the box that `cover` leaves: the strips above, below and beside it. */
function around(box: Box, cover: DOMRectReadOnly): Box[] {
  const [[x0, y0], [x1, y1]] = box;
  const left = Math.max(x0, cover.left);
  const top = Math.max(y0, cover.top);
  const right = Math.min(x1, cover.right);
  const bottom = Math.min(y1, cover.bottom);
  if (right <= left || bottom <= top) return [box];
  const parts: Box[] = [
    [
      [x0, y0],
      [x1, top],
    ],
    [
      [x0, bottom],
      [x1, y1],
    ],
    [
      [x0, top],
      [left, bottom],
    ],
    [
      [right, top],
      [x1, bottom],
    ],
  ];
  return parts.filter(([[a0, b0], [a1, b1]]) => a1 > a0 && b1 > b0);
}

/**
 * The map without the UI over it (sidebar or sheet, a search bar fixed at the top), as boxes
 * in pixels for queryRenderedFeatures.
 */
export function freeBoxes(width: number, height: number, covers: DOMRectReadOnly[]): Box[] {
  const whole: Box = [
    [0, 0],
    [width, height],
  ];
  return covers.reduce<Box[]>((boxes, cover) => boxes.flatMap((b) => around(b, cover)), [whole]);
}

/** A room more than about 2 km from the point, by a corner of it (degrees at our latitudes). */
export function farFrom(geometry: GeoJSON.Geometry, lng: number, lat: number): boolean {
  const corner =
    geometry.type === "Polygon"
      ? geometry.coordinates[0]?.[0]
      : geometry.type === "MultiPolygon"
        ? geometry.coordinates[0]?.[0]?.[0]
        : undefined;
  if (!corner) return false;
  const [x = lng, y = lat] = corner;
  return Math.abs(x - lng) > 0.03 || Math.abs(y - lat) > 0.02;
}

/** A feature of the indoor tiles, as `querySourceFeatures` gives it. */
export interface IndoorFeature {
  level: string;
  indoor?: string;
  name?: string;
  geometry: GeoJSON.Geometry;
}

type Polygons = GeoJSON.Position[][][];

/** Per name, `within` the rooms of that name: POIs of that name in one of them. */
function inRooms(rooms: Map<string, Polygons>): ExpressionSpecification {
  const cases = [...rooms.keys()]
    .sort()
    .flatMap((name) => [
      name,
      ["within", { type: "MultiPolygon", coordinates: rooms.get(name) ?? [] }],
    ]);
  return ["match", ["get", "name"], ...cases, false] as unknown as ExpressionSpecification;
}

/**
 * The basemap POIs of shops and the like mapped as rooms on another floor than `shown`
 * (the basemap has no `level`): those in a room of their name there, and not also in one of
 * their name on the shown floor. Rooms without a floor are left out. Undefined when nothing
 * is to be hidden.
 */
export function otherFloorPois(
  features: IndoorFeature[],
  shown: string,
): ExpressionSpecification | undefined {
  const here = new Map<string, Polygons>();
  const elsewhere = new Map<string, Polygons>();
  for (const f of features) {
    // rooms only: a station's area below the street has the name of the stops above it
    if (!f.name || f.indoor !== "room" || !f.level.trim()) continue;
    if (f.geometry.type !== "Polygon" && f.geometry.type !== "MultiPolygon") continue;
    const polygons =
      f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    const rooms = isOnLevel(f.level, shown) ? here : elsewhere;
    rooms.set(f.name, [...(rooms.get(f.name) ?? []), ...polygons]);
  }
  if (!elsewhere.size) return undefined;
  const hidden = inRooms(elsewhere);
  return here.size ? ["all", hidden, ["!", inRooms(here)]] : hidden;
}

/**
 * A directory floor belongs to an exact OSM object. Use the room test only for
 * other objects, even when two branches share a name and a position.
 */
export function directoryPois(
  places: Place[],
  shown: string,
  extra: boolean,
  rooms?: ExpressionSpecification,
): ExpressionSpecification | undefined {
  if (!Number.isFinite(Number(shown))) return rooms;
  const hidden = new Map<number, boolean>();
  for (const { osm, tags } of places) {
    const level = tags?.level;
    if (!osm || !level) continue;
    const levels = levelsOf([level]).map(Number);
    if (!levels.length || !levels.every(Number.isFinite)) continue;
    // Protomaps FeatureId.create uses the high bits. scripts/data/extra-pois.ts uses the last digit.
    const type = { node: 1, way: 2, relation: 3 }[osm.type];
    const id = extra ? osm.id * 10 + type : type * 2 ** 44 + osm.id;
    // Several categories of the same object: keep it if any row includes this floor.
    hidden.set(id, hidden.get(id) !== false && !levels.includes(Number(shown)));
  }
  if (!hidden.size) return rooms;
  return ["match", ["id"], ...[...hidden].flat(), rooms ?? false] as ExpressionSpecification;
}

/**
 * The POI layer's filter with `hidden` (otherFloorPois) left out, instead of what we left out
 * before; the style's filter alone without it.
 */
export function withFloorPois(filter: unknown, hidden: ExpressionSpecification | undefined) {
  return withPart(filter, "indoor-floor", hidden && ["!", hidden]);
}

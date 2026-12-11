import type { ExpressionSpecification } from "maplibre-gl";

/** OSM `level` values ("0", "-1;0", "1") → the single levels, lowest first. */
export function levelsOf(values: string[]): string[] {
  const all = new Set<string>();
  for (const v of values) for (const part of v.split(";")) if (part.trim()) all.add(part.trim());
  return [...all].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
}

/**
 * The ground floor, or the one nearest it (-1 under a street, 1 over an arcade). Levels that
 * aren't a number ("-3-2", "UG") only when there is no other.
 */
export function nearestGround(levels: string[]): string | undefined {
  let best: string | undefined;
  for (const l of levels) {
    const n = Math.abs(Number(l));
    if (Number.isFinite(n) && (best === undefined || n < Math.abs(Number(best)))) best = l;
  }
  return best ?? levels[0];
}

/** Whether an OSM `level` value ("0", "-1;0") includes `level`. */
export function isOnLevel(value: string, level: string): boolean {
  return value.split(";").some((part) => part.trim() === level);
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

/** Marks the POI filter as ours (a constant true): the filter before is the one inside. */
const MARK: ExpressionSpecification = ["to-boolean", "owm:indoor-floor"];

const isOurs = (filter: unknown): filter is unknown[] =>
  Array.isArray(filter) &&
  filter[0] === "all" &&
  JSON.stringify(filter[filter.length - 1]) === JSON.stringify(MARK);

/** The filter without what we added to it, also where another part (CategoryPanel) wrapped it. */
function withoutOurs(filter: unknown): unknown {
  if (isOurs(filter)) return withoutOurs(filter[1]);
  return Array.isArray(filter) ? filter.map(withoutOurs) : filter;
}

/**
 * The POI layer's filter with `hidden` (otherFloorPois) left out, instead of what we left out
 * before; the style's filter alone without it.
 */
export function withFloorPois(filter: unknown, hidden: ExpressionSpecification | undefined) {
  const base = withoutOurs(filter);
  return hidden ? ["all", base ?? true, ["!", hidden], MARK] : base;
}

type LevelListener = (level: string) => void;
const levelListeners = new Set<LevelListener>();

/** Shows this level in the indoor layer's floor picker ("At this place" → floor plan). */
export function requestIndoorLevel(level: string): void {
  for (const listener of levelListeners) listener(level);
}

export function onIndoorLevelRequest(listener: LevelListener): () => void {
  levelListeners.add(listener);
  return () => levelListeners.delete(listener);
}

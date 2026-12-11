import type { ExpressionSpecification } from "maplibre-gl";

/** OSM `level` values ("0", "-1;0", "1") → the single levels, lowest first. */
export function levelsOf(values: string[]): string[] {
  const all = new Set<string>();
  for (const v of values) for (const part of v.split(";")) if (part.trim()) all.add(part.trim());
  return [...all].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
}

/** The ground floor, or the one nearest it (-1 under a street, 1 over an arcade). */
export function nearestGround(levels: string[]): string | undefined {
  let best: string | undefined;
  for (const l of levels)
    if (best === undefined || Math.abs(Number(l)) < Math.abs(Number(best))) best = l;
  return best;
}

/** Whether an OSM `level` value ("0", "-1;0") includes `level`. */
export function isOnLevel(value: string, level: string): boolean {
  return value.split(";").some((part) => part.trim() === level);
}

/** A feature of the indoor tiles, as `querySourceFeatures` gives it. */
export interface IndoorFeature {
  level: string;
  indoor?: string;
  name?: string;
  geometry: GeoJSON.Geometry;
}

/**
 * The basemap POIs of shops and the like mapped as rooms on another floor than `shown`
 * (the basemap has no `level`): those with a room's name that lie in that room. A name that
 * also has a room on the shown floor stays. Undefined when nothing is to be hidden.
 */
export function otherFloorPois(
  features: IndoorFeature[],
  shown: string,
): ExpressionSpecification | undefined {
  const here = new Set<string>();
  const rooms = new Map<string, GeoJSON.Position[][][]>();
  for (const f of features) {
    // rooms only: a station's area below the street has the name of the stops above it
    if (!f.name || f.indoor !== "room") continue;
    if (f.geometry.type !== "Polygon" && f.geometry.type !== "MultiPolygon") continue;
    if (isOnLevel(f.level, shown)) {
      here.add(f.name);
      continue;
    }
    const polygons =
      f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    rooms.set(f.name, [...(rooms.get(f.name) ?? []), ...polygons]);
  }
  for (const name of here) rooms.delete(name);
  if (!rooms.size) return undefined;
  const area: GeoJSON.MultiPolygon = {
    type: "MultiPolygon",
    coordinates: [...rooms.values()].flat(),
  };
  return [
    "all",
    ["in", ["get", "name"], ["literal", [...rooms.keys()].sort()]],
    ["within", area],
  ] as ExpressionSpecification;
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

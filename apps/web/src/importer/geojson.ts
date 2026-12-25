import type { LngLat } from "../lib/geo.ts";
import { cleanName } from "../place/lists.ts";
import type { SavedPlace } from "../place/saved.ts";
import { googleFeature, isGoogleFeature, labelledItem } from "./google.ts";
import {
  type Contents,
  fromOwnProps,
  type ImportItem,
  makeItem,
  noteFrom,
  toSaved,
  validLngLat,
} from "./item.ts";
import { type Line, LineReader, type Shape } from "./shapes.ts";

type Json = Record<string, unknown>;

/**
 * A GeoJSON file: our own (`toGeoJSON`), Google's starred places, or another app's. `labelled`:
 * Google's "My labelled places", whose names are the user's labels. Its lines and areas are the
 * drawing.
 */
export function readGeoJson(json: string, labelled = false): Contents {
  const data = JSON.parse(json) as Json;
  const features =
    data?.type === "FeatureCollection"
      ? data.features
      : [data?.type === "Feature" ? data : { type: "Feature", geometry: data }];
  const items: ImportItem[] = [];
  const drawing: Shape[] = [];
  let shapes = false;
  for (const feature of list(features)) {
    if (feature?.type !== "Feature") continue;
    const props = (feature.properties ?? {}) as Json;
    const string = (key: string) => (typeof props[key] === "string" ? props[key] : "");
    const name = string("name") || string("title");
    const { points, lines, areas, others } = readGeometry(feature.geometry);
    if (others) shapes = true;
    if (lines.length || areas.length) drawing.push({ name: cleanName(name, 200), lines, areas });
    // (without any geometry: a place of Google's whose position is not in the file)
    for (const lngLat of points.length || others ? points : [undefined]) {
      const item = isGoogleFeature(props)
        ? googleFeature(props, lngLat)
        : labelled
          ? labelledItem(string("name"), string("address"), lngLat)
          : makeItem({
              name,
              lngLat,
              address: string("address"),
              note: noteFrom(string("note") || string("description")),
              extra: fromOwnProps(props),
            });
      if (item) items.push(item);
    }
  }
  return { items, shapes, drawing };
}

const list = (value: unknown): Json[] => (Array.isArray(value) ? value : []);

/** Collections in collections: more than any program writes. */
const MAX_NESTING = 10;

interface Geometry {
  /** (one that is no position is kept: its place may still have a name) */
  points: Array<LngLat | undefined>;
  lines: Line[];
  areas: LngLat[][][];
  /** It has lines or areas, if only broken ones. */
  others: boolean;
}

function readGeometry(geometry: unknown): Geometry {
  const found: Geometry = { points: [], lines: [], areas: [], others: false };
  const position = (p: unknown) => (Array.isArray(p) ? validLngLat(p[0], p[1]) : undefined);
  const line = (points: unknown): Line | undefined => {
    const reader = new LineReader();
    for (const p of list(points) as unknown[])
      reader.add(position(p), Array.isArray(p) && typeof p[2] === "number" ? p[2] : undefined);
    return reader.done();
  };
  const addLine = (points: unknown) => {
    found.others = true;
    const read = line(points);
    if (read) found.lines.push(read);
  };
  const addArea = (rings: unknown) => {
    found.others = true;
    const read = list(rings).map((ring) => line(ring)?.points ?? []);
    // (a broken hole is left out, without an outline there is no area)
    if ((read[0]?.length ?? 0) > 2) found.areas.push(read.filter((ring) => ring.length > 2));
  };
  const visit = (value: unknown, depth: number) => {
    const { type, coordinates, geometries } = (value ?? {}) as Json;
    if (type === "Point") found.points.push(position(coordinates));
    else if (type === "MultiPoint") {
      for (const p of list(coordinates)) {
        const at = position(p);
        if (at) found.points.push(at);
      }
    } else if (type === "GeometryCollection") {
      if (depth < MAX_NESTING) for (const inner of list(geometries)) visit(inner, depth + 1);
    } else if (type === "LineString") addLine(coordinates);
    else if (type === "MultiLineString") list(coordinates).forEach(addLine);
    else if (type === "Polygon") addArea(coordinates);
    else if (type === "MultiPolygon") list(coordinates).forEach(addArea);
  };
  visit(geometry, 0);
  return found;
}

/** The places of a file that we wrote ourselves; none for anything broken. */
export function parsePlaces(json: string): SavedPlace[] {
  try {
    return toSaved(readGeoJson(json).items);
  } catch {
    return [];
  }
}

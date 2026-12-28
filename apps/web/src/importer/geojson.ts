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

type Json = Record<string, unknown>;

/**
 * A GeoJSON file: our own (`toGeoJSON`), Google's starred places, or another app's. `labelled`:
 * Google's "My labelled places", whose names are the user's labels.
 */
export function readGeoJson(json: string, labelled = false): Contents {
  const data = JSON.parse(json) as Json;
  const features = data?.type === "FeatureCollection" ? data.features : [data];
  const items: ImportItem[] = [];
  let shapes = false;
  for (const feature of Array.isArray(features) ? features : []) {
    if (feature?.type !== "Feature") continue;
    const geometry = feature.geometry as { type?: unknown; coordinates?: unknown } | null;
    const props = (feature.properties ?? {}) as Json;
    const point = geometry?.type === "Point" && Array.isArray(geometry.coordinates);
    if (geometry && !point) {
      shapes = true;
      continue;
    }
    const [lon, lat] = point ? (geometry.coordinates as unknown[]) : [];
    const lngLat = validLngLat(lon, lat);
    const string = (key: string) => (typeof props[key] === "string" ? props[key] : "");
    const item = isGoogleFeature(props)
      ? googleFeature(props, lngLat)
      : labelled
        ? labelledItem(string("name"), string("address"), lngLat)
        : makeItem({
            name: string("name") || string("title"),
            lngLat,
            address: string("address"),
            note: noteFrom(string("note") || string("description")),
            extra: fromOwnProps(props),
          });
    if (item) items.push(item);
  }
  return { items, shapes };
}

/** The places of a file that we wrote ourselves; none for anything broken. */
export function parsePlaces(json: string): SavedPlace[] {
  try {
    return toSaved(readGeoJson(json).items);
  } catch {
    return [];
  }
}

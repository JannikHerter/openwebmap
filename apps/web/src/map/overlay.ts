import type { Feature, FeatureCollection } from "geojson";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";

/**
 * Put an overlay on the map or clear it. An empty GeoJSON source still sends a job to a
 * worker for every tile while any of its layers is visible. These layers always appear
 * together, so check the first one before changing their visibility or clearing again.
 */
export function updateOverlay(
  map: MapLibreMap,
  id: string,
  layers: readonly [string, ...string[]],
  data: Feature | FeatureCollection,
) {
  const source = map.getSource<GeoJSONSource>(id);
  if (!source) return;
  const visible = map.getLayoutProperty(layers[0], "visibility") !== "none";
  const show = data.type === "Feature" || data.features.length > 0;
  if (show || visible) source.setData(data);
  if (show === visible) return;
  for (const layer of layers) map.setLayoutProperty(layer, "visibility", show ? "visible" : "none");
}

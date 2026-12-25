import type { Map as MapLibreMap } from "maplibre-gl";

export const FILE_LINE = "owm-file-line";
export const FILE_POINTS = "owm-file-points";

/** The file's track or place at a spot of the map: its number in the file (FileLayer.tsx). */
export function fileAt(
  map: MapLibreMap,
  at: { x: number; y: number },
): { shape?: number; item?: number } | undefined {
  if (!map.getLayer(FILE_LINE)) return undefined;
  const r = 6;
  // (its places first: they lie on its track)
  for (const layer of [FILE_POINTS, FILE_LINE]) {
    const [hit] = map.queryRenderedFeatures(
      [
        [at.x - r, at.y - r],
        [at.x + r, at.y + r],
      ],
      { layers: [layer] },
    );
    if (hit) return hit.properties as { shape?: number; item?: number };
  }
  return undefined;
}

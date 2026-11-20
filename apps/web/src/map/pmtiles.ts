import { PMTiles, Protocol } from "pmtiles";

/**
 * The one PMTiles protocol of the app. Archives added here are shared with MapLibre's
 * `pmtiles://` sources (same URL = same instance, same header/directory cache).
 */
export const pmtilesProtocol = new Protocol();

export function pmtilesArchive(url: string): PMTiles {
  const existing = pmtilesProtocol.get(url);
  if (existing) return existing;
  const archive = new PMTiles(url);
  pmtilesProtocol.add(archive);
  return archive;
}

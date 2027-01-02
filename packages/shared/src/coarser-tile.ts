/**
 * What our map archives (PMTiles) have in place of a tile that was left out on purpose, to save disk
 * where the map is only for looking around: "enlarge the coarser tile here" (docs/map-style.md
 * #tiles-left-out). A place without any entry, such as the open sea, is empty as before.
 *
 * It must not be readable as a vector tile (its first byte is no valid field) or as an image:
 * MapLibre Native, also in the Android apps released before this, then keeps the coarser tile by itself.
 */
export const COARSER_TILE: Uint8Array<ArrayBuffer> = new TextEncoder().encode("owm:coarser");

export function isCoarserTile(tile: Uint8Array): boolean {
  return tile.length === COARSER_TILE.length && COARSER_TILE.every((byte, i) => byte === tile[i]);
}

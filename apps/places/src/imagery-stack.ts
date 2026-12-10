import sharp from "sharp";
import { TILE_SIZE } from "./imagery.ts";

// libvips' operation cache would keep decoded tiles in memory; each stack is made once
sharp.cache(false);

/**
 * Lays the tiles of a border tile over each other, the first on top, on white (what the
 * publishers show where they have no photos). JPEG, like the tiles away from borders.
 */
export function stackTiles(tiles: Buffer[]): Promise<Buffer> {
  return sharp({
    create: { width: TILE_SIZE, height: TILE_SIZE, channels: 3, background: "#ffffff" },
  })
    .composite(tiles.toReversed().map((input) => ({ input })))
    .jpeg({ quality: 85 })
    .toBuffer();
}

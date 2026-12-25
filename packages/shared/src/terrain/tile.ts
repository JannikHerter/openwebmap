import { decodeWebpLossless, webpSize } from "./webp-lossless.ts";

/*
 * Heights in one tile of the terrain archive (Mapterhorn: Terrarium-encoded lossless WebP), for the
 * services (height.ts, which reads the archive from the disk) and the web app (over HTTP).
 */

/** Where a position is in the tile pyramid, in tiles: 3.5 is the middle of the fourth. */
export function tilePosition(lon: number, lat: number, zoom: number): { x: number; y: number } {
  const n = 2 ** zoom;
  const rad = (lat * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n,
  };
}

/**
 * A tile, decoded down to the row a lookup needs (~10 ms CPU for a whole 512 px tile), further
 * down at least twice as far as before (a line's points walk down a tile row by row: decoding it
 * again for each would cost a whole tile per point).
 */
export class TerrainTile {
  private readonly bytes: Uint8Array;
  private readonly width: number;
  private readonly height: number;
  /** Heights of the first `rows` rows. */
  private rows = 0;
  private heights = new Float32Array(0);

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    const { width, height } = webpSize(bytes);
    this.width = width;
    this.height = height;
  }

  private decode(rows: number): void {
    const img = decodeWebpLossless(this.bytes, rows);
    const heights = new Float32Array(img.argb.length);
    // Terrarium: (R × 256 + G + B / 256) − 32768
    img.argb.forEach((p, i) => {
      heights[i] = ((p >>> 16) & 0xff) * 256 + ((p >>> 8) & 0xff) + (p & 0xff) / 256 - 32768;
    });
    this.rows = img.rows;
    this.heights = heights;
  }

  /**
   * The height in metres at a place in the tile (0 to 1, from the top left), between the four
   * pixel centres around it. At the tile's edge the last pixel is used: half a pixel, ~6 m.
   */
  at(x: number, y: number): number {
    const { width, height } = this;
    // pixel centres sit at (i + 0.5) / size
    const u = Math.min(width - 1, Math.max(0, x * width - 0.5));
    const v = Math.min(height - 1, Math.max(0, y * height - 0.5));
    const i = Math.max(0, Math.min(width - 2, Math.floor(u)));
    const j = Math.max(0, Math.min(height - 2, Math.floor(v)));
    if (this.rows < j + 2) this.decode(Math.max(j + 2, 2 * this.rows));
    const du = u - i;
    const dv = v - j;
    const h = (col: number, row: number) => this.heights[row * width + col] ?? 0;
    return (
      h(i, j) * (1 - du) * (1 - dv) +
      h(i + 1, j) * du * (1 - dv) +
      h(i, j + 1) * (1 - du) * dv +
      h(i + 1, j + 1) * du * dv
    );
  }
}

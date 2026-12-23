/**
 * Where the radar's images are: DWD's frame, and the wider one around it.
 */

export type Bounds = [west: number, south: number, east: number, north: number];

/** An image over `bounds` in Web Mercator. */
export interface Area {
  width: number;
  height: number;
  bounds: Bounds;
}

/** Mercator northing of a latitude, in degrees (as wide as a degree of longitude). */
export const mercator = (lat: number) =>
  (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
export const latitude = (y: number) =>
  (2 * Math.atan(Math.exp((y * Math.PI) / 180)) - Math.PI / 2) * (180 / Math.PI);

/** What DWD's composite covers, whatever region the map has. */
const DWD_BOUNDS: Bounds = [1.5, 45.5, 18.5, 56];
/** ~1 km per pixel: the composite's own resolution. */
const DWD_WIDTH = 1200;
export const DWD_AREA: Area = {
  width: DWD_WIDTH,
  height: Math.round(
    (DWD_WIDTH * (mercator(DWD_BOUNDS[3]) - mercator(DWD_BOUNDS[1]))) /
      (DWD_BOUNDS[2] - DWD_BOUNDS[0]),
  ),
  bounds: DWD_BOUNDS,
};

/** Where OPERA's radars measure (Iceland to the Baltic states, Lampedusa to the North Cape). */
const OPERA_BOUNDS: Bounds = [-30, 32, 45, 73];
/** Two of DWD's pixels: OPERA's cells are 2 km. */
const FINEST = DWD_WIDTH / 2;
/** A phone holds an image as 4 bytes a pixel: at most 16 MB. */
const MAX_SIDE = 2048;

/** The image around DWD's, and the pixels of it that DWD's image covers (left out). */
export interface AroundArea extends Area {
  hole: { x0: number; y0: number; x1: number; y1: number };
}

/**
 * MapLibre (web and Android) moves an image's corners to the grid of a map tile about as big as
 * the image, 8192 steps wide: these are the steps in degrees for DWD's image (a tile of zoom 4)
 * and for one of half of Europe or all of it (zoom 2). Unless both images' edges are on them,
 * the two are up to half a kilometre apart, or over each other: a line along the border.
 */
const DWD_STEP = 360 / 2 ** 4 / 8192;
const AROUND_STEP = 360 / 2 ** 2 / 8192;
const snap = (v: number, step: number) => Math.round(v / step) * step;

/**
 * One side of the image: `inside` pixels from `a` to `b` (DWD's image) with `before` and `after`
 * around them, about as far as `from` and `to`, so that both ends are on AROUND_STEP.
 */
function fit(a: number, b: number, from: number, to: number) {
  const most = Math.min(FINEST, Math.floor((MAX_SIDE * (b - a)) / (to - from)));
  let best = { off: Number.POSITIVE_INFINITY, before: 0, inside: most, after: 0 };
  // (a few pixels more or fewer: one of the combinations ends within metres of the steps)
  for (let inside = most; inside > most - 24; inside--) {
    const px = (b - a) / inside;
    const end = (at: number, away: number, wanted: number) => {
      let found = { off: 0, n: 0 };
      const n = Math.floor(wanted / px);
      for (let k = n; k > 0 && k > n - 12; k--) {
        const v = at + away * k * px;
        const off = Math.abs(v - snap(v, AROUND_STEP));
        if (k === n || off < found.off) found = { off, n: k };
      }
      return found;
    };
    const [before, after] = [end(a, -1, a - from), end(b, 1, to - b)];
    const off = Math.max(before.off, after.off);
    if (off < best.off) best = { off, before: before.n, inside, after: after.n };
  }
  const px = (b - a) / best.inside;
  return {
    ...best,
    size: best.before + best.inside + best.after,
    start: snap(a - best.before * px, AROUND_STEP),
    end: snap(b + best.after * px, AROUND_STEP),
  };
}

/**
 * The image around DWD's for a map of `region`: as far around it as it is wide and high (what a
 * phone's map shows beyond it, web config.ts PHONE_CAMERA_BOUNDS), where OPERA measures.
 * Undefined when DWD's covers all of that.
 */
export function aroundArea(region: {
  west: number;
  south: number;
  east: number;
  north: number;
}): AroundArea | undefined {
  const [w, h] = [region.east - region.west, region.north - region.south];
  const [dw, ds, de, dn] = DWD_BOUNDS;
  const west = Math.min(dw, Math.max(OPERA_BOUNDS[0], region.west - w));
  const south = Math.min(ds, Math.max(OPERA_BOUNDS[1], region.south - h));
  const east = Math.max(de, Math.min(OPERA_BOUNDS[2], region.east + w));
  const north = Math.max(dn, Math.min(OPERA_BOUNDS[3], region.north + h));
  if (west === dw && south === ds && east === de && north === dn) return undefined;
  const x = fit(snap(dw, DWD_STEP), snap(de, DWD_STEP), west, east);
  // (from the north down)
  const down = (lat: number) => -mercator(lat);
  const y = fit(snap(down(dn), DWD_STEP), snap(down(ds), DWD_STEP), down(north), down(south));
  return {
    width: x.size,
    height: y.size,
    bounds: [x.start, latitude(-y.end), x.end, latitude(-y.start)],
    hole: { x0: x.before, y0: y.before, x1: x.before + x.inside, y1: y.before + y.inside },
  };
}

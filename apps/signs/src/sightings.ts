import type { Position } from "@openwebmap/shared";

/** A street photo with the signs somebody's detector boxed in it (Panoramax publishes both). */
export interface Photo {
  id: string;
  /** The drive or walk it belongs to: photos of one run share their position error. */
  run: string;
  /** Who took it and its licence: "geonerd97 (CC BY-SA 4.0)". */
  credit: string;
  lngLat: Position;
  /** ISO date and time. */
  takenAt: string;
  /** Where the middle of the photo looks, in degrees clockwise from north. */
  azimuth: number;
  /** Horizontal field of view in degrees; 360 = the whole sphere (equirectangular). */
  fieldOfView: number;
  width: number;
  height: number;
  signs: PhotoSign[];
}

export interface PhotoSign {
  /** OSM `traffic_sign` value: `FR:B14[30]`, `NL:A01ZB[30]`, with sub-signs after `;`. */
  code: string;
  /** left, top, right, bottom in pixels of the full photo. */
  box: [number, number, number, number];
}

/** One sign in one photo as a line of sight. Angles in radians. */
export interface Sighting {
  photo: string;
  run: string;
  credit: string;
  takenAt: string;
  lngLat: Position;
  code: string;
  box: PhotoSign["box"];
  /** Width and height of the full photo, which the box is measured in. */
  size: [number, number];
  /** Clockwise from north. */
  bearing: number;
  /** Apparent width and height. */
  width: number;
  height: number;
  /** A roadworks sign hangs right above it: its limit is gone when the works are. */
  roadworks: boolean;
}

const RAD = Math.PI / 180;
/** Men at work. */
const ROADWORKS = /^(FR:AK5|NL:J16|BE:A31|DE:123)\b/;
/** In heights of the lower sign: how far the upper one may end above its top, or reach into it. */
const GAP = 0.8;
const OVERLAP = 0.4;

/** Whether two boxes are signs on one post, `upper` right above `lower`. */
function rightAbove(upper: PhotoSign["box"], lower: PhotoSign["box"]): boolean {
  const height = lower[3] - lower[1];
  const gap = lower[1] - upper[3];
  const shared = Math.min(upper[2], lower[2]) - Math.max(upper[0], lower[0]);
  const narrower = Math.min(upper[2] - upper[0], lower[2] - lower[0]);
  return gap < GAP * height && gap > -OVERLAP * height && shared > narrower / 2;
}

/** The lines of sight of a photo's signs; none if the photo doesn't say where it looked. */
export function sightings(photo: Photo): Sighting[] {
  const { azimuth, fieldOfView, width: w } = photo;
  if (![azimuth, fieldOfView, w, photo.height].every(Number.isFinite)) return [];
  if (fieldOfView <= 0 || w <= 0 || (fieldOfView >= 170 && fieldOfView !== 360)) return [];
  const out: Sighting[] = [];
  const works = photo.signs.filter((s) => ROADWORKS.test(s.code));
  for (const { code, box } of photo.signs) {
    const x = (box[0] + box[2]) / 2;
    const dx = box[2] - box[0];
    const dy = box[3] - box[1];
    if (!(dx > 0 && dy > 0)) continue;
    let side: number;
    let width: number;
    let height: number;
    if (fieldOfView === 360) {
      const perPixel = (2 * Math.PI) / w;
      side = (x - w / 2) * perPixel;
      width = dx * perPixel;
      height = dy * perPixel;
    } else {
      // a flat photo: things at the edge look bigger than they are
      const focal = w / 2 / Math.tan((fieldOfView * RAD) / 2);
      side = Math.atan((x - w / 2) / focal);
      width = (dx / focal) * Math.cos(side) ** 2;
      height = (dy / focal) * Math.cos(side);
    }
    out.push({
      photo: photo.id,
      run: photo.run,
      credit: photo.credit,
      takenAt: photo.takenAt,
      lngLat: photo.lngLat,
      code,
      box,
      size: [w, photo.height],
      bearing: azimuth * RAD + side,
      width,
      height,
      roadworks: works.some((w) => rightAbove(w.box, box)),
    });
  }
  return out;
}

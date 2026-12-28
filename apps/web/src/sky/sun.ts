import { DIRECTIONS, type Kinds, type SkyTable } from "./sky.ts";

const RAD = Math.PI / 180;

/**
 * Where the sun stands, in degrees: `azimuth` clockwise from north, `height` above the horizon.
 * The short formulas of the Astronomical Almanac, good to about 0.01° until 2050. The air lifts
 * a low sun by up to half a degree, which nothing here is precise enough to see.
 */
export function sunAt(time: number, [lon, lat]: readonly [number, number]) {
  const days = time / 86_400_000 - 10_957.5; // since noon of 1 January 2000
  const g = (357.529 + 0.98560028 * days) * RAD;
  const q = 280.459 + 0.98564736 * days;
  const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const tilt = 23.439 * RAD;
  const rightAscension = Math.atan2(Math.cos(tilt) * Math.sin(l), Math.cos(l));
  const declination = Math.asin(Math.sin(tilt) * Math.sin(l));
  const siderealHours = 18.697374558 + 24.06570982441908 * days;
  const hourAngle = (siderealHours * 15 + lon) * RAD - rightAscension;
  const phi = lat * RAD;
  const height = Math.asin(
    Math.sin(phi) * Math.sin(declination) +
      Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle),
  );
  const azimuth = Math.atan2(
    -Math.sin(hourAngle),
    Math.tan(declination) * Math.cos(phi) - Math.sin(phi) * Math.cos(hourAngle),
  );
  return { azimuth: (azimuth / RAD + 360) % 360, height: height / RAD };
}

/** For each kind, whether it hides the sun. */
export interface Hidden {
  solid: boolean[];
  trees: boolean[];
}

/**
 * Which kinds hide the sun at a time; undefined while the sun is down. Behind something solid is
 * shade, behind a tree some light comes through, the rest is in the sun if no cloud is in the way.
 * One answer for a whole view: across a few kilometres the sun stands in the same place.
 */
export function hiddenAt(
  sky: SkyTable,
  time: number,
  place: readonly [number, number],
): Hidden | undefined {
  const { azimuth, height } = sunAt(time, place);
  if (height <= 0) return undefined;
  const step = azimuth / (360 / DIRECTIONS);
  const from = Math.floor(step) % DIRECTIONS;
  const to = (from + 1) % DIRECTIONS;
  const part = step - Math.floor(step);
  const hides = (kinds: Kinds) =>
    Array.from({ length: kinds.length / DIRECTIONS }, (_, kind) => {
      const first = kind * DIRECTIONS;
      const reach =
        (kinds[first + from] as number) * (1 - part) + (kinds[first + to] as number) * part;
      return reach >= height;
    });
  return { solid: hides(sky.solid), trees: hides(sky.trees) };
}

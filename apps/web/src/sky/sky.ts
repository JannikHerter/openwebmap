/*
 * Sun and shade on a street, without a server: for every ~10 m the tiles say which of about a
 * thousand kinds of houses and hills stand around it (`c`), and which kind of the same with trees
 * (`t`). `/tiles/sky.json` says how high each kind reaches in 16 directions, and where the sun
 * stands is arithmetic (docs/data-sources/street-sky.md).
 */

export const SKY_PATH = "/tiles/sky.json";
export const SKY_TILES = "/tiles/sky.pmtiles";
/** The tiles' only zoom: further out, a street is too thin to tell its two sides apart. */
export const SKY_ZOOM = 14;

const DIRECTIONS = 16;

/** Height above the horizon in degrees: `DIRECTIONS` numbers, clockwise from north, per kind. */
type Kinds = Float32Array;

export interface SkyTable {
  /** Houses, walls, hills. */
  solid: Kinds;
  /** The same with trees: at least as high. */
  trees: Kinds;
  /** West, south, east, north of the area with data. */
  bounds: readonly [number, number, number, number];
  /** Whose height model it is, with its licence. */
  credit: string;
}

/** One table of the file: two directions share a byte, the first one in its upper half. */
function parseKinds(packed: unknown, levels: number[]): Kinds | undefined {
  if (typeof packed !== "string") return undefined;
  let bytes: string;
  try {
    bytes = atob(packed);
  } catch {
    return undefined;
  }
  if (!bytes.length || (bytes.length * 2) % DIRECTIONS) return undefined;
  return Float32Array.from({ length: bytes.length * 2 }, (_, i) => {
    const byte = bytes.charCodeAt(i >> 1);
    return levels[i % 2 ? byte & 15 : byte >> 4] as number;
  });
}

/** The file's content, if it makes sense: a file of a later format is no data, not wrong data. */
export function parseSky(json: unknown): SkyTable | undefined {
  if (typeof json !== "object" || json === null) return undefined;
  const { version, levels, bounds, credit, ...tables } = json as Record<string, unknown>;
  if (version !== 1 || typeof credit !== "string") return undefined;
  if (!Array.isArray(levels) || levels.length !== 16) return undefined;
  if (!levels.every((l) => typeof l === "number" && l >= 0 && l <= 90)) return undefined;
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite))
    return undefined;
  const solid = parseKinds(tables.solid, levels);
  const trees = parseKinds(tables.trees, levels);
  if (!solid || !trees) return undefined;
  const [w, s, e, n] = bounds as [number, number, number, number];
  return { solid, trees, bounds: [w, s, e, n], credit };
}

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

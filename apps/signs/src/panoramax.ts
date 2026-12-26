import type { Photo, PhotoSign } from "./sightings.ts";

/**
 * Photos with sign boxes from Panoramax' weekly dump, one JSON object per line as
 * `extract.sql` writes them. (Their rules forbid walking an area over the search API:
 * https://api.panoramax.xyz/llms.txt)
 */
export interface DumpRow {
  id: string;
  collection: string;
  lon: number;
  lat: number;
  datetime: string | null;
  license: string | null;
  /** The person or office the photo is from, and the server it is on. */
  author: string | null;
  instance: string | null;
  azimuth: number | null;
  field_of_view: number | null;
  /** width, height */
  size: number[] | null;
  /** `on` = the annotation a tag belongs to, with its outline in pixels (GeoJSON, as text). */
  tags: Array<{ key: string; value: string; on: string | null; outline: string | null }>;
}

/**
 * What we may take, and how it is credited. Some servers have others: "CC-BY-NC-SA-4.0" forbids
 * commercial use, and the list we make could not be shared under the ODbL.
 */
const LICENSES = new Map([
  ["CC-BY-SA-4.0", "CC BY-SA 4.0"],
  ["CC-BY-4.0", "CC BY 4.0"],
  ["CC0-1.0", "CC0 1.0"],
  ["etalab-2.0", "Licence Ouverte 2.0"],
]);

const SIGN_KEY = "osm|traffic_sign";
const COUNTRY_CODE = /^[A-Z]{2}:/;

export function photoFromDump(row: DumpRow): Photo | undefined {
  const [width, height] = row.size ?? [];
  const license = LICENSES.get(row.license ?? "");
  if (!license) return undefined;
  if (!row.datetime || row.azimuth === null || !row.field_of_view || !width || !height) {
    return undefined;
  }
  const byBox = new Map<string, { codes: string[]; outline: string }>();
  for (const { key, value, on, outline } of row.tags) {
    if (key !== SIGN_KEY || !on || !outline) continue;
    const box = byBox.get(on);
    if (box) box.codes.push(value);
    else byBox.set(on, { codes: [value], outline });
  }
  const signs: PhotoSign[] = [];
  for (const { codes, outline } of byBox.values()) {
    // a box may say both "maxspeed" and "FR:B14[30]": the country's code says more
    const code = codes.find((c) => COUNTRY_CODE.test(c));
    const box = code && outlineBox(outline);
    if (box) signs.push({ code, box });
  }
  if (!signs.length) return undefined;
  return {
    id: row.id,
    run: row.collection,
    credit: `${row.author || row.instance || "Panoramax"} (${license})`,
    lngLat: [row.lon, row.lat],
    takenAt: new Date(`${row.datetime.replace(" ", "T").replace(/Z?$/, "Z")}`).toISOString(),
    azimuth: row.azimuth,
    fieldOfView: row.field_of_view,
    width,
    height,
    signs,
  };
}

function outlineBox(outline: string): PhotoSign["box"] | undefined {
  try {
    const ring = (JSON.parse(outline) as { coordinates?: number[][][] }).coordinates?.[0] ?? [];
    const xs = ring.map((p) => p[0] as number);
    const ys = ring.map((p) => p[1] as number);
    const box: PhotoSign["box"] = [
      Math.min(...xs),
      Math.min(...ys),
      Math.max(...xs),
      Math.max(...ys),
    ];
    return box.every(Number.isFinite) ? box : undefined;
  } catch {
    return undefined;
  }
}

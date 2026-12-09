/**
 * OSM keys of an object's Panoramax pictures: MapComplete adds more as `panoramax:0`,
 * `panoramax:1` … (the geocoder indexes these, scripts/data/import-geocoder.sh).
 */
const KEYS = ["panoramax", "panoramax:0", "panoramax:1", "panoramax:2", "panoramax:3"];

/** The picture ids of all of them, as one `panoramax` value for the places service. */
export function panoramaxTag(tags: Record<string, string>): string | undefined {
  return (
    KEYS.map((k) => tags[k]?.trim())
      .filter(Boolean)
      .join(";") || undefined
  );
}

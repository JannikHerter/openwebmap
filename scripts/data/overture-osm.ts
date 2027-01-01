/**
 * OSM's named places of the region as points, for finding the Overture places OSM has already
 * (overture-places.sql): one JSON object a line, `{lon, lat, name, names, aliases, brand,
 * brand_wikidata}` and the website and address when both are complete.
 *
 * Input: osmium export (GeoJSONSeq) of the shops, amenities, offices … with a name or brand on
 * stdin; output on stdout. Used by build-overture.sh.
 */
import { type Input, pointOf } from "./extra-pois.ts";
import { geoJsonSeq } from "./lines.ts";

export interface OsmPlace {
  lon: number;
  lat: number;
  /** Source for word matches, falling back to the last name of a closed shop. */
  name?: string;
  /** Current names from the name tag, split at ";". */
  names?: string[];
  /** Other names, including a closed shop's last name. */
  aliases?: string[];
  brand?: string;
  brand_wikidata?: string;
  website?: string;
  postcode?: string;
  street_address?: string;
}

/** The tags whose names an Overture copy of the place may carry (build-overture.sh's osmium
 *  filter keeps the objects with any of them). A renamed shop keeps its old name in
 *  `old_name`, a closed one in `disused:name` or `old_name`: Overture's listing is often still
 *  that one. */
export const NAME_KEYS = [
  "name",
  "alt_name",
  "official_name",
  "short_name",
  "old_name",
  "disused:name",
] as const;

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

/** The object as a point with its names, or undefined without a point or a name. */
export function osmPlace(f: Input): OsmPlace | undefined {
  const tags = f.properties ?? {};
  // (a closed shop's name: Overture's copy of it is that one)
  const name = text(tags.name) ?? text(tags["disused:name"]) ?? text(tags.old_name);
  const names = new Set<string>();
  const aliases = new Set<string>();
  for (const key of NAME_KEYS) {
    for (const part of text(tags[key])?.split(";") ?? []) {
      const n = part.trim();
      if (n) (key === "name" ? names : aliases).add(n);
    }
  }
  for (const n of names) aliases.delete(n);
  const brand = text(tags.brand);
  const at = pointOf(f.geometry);
  if ((!names.size && !aliases.size && !brand) || !at) return undefined;
  const [lon = 0, lat = 0] = at;
  const wikidata = text(tags["brand:wikidata"]);
  const website = text(tags["contact:website"]) ?? text(tags.website);
  const postcode = text(tags["addr:postcode"]);
  const street = text(tags["addr:street"]);
  const number = text(tags["addr:housenumber"]);
  return {
    lon,
    lat,
    ...(name ? { name } : {}),
    ...(names.size ? { names: [...names] } : {}),
    ...(aliases.size ? { aliases: [...aliases] } : {}),
    ...(brand ? { brand } : {}),
    ...(wikidata ? { brand_wikidata: wikidata } : {}),
    ...(website && postcode && street && number
      ? { website, postcode, street_address: `${street} ${number}` }
      : {}),
  };
}

if (import.meta.main) {
  let count = 0;
  for await (const f of geoJsonSeq<Input>(process.stdin)) {
    const place = osmPlace(f);
    if (!place) continue;
    count++;
    process.stdout.write(`${JSON.stringify(place)}\n`);
  }
  console.error(`${count} named OSM places`);
}

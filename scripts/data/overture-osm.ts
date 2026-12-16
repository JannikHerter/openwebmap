/**
 * OSM's named places of the region as points, for finding the Overture places OSM has already
 * (overture-places.sql): one JSON object a line, `{lon, lat, name, brand, brand_wikidata}`.
 *
 * Input: osmium export (GeoJSONSeq) of the shops, amenities, offices … with a name or brand on
 * stdin; output on stdout. Used by build-overture.sh.
 */
import { type Input, pointOf } from "./extra-pois.ts";
import { geoJsonSeq } from "./lines.ts";

export interface OsmPlace {
  lon: number;
  lat: number;
  name?: string;
  brand?: string;
  brand_wikidata?: string;
}

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

/** The object as a point with its names, or undefined without a point or a name. A closed
 *  shop's name often moves to `disused:name` or `old_name`: Overture's copy of it is that one. */
export function osmPlace(f: Input): OsmPlace | undefined {
  const tags = f.properties ?? {};
  const name = text(tags.name) ?? text(tags["disused:name"]) ?? text(tags.old_name);
  const brand = text(tags.brand);
  const at = pointOf(f.geometry);
  if ((!name && !brand) || !at) return undefined;
  const [lon = 0, lat = 0] = at;
  const wikidata = text(tags["brand:wikidata"]);
  return {
    lon,
    lat,
    ...(name ? { name } : {}),
    ...(brand ? { brand } : {}),
    ...(wikidata ? { brand_wikidata: wikidata } : {}),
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

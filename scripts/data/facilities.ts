/** The point and tags of each facility in the region. Keep named ones too, for the access
 * check on Photon records. The geocoder decides which are public and which are missing. */
import { once } from "node:events";
import { type Input, pointOf } from "./extra-pois.ts";
import { geoJsonSeq } from "./lines.ts";

export function* facilities(f: Input) {
  const { "@id": id, "@type": type, ...tags } = f.properties ?? {};
  if (typeof id !== "number" || (type !== "node" && type !== "way" && type !== "relation")) return;
  const point = pointOf(f.geometry);
  if (!point) return;
  const osm = type.charAt(0).toUpperCase() + id;
  // osmium also exports referenced objects. Only take the classes requested by the filter.
  for (const [key, values] of [
    ["amenity", ["drinking_water", "toilets", "atm"]],
    ["leisure", ["playground"]],
  ] as const) {
    const value = tags[key];
    if (typeof value !== "string" || !(values as readonly string[]).includes(value)) continue;
    yield { osm, key, value, lon: point[0], lat: point[1], tags };
  }
}

if (import.meta.main) {
  for await (const f of geoJsonSeq<Input>(process.stdin)) {
    for (const row of facilities(f)) {
      if (!process.stdout.write(`${JSON.stringify(row)}\n`)) await once(process.stdout, "drain");
    }
  }
}

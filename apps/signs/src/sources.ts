/**
 * Where the lists come from, and under which licence they may be passed on. They join signs with
 * roads and limits from OpenStreetMap, so they are a database derived from OSM's: ODbL. The
 * others allow that (docs/data-sources/street-signs.md#licences).
 */
export const LICENSE = "ODbL 1.0";

export const OSM = "© OpenStreetMap contributors (ODbL 1.0)";
/** `updated`: the day of the dump. The Licence Ouverte asks for the date of the source's last update. */
export const panoramax = (updated: string) =>
  `Panoramax, https://panoramax.fr, ${updated} (CC BY-SA 4.0, Licence Ouverte 2.0)`;
export const FLANDERS =
  "Departement Mobiliteit en Openbare Werken, Vlaamse overheid (Modellicentie Gratis Hergebruik 1.0)";

/** A list as GeoJSON, with its licence, its sources and everybody whose photos it is made from. */
export function listFile<F>(features: F[], sources: string[], photographers: string[] = []) {
  return {
    type: "FeatureCollection" as const,
    license: LICENSE,
    sources,
    ...(photographers.length ? { photographers } : {}),
    features,
  };
}

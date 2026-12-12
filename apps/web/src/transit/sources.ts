/**
 * Timetable sources shown as attribution with every transit result (CC BY requires it).
 * Keep in sync with scripts/data/transit-feeds.sh and docs/data-sources/transit.md.
 */
export const TRANSIT_SOURCES: Array<{ name: string; licence: string; url: string }> = [
  { name: "DELFI e.V.", licence: "CC BY 4.0", url: "https://www.opendata-oepnv.de" },
  { name: "OpenOV", licence: "CC0", url: "https://gtfs.openov.nl" },
  {
    name: "ATP Luxembourg",
    licence: "CC BY 4.0",
    url: "https://data.public.lu/fr/datasets/horaires-et-arrets-des-transport-publics-gtfs/",
  },
  {
    name: "opentransportdata.swiss",
    licence: "open data",
    url: "https://opentransportdata.swiss/en/terms-of-use/",
  },
  { name: "MOTIS", licence: "MIT", url: "https://github.com/motis-project/motis" },
];

/** Shared bikes and scooters (GBFS), shown when a connection uses one. */
export const SHARING_SOURCES: Array<{ name: string; licence: string; url: string }> = [
  { name: "MobiData BW", licence: "DL-DE-BY-2.0", url: "https://mobidata-bw.de" },
  { name: "nextbike", licence: "CC0", url: "https://www.nextbike.de" },
  { name: "JCDecaux", licence: "Licence Ouverte", url: "https://developer.jcdecaux.com" },
  { name: "Donkey Republic", licence: "CC0", url: "https://www.donkey.bike" },
  { name: "esel.ac", licence: "CC BY 4.0", url: "https://esel.ac" },
];

import { TIMETABLE_PUBLISHERS } from "@openwebmap/shared/transit-credits";
import { language, t } from "../lib/i18n.ts";

interface Source {
  name: string;
  /** None for the page that names all publishers and their licences. */
  licence?: string;
  url: string;
}

/**
 * Timetable sources shown as attribution with every transit result (CC BY requires it): the
 * publishers this build knows, unless they are too many for a line
 * (scripts/data/transit-credits.ts), and always the server's page that names all of them
 * (apps/transit/src/credits.ts): its region may have grown since.
 */
export function timetableSources(publishers: Source[] = TIMETABLE_PUBLISHERS): Source[] {
  const all = {
    name: t("timetablePublishers"),
    url: `/api/transit/v1/credits?lang=${language}`,
  };
  return [
    ...publishers,
    all,
    { name: "MOTIS", licence: "MIT", url: "https://github.com/motis-project/motis" },
  ];
}

/** Shared bikes and scooters (GBFS), shown when a connection uses one. */
export const SHARING_SOURCES: Array<{ name: string; licence: string; url: string }> = [
  { name: "MobiData BW", licence: "DL-DE-BY-2.0", url: "https://mobidata-bw.de" },
  { name: "nextbike", licence: "CC0", url: "https://www.nextbike.de" },
  { name: "JCDecaux", licence: "Licence Ouverte", url: "https://developer.jcdecaux.com" },
  { name: "Donkey Republic", licence: "CC0", url: "https://www.donkey.bike" },
  { name: "esel.ac", licence: "CC BY 4.0", url: "https://esel.ac" },
];

/** Countries with joined, current observations in the E2a trial (docs/data-sources/weather.md).
 * DE and BE have their own feeds. Never request an empty list: the API takes it as "all". */
export const EEA_COUNTRIES = [
  "ad",
  "at",
  "bg",
  "ch",
  "cy",
  "fi",
  "fr",
  "hr",
  "hu",
  "ie",
  "is",
  "it",
  "lu",
  "lv",
  "mk",
  "mt",
  "nl",
  "no",
  "pl",
  "pt",
  "se",
  "si",
  "sk",
];

/** One fixed station from data flow D, with its open sampling points. */
export type EeaSite = [
  eoi: string,
  name: string,
  lon: number,
  lat: number,
  points: [samplingPoint: string, pollutant: string, activeFrom: string][],
];

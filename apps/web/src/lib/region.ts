import { REGION_BOUNDS } from "../config.ts";
import type { LngLat } from "./geo.ts";

export type Country = "de" | "nl" | "be" | "lu" | "at" | "ch" | "li";

/*
 * Rough outlines (about 1–3 km off along the borders; border towns can come out wrong). Good
 * enough for holidays and coverage notes; anything else in the region counts as Germany.
 */

/** A ring written as "lon,lat lon,lat …" (Austria and Switzerland have long, winding borders). */
function ring(points: string): LngLat[] {
  return points
    .trim()
    .split(/\s+/)
    .map((p) => p.split(",").map(Number) as LngLat);
}
const BELGIUM: LngLat[] = [
  [2.54, 51.09],
  [3.37, 51.37],
  [3.83, 51.21],
  [4.24, 51.35],
  [4.38, 51.45],
  [4.84, 51.48],
  [5.1, 51.43],
  [5.24, 51.26],
  [5.5, 51.3],
  [5.84, 51.16],
  [5.64, 50.85],
  [5.7, 50.76],
  [6.02, 50.75],
  [6.27, 50.62],
  [6.4, 50.33],
  [6.13, 50.13],
  [5.75, 49.99],
  [5.9, 49.65],
  [5.82, 49.55],
  [5.47, 49.5],
  [4.86, 49.79],
  [4.8, 50.15],
  [4.23, 49.96],
  [4.14, 50.27],
  [3.71, 50.3],
  [3.29, 50.53],
  [3.02, 50.77],
  [2.63, 50.82],
];

const NETHERLANDS: LngLat[] = [
  [3.36, 51.37],
  [3.6, 51.6],
  [4.0, 52.0],
  [4.5, 52.5],
  [4.7, 53.0],
  [4.9, 53.3],
  [5.5, 53.5],
  [6.3, 53.55],
  [7.2, 53.35],
  [7.22, 53.2],
  [7.05, 52.65],
  [6.7, 52.5],
  [7.05, 52.35],
  [6.75, 52.03],
  [6.0, 51.85],
  [5.95, 51.73],
  [6.2, 51.4],
  [6.05, 51.1],
  [6.02, 50.75],
  [5.7, 50.76],
  [5.64, 50.85],
  [5.84, 51.16],
  [5.5, 51.3],
  [5.24, 51.26],
  [5.1, 51.43],
  [4.84, 51.48],
  [4.38, 51.45],
  [4.24, 51.35],
  [3.83, 51.21],
];

/* From the OSM boundaries (relations 16239, 51701, 1155955), simplified to ~2.5 km (0.03°;
 * Liechtenstein ~0.5 km). */
const AUSTRIA = ring(`
  10.45,47.56 10.43,47.5 10.48,47.43 10.44,47.38 10.23,47.27 10.17,47.28 10.24,47.38
  10.1,47.35 10.09,47.46 10,47.48 9.97,47.55 9.87,47.53 9.8,47.6 9.73,47.53 9.56,47.54
  9.67,47.39 9.53,47.27 9.58,47.21 9.56,47.17 9.63,47.13 9.61,47.06 9.88,47.02 9.88,46.93
  10.11,46.84 10.23,46.87 10.24,46.93 10.32,46.93 10.39,47 10.49,46.94 10.47,46.85
  10.67,46.88 10.76,46.82 10.73,46.79 11.02,46.77 11.16,46.97 11.63,47.01 11.75,46.97
  12.19,47.09 12.24,47.07 12.12,47.01 12.14,46.91 12.27,46.88 12.28,46.78 12.56,46.65
  13.24,46.55 13.37,46.58 13.91,46.52 14.16,46.43 14.52,46.43 14.56,46.37 14.6,46.44
  14.82,46.51 14.87,46.61 14.96,46.63 14.98,46.6 15.04,46.65 15.41,46.66 15.5,46.61
  15.6,46.69 15.84,46.72 16.04,46.66 15.99,46.83 16.13,46.88 16.29,47.01 16.51,47
  16.44,47.03 16.52,47.06 16.46,47.09 16.53,47.13 16.42,47.19 16.49,47.28 16.45,47.41
  16.58,47.41 16.71,47.54 16.65,47.62 16.42,47.67 16.61,47.76 16.72,47.74 16.75,47.68
  16.87,47.72 16.88,47.69 17.09,47.71 17.07,47.81 17.01,47.86 17.09,47.87 17.09,47.97
  17.16,48.01 17.07,48.03 17.09,48.1 16.98,48.17 16.96,48.26 16.84,48.35 16.85,48.45
  16.95,48.54 16.9,48.72 16.68,48.73 16.66,48.78 16.54,48.81 16.46,48.81 16.38,48.73
  16.09,48.75 15.84,48.88 15.69,48.86 15.28,48.99 15.26,48.95 15.16,48.94 15.16,48.99
  15.02,49.02 14.98,48.97 14.98,48.77 14.81,48.78 14.7,48.58 14.47,48.65 14.33,48.55
  14.07,48.59 14.01,48.64 14.06,48.67 13.84,48.77 13.79,48.72 13.84,48.7 13.83,48.62
  13.73,48.51 13.51,48.59 13.44,48.56 13.44,48.43 13.33,48.32 13.02,48.26 12.76,48.13
  12.76,48.08 13,47.85 12.91,47.72 13.08,47.69 13.1,47.64 13,47.46 12.79,47.56 12.82,47.61
  12.76,47.65 12.78,47.67 12.5,47.63 12.44,47.7 12.26,47.68 12.26,47.74 12.16,47.7
  12.2,47.61 11.64,47.59 11.57,47.51 11.44,47.52 11.38,47.47 11.42,47.44 11.27,47.4
  11.21,47.43 10.97,47.4 10.94,47.48 10.87,47.48 10.92,47.51 10.89,47.54
`);

const SWITZERLAND = ring(`
  5.96,46.13 6.14,46.14 6.29,46.23 6.31,46.26 6.22,46.31 6.34,46.4 6.68,46.45 6.82,46.43
  6.77,46.35 6.86,46.28 6.8,46.14 6.9,46.12 6.87,46.05 6.94,46.06 7.1,45.86 7.29,45.92
  7.39,45.9 7.55,45.99 7.86,45.92 7.91,46 8.01,46.01 8.03,46.1 8.16,46.15 8.09,46.27
  8.31,46.38 8.31,46.43 8.45,46.46 8.44,46.25 8.61,46.12 8.85,46.08 8.79,45.99 8.89,45.96
  8.95,45.87 8.91,45.83 9.02,45.82 9.09,45.9 8.99,45.97 9.03,45.99 9.01,46.04 9.25,46.23
  9.3,46.33 9.25,46.43 9.28,46.5 9.36,46.51 9.41,46.47 9.46,46.51 9.46,46.38 9.55,46.3
  9.71,46.29 9.74,46.35 9.96,46.38 10.04,46.23 10.13,46.22 10.18,46.26 10.11,46.34
  10.17,46.41 10.04,46.44 10.04,46.54 10.1,46.61 10.24,46.64 10.3,46.55 10.47,46.54
  10.49,46.62 10.38,46.68 10.49,46.94 10.38,47 10.32,46.93 10.24,46.93 10.23,46.87
  10.11,46.84 9.88,46.93 9.88,47.02 9.48,47.05 9.52,47.1 9.49,47.18 9.53,47.27 9.67,47.38
  9.56,47.54 9.26,47.66 9.02,47.69 8.89,47.65 8.81,47.74 8.79,47.68 8.73,47.69 8.73,47.76
  8.66,47.8 8.63,47.76 8.57,47.81 8.41,47.67 8.63,47.65 8.58,47.6 8.52,47.63 8.46,47.57
  8.21,47.62 8.09,47.56 7.94,47.54 7.82,47.59 7.69,47.53 7.63,47.56 7.69,47.6 7.59,47.59
  7.4,47.44 7.25,47.42 7.17,47.44 7.2,47.49 6.98,47.49 7,47.45 6.88,47.35 7.02,47.37
  7.06,47.33 6.94,47.29 6.96,47.24 6.7,47.08 6.72,47.05 6.43,46.93 6.45,46.77 6.11,46.58
  6.16,46.55 6.06,46.42 6.17,46.37 6.1,46.28 6.12,46.25 5.97,46.22
`);

const LIECHTENSTEIN = ring(`
  9.47,47.06 9.48,47.05 9.48,47.06 9.49,47.05 9.49,47.06 9.54,47.07 9.56,47.05 9.61,47.06
  9.61,47.08 9.63,47.08 9.63,47.1 9.62,47.11 9.63,47.13 9.62,47.13 9.63,47.15 9.61,47.15
  9.58,47.17 9.56,47.17 9.58,47.21 9.55,47.22 9.57,47.24 9.53,47.27 9.49,47.18 9.51,47.13
  9.52,47.1 9.51,47.09
`);

const LUXEMBOURG: LngLat[] = [
  [5.82, 49.55],
  [5.9, 49.65],
  [5.75, 49.99],
  [6.13, 50.18],
  [6.4, 49.82],
  [6.52, 49.72],
  [6.37, 49.46],
  [6.0, 49.45],
];

/** Ray casting: whether a point is inside a ring (first vertex not repeated). */
export function insideRing([x, y]: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as LngLat;
    const [xj, yj] = ring[j] as LngLat;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Roughly within the countries we have data for (Germany, the Netherlands, Belgium,
 * Luxembourg, Austria, Switzerland, Liechtenstein): the region's box. Strasbourg, Prague,
 * Bratislava and Ljubljana are inside too. There a failed route says "No route" rather than
 * "outside the region", and the area card names the nearest place of ours within 3 km.
 */
export function inCountries([lon, lat]: LngLat): boolean {
  const [[w, s], [e, n]] = REGION_BOUNDS;
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

/** The country of a point in our region. */
export function countryAt(p: LngLat): Country {
  if (insideRing(p, NETHERLANDS)) return "nl";
  if (insideRing(p, BELGIUM)) return "be";
  if (insideRing(p, LUXEMBOURG)) return "lu";
  // Liechtenstein first: the rough outlines of its neighbours overlap it
  if (insideRing(p, LIECHTENSTEIN)) return "li";
  if (insideRing(p, SWITZERLAND)) return "ch";
  if (insideRing(p, AUSTRIA)) return "at";
  return "de";
}

/**
 * German states by their names in German, English and Dutch (search results come in the UI
 * language) → ISO 3166-2 code. Regional holidays (Corpus Christi, Reformation Day …) depend
 * on the state.
 */
const DE_STATES: Record<string, string> = {};
for (const [code, ...names] of [
  ["BW", "Baden-Württemberg"],
  ["BY", "Bayern", "Bavaria", "Beieren"],
  ["BE", "Berlin", "Berlijn"],
  ["BB", "Brandenburg"],
  ["HB", "Bremen"],
  ["HH", "Hamburg"],
  ["HE", "Hessen", "Hesse"],
  ["MV", "Mecklenburg-Vorpommern", "Mecklenburg-Western Pomerania", "Mecklenburg-Voor-Pommeren"],
  ["NI", "Niedersachsen", "Lower Saxony", "Nedersaksen"],
  ["NW", "Nordrhein-Westfalen", "North Rhine-Westphalia", "Noordrijn-Westfalen"],
  ["RP", "Rheinland-Pfalz", "Rhineland-Palatinate", "Rijnland-Palts"],
  ["SL", "Saarland"],
  ["SN", "Sachsen", "Saxony", "Saksen"],
  ["ST", "Sachsen-Anhalt", "Saxony-Anhalt", "Saksen-Anhalt"],
  ["SH", "Schleswig-Holstein", "Sleeswijk-Holstein"],
  ["TH", "Thüringen", "Thuringia"],
] as const)
  for (const name of names) DE_STATES[name.toLowerCase()] = code;

/** ISO 3166-2 code of a German state name ("North Rhine-Westphalia" → "DE-NW"). */
export function germanStateCode(name: string | undefined): string | undefined {
  const code = name ? DE_STATES[name.trim().toLowerCase()] : undefined;
  return code ? `DE-${code}` : undefined;
}

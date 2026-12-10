import { REGION_BOUNDS } from "../config.ts";
import type { LngLat } from "./geo.ts";

export type Country = "de" | "nl" | "be" | "lu";

/*
 * Rough outlines (about 1–3 km off along the borders; border towns can come out wrong). Good
 * enough for holidays and coverage notes; anything else in the region counts as Germany.
 */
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
 * Roughly within Germany, the Netherlands, Belgium or Luxembourg: the region we have data for
 * (not COUNTRIES_BOUNDS, the first view, which ends at Luxembourg's southern border).
 * A box: Strasbourg, Basel, Zürich, Salzburg and Prague are inside too. There a failed route
 * says "No route" rather than "outside the region", and the area card names the nearest
 * German place within 3 km (Basel's old town → Weil am Rhein), whose reports are all we have.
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

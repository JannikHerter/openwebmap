import type { countryAt as CountryLookup } from "@openwebmap/shared/countries";
import { REGION_CODES } from "@openwebmap/shared/region";
import { useEffect, useState } from "react";
import { REGION_BOUNDS } from "../config.ts";
import type { LngLat } from "./geo.ts";

/** ISO code in lower case; undefined at sea and outside the countries whose borders we have. */
export type CountryAt = typeof CountryLookup;

let borders: Promise<CountryAt | undefined> | undefined;
let loaded: CountryAt | undefined;

/**
 * Which European country a point is in. The borders are 43 KB, so they are loaded only when
 * something needs them: where the search index, the router or a stop's id already says the
 * country, use that. Undefined when they can't be loaded; the next call tries again.
 */
export function loadCountryAt(): Promise<CountryAt | undefined> {
  borders ??= import("@openwebmap/shared/countries").then(
    ({ countryAt }) => {
      loaded = countryAt;
      return countryAt;
    },
    () => {
      borders = undefined;
      return undefined;
    },
  );
  return borders;
}

/** `loadCountryAt` for a component: undefined until the borders are there. */
export function useCountryAt(needed: boolean): CountryAt | undefined {
  const [, setReady] = useState(loaded !== undefined);
  useEffect(() => {
    if (!needed || loaded) return;
    let cancelled = false;
    void loadCountryAt().then((lookup) => !cancelled && lookup && setReady(true));
    return () => {
      cancelled = true;
    };
  }, [needed]);
  return loaded;
}

/** The map box also contains some places across the border without a routable road. */
export function inCountries([lon, lat]: LngLat): boolean {
  const [[w, s], [e, n]] = REGION_BOUNDS;
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

/** The first country at these points that OpenWebMap has no roads of. */
export function unservedCountry(points: LngLat[], countryAt?: CountryAt): string | undefined {
  const served: readonly string[] = REGION_CODES;
  return points.map((p) => countryAt?.(p)).find((c) => c && !served.includes(c));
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

import type { countryAt as CountryLookup } from "@openwebmap/shared/countries";
import { useEffect, useState } from "react";
import { regionBounds } from "../config.ts";
import type { LngLat } from "./geo.ts";
import { servedRegion } from "./servedRegion.ts";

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
  const [[w, s], [e, n]] = regionBounds();
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

/** The first country at these points that OpenWebMap has no roads of. */
export function unservedCountry(points: LngLat[], countryAt?: CountryAt): string | undefined {
  const served = servedRegion().countries;
  return points.map((p) => countryAt?.(p)).find((c) => c && !served.includes(c));
}

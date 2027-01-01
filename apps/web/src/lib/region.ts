import { CLOSED_BOXES } from "@openwebmap/shared/closed-boxes";
import type { countryAt as CountryLookup } from "@openwebmap/shared/countries";
import { inRegion } from "@openwebmap/shared/served-region";
import { useEffect, useState } from "react";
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

/** The map's boxes also contain some places across the border without a routable road. */
export function inCountries([lon, lat]: LngLat): boolean {
  return inRegion(servedRegion(), lon, lat);
}

/** Whether a point is in a country OpenWebMap has the roads of. */
export const hasOurRoads = (p: LngLat, countryAt: CountryAt): boolean =>
  servedRegion().countries.includes(countryAt(p) ?? "");

/** The first country at these points that OpenWebMap has no roads of. */
export function unservedCountry(points: LngLat[], countryAt?: CountryAt): string | undefined {
  const served = servedRegion().countries;
  return points.map((p) => countryAt?.(p)).find((c) => c && !served.includes(c));
}

/**
 * Whether one of these points is in an area that no route may enter. Its outlines (5 kB) are only
 * loaded for a point in the box around one. False when they can't be loaded: the router finds no way
 * into the big areas either. A stop in a small enclave would get a route to a road outside.
 */
export function inClosedArea(points: LngLat[]): false | Promise<boolean> {
  const { countries } = servedRegion();
  const near = points.filter(([x, y]) =>
    CLOSED_BOXES.some(
      ([code, w, s, e, n]) => countries.includes(code) && x >= w && x <= e && y >= s && y <= n,
    ),
  );
  if (!near.length) return false;
  return import("@openwebmap/shared/closed-areas").then(
    (shared) => near.some((p) => shared.inClosedArea(p, countries)),
    () => false,
  );
}

/** `inClosedArea` for a component: false until it is known. */
export function useInClosedArea(needed: boolean, points: LngLat[]): boolean {
  const [closed, setClosed] = useState<string>();
  const key = JSON.stringify(points);
  useEffect(() => {
    if (!needed) return;
    let cancelled = false;
    void Promise.resolve(inClosedArea(JSON.parse(key) as LngLat[])).then(
      (is) => !cancelled && setClosed(is ? key : undefined),
    );
    return () => {
      cancelled = true;
    };
  }, [needed, key]);
  return needed && closed === key;
}

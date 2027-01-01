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
<<<<<<< HEAD
=======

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

/**
 * German states by their names in the languages the search answers in (results come in the UI
 * language) → ISO 3166-2 code. Regional holidays (Corpus Christi, Reformation Day …) depend
 * on the state.
 */
const DE_STATES: Record<string, string> = {};
// German, then those that differ: English, Dutch, French, Spanish, Italian, Polish, Portuguese,
// Czech, Danish, Swedish
for (const [code, names] of [
  [
    "BW",
    "Baden-Württemberg|Bade-Wurtemberg|Baden-Wurtemberg|Badenia-Wirtembergia|Bade-Vurtemberga|Bádensko-Württembersko",
  ],
  ["BY", "Bayern|Bavaria|Beieren|Bavière|Baviera|Bawaria|Bavorsko"],
  ["BE", "Berlin|Berlijn|Berlín|Berlino|Berlim"],
  ["BB", "Brandenburg|Brandebourg|Brandeburgo|Brandenburgia|Brandemburgo|Braniborsko"],
  ["HB", "Bremen|Brême|Brema|Brémy"],
  ["HH", "Hamburg|Hambourg|Hamburgo|Amburgo|Hamburk"],
  ["HE", "Hessen|Hesse|Assia|Hesja|Hesensko"],
  [
    "MV",
    "Mecklenburg-Vorpommern|Mecklenburg-Western Pomerania|Mecklenburg-Voor-Pommeren|Mecklembourg-Poméranie-Occidentale|Mecklemburgo-Pomerania Occidental|Meclemburgo-Pomerania Anteriore|Meklemburgia-Pomorze Przednie|Meclemburgo-Pomerânia Ocidental|Meklenbursko-Přední Pomořansko",
  ],
  [
    "NI",
    "Niedersachsen|Lower Saxony|Nedersaksen|Basse-Saxe|Baja Sajonia|Bassa Sassonia|Dolna Saksonia|Baixa Saxónia|Dolní Sasko",
  ],
  [
    "NW",
    "Nordrhein-Westfalen|North Rhine-Westphalia|Noordrijn-Westfalen|Rhénanie-du-Nord-Westphalie|Renania del Norte-Westfalia|Renania Settentrionale-Vestfalia|Nadrenia Północna-Westfalia|Renânia do Norte-Vestfália|Severní Porýní-Vestfálsko",
  ],
  [
    "RP",
    "Rheinland-Pfalz|Rhineland-Palatinate|Rijnland-Palts|Rhénanie-Palatinat|Renania-Palatinado|Renania-Palatinato|Nadrenia-Palatynat|Renânia-Palatinado|Porýní-Falc",
  ],
  ["SL", "Saarland|Sarre|Saara|Sársko"],
  ["SN", "Sachsen|Saxony|Saksen|Saxe|Sajonia|Sassonia|Saksonia|Saxónia|Sasko"],
  [
    "ST",
    "Sachsen-Anhalt|Saxony-Anhalt|Saksen-Anhalt|Saxe-Anhalt|Sajonia-Anhalt|Sassonia-Anhalt|Saksonia-Anhalt|Saxónia-Anhalt|Sasko-Anhaltsko",
  ],
  [
    "SH",
    "Schleswig-Holstein|Sleeswijk-Holstein|Szlezwik-Holsztyn|Eslésvico-Holsácia|Šlesvicko-Holštýnsko|Slesvig-Holsten",
  ],
  ["TH", "Thüringen|Thuringia|Thuringe|Turingia|Turyngia|Turíngia|Durynsko"],
] as const)
  for (const name of names.split("|")) DE_STATES[name.toLowerCase()] = code;

/** ISO 3166-2 code of a German state name ("North Rhine-Westphalia" → "DE-NW"). */
export function germanStateCode(name: string | undefined): string | undefined {
  const code = name ? DE_STATES[name.trim().toLowerCase()] : undefined;
  return code ? `DE-${code}` : undefined;
}
>>>>>>> t3/search-small-tables

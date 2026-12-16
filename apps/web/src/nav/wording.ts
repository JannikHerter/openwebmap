import type { FilterSpecification } from "maplibre-gl";
import { speechLanguage, tSpeech } from "../lib/i18n.ts";

/**
 * Small improvements to what navigation says and shows: street names in one language in
 * Belgium, and a landmark at the turn.
 */

const FR =
  /^(rue|avenue|av\.|boulevard|bd|place|chaussée|square|quai|chemin|allée|impasse|rond-point|drève|parvis|galerie|sentier)\b|\b(de la|du|des)\b/i;
const NL =
  /(straat|laan|plein|steenweg|kaai|weg|dreef|lei|markt|brug|gracht|singel|dijk|pad|hof|park)$/i;

/**
 * Bilingual names in Brussels and other Belgian places are tagged "Rue de la Loi - Wetstraat".
 * Speak and show the part in the UI language (the first part otherwise), not both.
 */
export function oneLanguage(name: string, language: string): string {
  const parts = name.split(" - ");
  if (parts.length !== 2) return name;
  const [a, b] = parts as [string, string];
  const aIsFr = FR.test(a) && !NL.test(a);
  const bIsNl = NL.test(b);
  const aIsNl = NL.test(a);
  const bIsFr = FR.test(b) && !NL.test(b);
  const fr = aIsFr && bIsNl ? a : aIsNl && bIsFr ? b : undefined;
  const nl = aIsFr && bIsNl ? b : aIsNl && bIsFr ? a : undefined;
  if (!fr || !nl) return name;
  if (language === "nl") return nl;
  if (language === "fr") return fr;
  return a;
}

/** Replaces every bilingual street name of a maneuver in its instruction text. */
export function withOneLanguage(text: string, streetNames: string[], language: string): string {
  let out = text;
  for (const n of streetNames) {
    const one = oneLanguage(n, language);
    if (one !== n) out = out.split(n).join(one);
  }
  return out;
}

/** Map POI kinds that make a good landmark at a turn (visible, named, rarely moving). */
export const LANDMARK_KINDS = new Set([
  "fuel",
  "place_of_worship",
  "supermarket",
  "fast_food",
  "pharmacy",
  "hospital",
  "school",
  "townhall",
  "bank",
  "post_office",
  "hotel",
  "museum",
  "theatre",
  "cinema",
  "train_station",
  "bus_station",
]);

/**
 * Not the places from Overture Maps (they have `overture`, ADR 0020): no mapper has seen them,
 * some have closed or sit at the house's address point, and a turn shouldn't hang on that.
 */
export const LANDMARK_FILTER: FilterSpecification = [
  "all",
  ["in", "kind", ...LANDMARK_KINDS],
  ["!has", "overture"],
];

/** "In 400 metres, turn right onto Heumarkt." (rounded to 50 m, 100 m from 500 m on). */
export function withDistance(text: string, metres: number): string {
  const n = metres >= 500 ? Math.round(metres / 100) * 100 : Math.round(metres / 50) * 50;
  // English joins with a comma and goes on in lower case; German and Dutch use a colon
  const rest = speechLanguage === "en" ? text.charAt(0).toLowerCase() + text.slice(1) : text;
  return tSpeech("inDistance", { distance: tSpeech("spokenMetres", { n }), text: rest });
}

/**
 * The landmark after the sentence it belongs to: Valhalla joins close turns ("Bear right.
 * Then Turn right."), and "near Aral" at the end would read as the second one.
 */
export function withLandmark(
  text: string,
  landmark: string | undefined,
  lang: string = speechLanguage,
): string {
  // Valhalla's English capitalises the verb after "Then"
  const tidy =
    lang === "en"
      ? text.replace(/\bThen ([A-Z])(?=[a-z])/g, (_, c: string) => `Then ${c.toLowerCase()}`)
      : text;
  if (!landmark) return tidy;
  const near = tSpeech("landmarkSpoken", { name: landmark });
  const end = tidy.search(/[.!?]\s/);
  if (end < 0) return `${tidy} ${near}`;
  return `${tidy.slice(0, end + 1)} ${near} ${tidy.slice(end + 2)}`;
}

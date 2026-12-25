import type { PlaceFact, PlaceFacts } from "@openwebmap/shared";
import { type DistanceUnits, formatCount } from "../lib/format.ts";
import { locale, type MessageKey, t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";

/**
 * How high, how old, by whom, how many people: up to four facts about a sight or a town, from its
 * Wikidata item (apps/places/src/facts.ts chooses them by the kind of place) and, for how high a
 * peak, a pass or a hut is, from OpenStreetMap. Android: core/place/Facts.kt.
 */

const LABELS: Record<PlaceFact["id"], MessageKey> = {
  population: "factPopulation",
  visitors: "factVisitors",
  students: "factStudents",
  capacity: "factCapacity",
  elevation: "factElevation",
  height: "factHeight",
  length: "factLength",
  area: "factArea",
  depth: "factDepth",
  prominence: "factProminence",
  opened: "factOpened",
  began: "factBegan",
  founded: "factFounded",
  architect: "factArchitect",
  creator: "factCreator",
  style: "factStyle",
};

/** Places people climb to: OSM's `ele` (metres) is their first fact. */
const UP_THERE =
  /^(natural=(peak|volcano|saddle)|mountain_pass=.*|tourism=(alpine_hut|wilderness_hut|viewpoint))$/;

function mappedElevation(place: Place): number | undefined {
  if (!UP_THERE.test(place.category ?? "")) return undefined;
  const m = /^(-?\d{1,4})(?:[.,](\d+))?(?: ?m)?$/.exec(place.tags?.ele?.trim() ?? "");
  return m ? Number(`${m[1]}.${m[2] ?? 0}`) : undefined;
}

/** The card's facts: OSM's elevation first, then what the service answered; four at most. */
export function cardFacts(place: Place, known: PlaceFacts | undefined): PlaceFact[] {
  const mapped = mappedElevation(place);
  // (a newer service may know facts this app has no words for)
  const items = (known?.items ?? []).filter((f) => Object.hasOwn(LABELS, f.id));
  if (mapped === undefined) return items;
  const rest = items.filter((f) => f.id !== "elevation").slice(0, 3);
  return [{ id: "elevation", value: mapped }, ...rest];
}

export const factLabel = (fact: PlaceFact): string => t(LABELS[fact.id]);

const size = (value: number, unit: string, digits: number) =>
  new Intl.NumberFormat(locale, { style: "unit", unit, maximumFractionDigits: digits }).format(
    value,
  );

function height(m: number, miles: boolean, digits: number): string {
  return miles ? size(m / 0.3048, "foot", 0) : size(m, "meter", digits);
}

function area(m2: number, miles: boolean): string {
  const large = m2 / (miles ? 2589988.11 : 1e6);
  // (Intl has no square kilometres)
  if (large >= 1)
    return size(large, miles ? "mile" : "kilometer", large < 100 ? 1 : 0).replace(
      /(\p{L})(\P{L}*)$/u,
      "$1²$2",
    );
  if (miles) return size(m2 / 4046.856, "acre", 1);
  return m2 >= 1e4
    ? size(m2 / 1e4, "hectare", 1)
    : size(m2, "meter", 0).replace(/(\p{L})(\P{L}*)$/u, "$1²$2");
}

/** A fact's value as the card shows it: "330 m", "1889", "13th century", "1,087,353 (2023)". */
export function factValue(fact: PlaceFact, units: DistanceUnits): string {
  const { id, value } = fact;
  if (value === undefined) return fact.text ?? "";
  const miles = units === "miles";
  switch (id) {
    case "opened":
    case "began":
    case "founded":
      if (fact.precision === "decade") return t("factDecade", { n: value });
      // "1th", "2th", "3th" and "21th" exist in English only
      return fact.precision === "century"
        ? t("factCentury", { n: value }).replace(
            /\b(2?1|2|3)th/,
            (_, n: string) => n + (n.endsWith("1") ? "st" : n === "2" ? "nd" : "rd"),
          )
        : String(value);
    case "elevation":
    case "prominence":
      return height(value, miles, 0);
    case "height":
    case "depth":
      return height(value, miles, value < 100 ? 1 : 0);
    case "length": {
      if (value < (miles ? 402.336 : 1000)) return height(value, miles, value < 100 ? 1 : 0);
      const large = value / (miles ? 1609.344 : 1000);
      return size(large, miles ? "mile" : "kilometer", large < 100 ? 1 : 0);
    }
    case "area":
      return area(value, miles);
    default:
      return formatCount(value) + (fact.year ? ` (${fact.year})` : "");
  }
}

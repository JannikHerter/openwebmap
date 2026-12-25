import { type MessageKey, t } from "../lib/i18n.ts";
import { cuisineLabel, kindLabel } from "../place/osmLabels.ts";
import type { ListedId } from "../state.tsx";
import { CATEGORIES, isKind } from "../ui/categories.ts";
import type { FilterId, NoteId, QueryIntent } from "./intent.ts";
import { kindOf } from "./placeKinds.ts";

export const FILTER_LABEL: Record<FilterId, MessageKey> = {
  open: "openNow",
  allDay: "open24h",
  vegan: "filterVegan",
  vegetarian: "filterVegetarian",
  glutenFree: "filterGlutenFree",
  outdoor: "filterOutdoor",
  wheelchair: "filterWheelchair",
  takeaway: "filterTakeaway",
  delivery: "filterDelivery",
  wifi: "filterWifi",
  cards: "filterCards",
};

export const NOTE_TEXT: Record<NoteId, MessageKey> = {
  price: "notePrice",
  rating: "noteRating",
  duty: "noteDuty",
};

/** "Pharmacies"; "Playground" for a kind of place without a category. */
export function categoryName(id: ListedId): string {
  if (isKind(id)) return kindOf(id)?.name ?? kindLabel(id) ?? id;
  const def = CATEGORIES.find((c) => c.id === id);
  return def ? t(def.label) : id;
}

const categoryLabels = (intent: Pick<QueryIntent, "categories">) =>
  intent.categories.map(categoryName);

/** "Pizza", "Pharmacies", "Bakeries · Cafés": the search option's name. */
export function intentTitle(intent: QueryIntent): string {
  return (intent.cuisine && cuisineLabel(intent.cuisine)) || categoryLabels(intent).join(" · ");
}

/** "Restaurants · Open now · Outdoor seating · Nearby": the option's second line. */
export function intentDetails(intent: QueryIntent, where: string): string {
  return [
    ...(intent.cuisine ? categoryLabels(intent) : []),
    ...intent.filters.map((f) => t(FILTER_LABEL[f])),
    where,
  ].join(" · ");
}

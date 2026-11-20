import type { MessageKey } from "../lib/i18n.ts";
import type { CategoryId } from "../state.tsx";

export interface CategoryDef {
  id: CategoryId;
  label: MessageKey;
  icon: string;
  /** Values of the Protomaps `pois.kind` attribute (mostly OSM tag values). */
  kinds: string[];
}

export const CATEGORIES: CategoryDef[] = [
  {
    id: "restaurant",
    label: "restaurant",
    icon: "food",
    kinds: ["restaurant", "fast_food", "food_court"],
  },
  { id: "cafe", label: "cafe", icon: "cafe", kinds: ["cafe", "bakery", "ice_cream"] },
  {
    id: "supermarket",
    label: "supermarket",
    icon: "cart",
    kinds: ["supermarket", "convenience", "grocery"],
  },
  { id: "fuel", label: "fuel", icon: "fuel", kinds: ["fuel"] },
  { id: "charging", label: "charging", icon: "charging", kinds: ["charging_station"] },
  { id: "parking", label: "parking", icon: "parking", kinds: ["parking", "parking_garage"] },
  { id: "pharmacy", label: "pharmacy", icon: "pharmacy", kinds: ["pharmacy", "chemist"] },
  { id: "hotel", label: "hotel", icon: "bed", kinds: ["hotel", "hostel", "guest_house", "motel"] },
];

const ICON_BY_VALUE: Record<string, string> = {
  restaurant: "food",
  fast_food: "food",
  food_court: "food",
  biergarten: "food",
  pub: "food",
  bar: "food",
  cafe: "cafe",
  bakery: "cafe",
  ice_cream: "cafe",
  supermarket: "cart",
  grocery: "cart",
  convenience: "cart",
  mall: "cart",
  fuel: "fuel",
  charging_station: "charging",
  parking: "parking",
  parking_garage: "parking",
  pharmacy: "pharmacy",
  chemist: "pharmacy",
  hospital: "hospital",
  hotel: "bed",
  hostel: "bed",
  guest_house: "bed",
  motel: "bed",
  ferry_terminal: "ferry",
};

/** Icon for an OSM "key=value" category. */
export function categoryIcon(category: string | undefined): string {
  if (!category) return "pin";
  const value = category.split("=")[1] ?? "";
  return ICON_BY_VALUE[value] ?? "pin";
}

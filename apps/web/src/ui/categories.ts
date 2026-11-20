import type { MessageKey } from "../lib/i18n.ts";
import type { CategoryId } from "../state.tsx";

export interface CategoryDef {
  id: CategoryId;
  label: MessageKey;
  icon: string;
  /** Values of the Protomaps `pois.kind` attribute (mostly OSM tag values). */
  kinds: string[];
  /** OSM key:value filters for the search index (Photon `osm_tag`). */
  osmTags: string[];
}

export const CATEGORIES: CategoryDef[] = [
  {
    id: "restaurant",
    label: "restaurant",
    icon: "food",
    kinds: ["restaurant", "fast_food", "food_court"],
    osmTags: ["amenity:restaurant", "amenity:fast_food", "amenity:food_court"],
  },
  {
    id: "cafe",
    label: "cafe",
    icon: "cafe",
    kinds: ["cafe", "bakery", "ice_cream"],
    osmTags: ["amenity:cafe", "shop:bakery", "amenity:ice_cream"],
  },
  {
    id: "supermarket",
    label: "supermarket",
    icon: "cart",
    kinds: ["supermarket", "convenience", "grocery"],
    osmTags: ["shop:supermarket", "shop:convenience", "shop:greengrocer"],
  },
  { id: "fuel", label: "fuel", icon: "fuel", kinds: ["fuel"], osmTags: ["amenity:fuel"] },
  {
    id: "charging",
    label: "charging",
    icon: "charging",
    kinds: ["charging_station"],
    osmTags: ["amenity:charging_station"],
  },
  {
    id: "parking",
    label: "parking",
    icon: "parking",
    kinds: ["parking", "parking_garage"],
    osmTags: ["amenity:parking"],
  },
  {
    id: "pharmacy",
    label: "pharmacy",
    icon: "pharmacy",
    kinds: ["pharmacy", "chemist"],
    osmTags: ["amenity:pharmacy", "shop:chemist"],
  },
  {
    id: "hotel",
    label: "hotel",
    icon: "bed",
    kinds: ["hotel", "hostel", "guest_house", "motel"],
    osmTags: ["tourism:hotel", "tourism:hostel", "tourism:guest_house", "tourism:motel"],
  },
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

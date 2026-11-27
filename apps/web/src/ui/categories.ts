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
  { id: "atm", label: "atm", icon: "atm", kinds: ["atm"], osmTags: ["amenity:atm"] },
  {
    id: "toilets",
    label: "toilets",
    icon: "toilets",
    kinds: ["toilets"],
    osmTags: ["amenity:toilets"],
  },
  {
    id: "post",
    label: "post",
    icon: "post",
    kinds: ["post_office", "post_box"],
    osmTags: ["amenity:post_office"],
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
  atm: "atm",
  bank: "atm",
  toilets: "toilets",
  post_office: "post",
  station: "train",
  train_station: "train",
  halt: "train",
  subway_station: "subway",
  subway_entrance: "subway",
  tram_stop: "tram",
  bus_stop: "bus",
  bus_station: "bus",
};

/** Icon for an OSM "key=value" category. */
export function categoryIcon(category: string | undefined): string {
  if (!category) return "pin";
  const value = category.split("=")[1] ?? "";
  return ICON_BY_VALUE[value] ?? "pin";
}

/**
 * Words people type when they mean a category (English, German, Dutch, French), so "Apotheke" or
 * "laadpaal" offers "Pharmacies nearby" instead of only places with that word in the name.
 * A short curated list instead of the full iD presets: a few KB matter in the bundle.
 */
const TERMS: Record<CategoryId, string[]> = {
  restaurant: [
    "restaurant",
    "restaurants",
    "essen",
    "food",
    "eten",
    "gaststatte",
    "imbiss",
    "dinner",
    "lunch",
    "mittagessen",
    "abendessen",
    "manger",
    "resto",
    "friterie",
    "diner",
    "dejeuner",
  ],
  cafe: [
    "cafe",
    "cafes",
    "kaffee",
    "coffee",
    "koffie",
    "bakery",
    "backerei",
    "bakker",
    "eiscafe",
    "ijssalon",
    "boulangerie",
    "glacier",
    "salon de the",
  ],
  supermarket: [
    "supermarkt",
    "supermarket",
    "supermarkets",
    "supermarkten",
    "lebensmittel",
    "groceries",
    "boodschappen",
    "einkaufen",
    "supermarche",
    "supermarches",
    "epicerie",
    "courses",
    "alimentation",
  ],
  fuel: [
    "tankstelle",
    "tankstellen",
    "tanken",
    "gas station",
    "gas stations",
    "petrol",
    "petrol station",
    "fuel",
    "tankstation",
    "benzinestation",
    "benzine",
    "station service",
    "station-service",
    "stations service",
    "essence",
    "carburant",
    "pompe a essence",
  ],
  charging: [
    "ladestation",
    "ladestationen",
    "ladesaule",
    "ladesaulen",
    "charging",
    "charging station",
    "ev charging",
    "laadpaal",
    "laadpalen",
    "laadstation",
    "oplaadpunt",
    "borne de recharge",
    "bornes de recharge",
    "recharge",
    "borne electrique",
  ],
  parking: [
    "parkplatz",
    "parkplatze",
    "parken",
    "parkhaus",
    "tiefgarage",
    "parking",
    "car park",
    "parkeren",
    "parkeerplaats",
    "parkeergarage",
    "stationnement",
    "garer",
    "parkings",
  ],
  pharmacy: [
    "apotheke",
    "apotheken",
    "pharmacy",
    "pharmacies",
    "apotheek",
    "apotheken",
    "drogerie",
    "drogist",
    "pharmacie",
    "droguerie",
  ],
  hotel: [
    "hotel",
    "hotels",
    "unterkunft",
    "ubernachtung",
    "hostel",
    "pension",
    "accommodation",
    "overnachten",
    "overnachting",
    "hebergement",
    "auberge",
    "chambre d'hote",
    "logement",
  ],
  atm: [
    "atm",
    "atms",
    "cash machine",
    "cashpoint",
    "geldautomat",
    "geldautomaten",
    "bankautomat",
    "pinautomaat",
    "pinautomaten",
    "geldautomaat",
    "distributeur",
    "distributeurs",
    "bancontact",
    "distributeur de billets",
  ],
  toilets: [
    "toilet",
    "toilets",
    "wc",
    "toilette",
    "toiletten",
    "restroom",
    "openbaar toilet",
    "toilettes",
    "sanitaires",
  ],
  post: [
    "post office",
    "post",
    "postamt",
    "postfiliale",
    "postkantoor",
    "postnl",
    "dhl",
    "bureau de poste",
    "la poste",
    "bpost",
    "point poste",
  ],
};

const NEARBY_SUFFIX =
  /\s+(in der nahe|in meiner nahe|nearby|near me|in de buurt|hier|a proximite|pres de moi|autour de moi|ici)$/;

function normalizeTerm(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .replace(/\s+/g, " ")
    .trim()
    .replace(NEARBY_SUFFIX, "");
}

/** The category a search query asks for ("Apotheke", "cafés in der Nähe", "tanks…"), if any. */
export function matchCategory(query: string): CategoryId | undefined {
  const q = normalizeTerm(query);
  if (q.length < 3) return undefined;
  for (const [id, terms] of Object.entries(TERMS) as Array<[CategoryId, string[]]>) {
    // exact word, or the beginning of one while typing (from 4 letters: "tanks" → fuel)
    if (terms.some((term) => term === q || (q.length >= 4 && term.startsWith(q)))) return id;
  }
  return undefined;
}

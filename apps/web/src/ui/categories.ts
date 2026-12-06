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
  /** Only asked for by a word in the search ("Metzger"): no chip of its own. */
  searchOnly?: boolean;
  /**
   * Places people choose between (where to eat, what to see): the list puts notable ones first
   * (nearbyRank.ts). Without it, nearest first (a pharmacy, a cash machine).
   */
  ranked?: boolean;
}

/** The kinds of sights of "Things to do" (Protomaps `pois.kind`, OSM values). */
const SIGHT_KINDS = [
  "attraction",
  "museum",
  "viewpoint",
  "zoo",
  "theme_park",
  "aquarium",
  "gallery",
  "castle",
  "monument",
  "park",
];

export const CATEGORIES: CategoryDef[] = [
  {
    id: "restaurant",
    label: "restaurant",
    icon: "food",
    kinds: ["restaurant", "fast_food", "food_court"],
    osmTags: ["amenity:restaurant", "amenity:fast_food", "amenity:food_court"],
    ranked: true,
  },
  {
    id: "cafe",
    label: "cafe",
    icon: "cafe",
    kinds: ["cafe", "bakery", "ice_cream"],
    osmTags: ["amenity:cafe", "shop:bakery", "amenity:ice_cream"],
    ranked: true,
  },
  {
    id: "sights",
    label: "sights",
    icon: "camera",
    kinds: SIGHT_KINDS,
    // memorials and artworks are left out: thousands of Stolpersteine and small sculptures
    osmTags: [
      "tourism:attraction",
      "tourism:museum",
      "tourism:viewpoint",
      "tourism:zoo",
      "tourism:theme_park",
      "tourism:aquarium",
      "tourism:gallery",
      "historic:castle",
      "historic:monument",
      "leisure:park",
    ],
    ranked: true,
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
    ranked: true,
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
  // kinds of shop people search by name of the trade, too many for chips
  {
    id: "butcher",
    label: "butcher",
    icon: "cart",
    kinds: ["butcher"],
    osmTags: ["shop:butcher"],
    searchOnly: true,
  },
  {
    id: "bakery",
    label: "bakery",
    icon: "cafe",
    kinds: ["bakery"],
    osmTags: ["shop:bakery"],
    searchOnly: true,
  },
  {
    id: "hairdresser",
    label: "hairdresser",
    icon: "pin",
    kinds: ["hairdresser"],
    osmTags: ["shop:hairdresser"],
    searchOnly: true,
  },
  {
    id: "doctors",
    label: "doctors",
    icon: "hospital",
    kinds: ["doctors", "clinic"],
    osmTags: ["amenity:doctors", "amenity:clinic"],
    searchOnly: true,
  },
  {
    id: "bank",
    label: "bank",
    icon: "atm",
    kinds: ["bank"],
    osmTags: ["amenity:bank"],
    searchOnly: true,
  },
  {
    id: "museum",
    label: "museum",
    icon: "landmark",
    kinds: ["museum", "gallery"],
    osmTags: ["tourism:museum", "tourism:gallery"],
    searchOnly: true,
    ranked: true,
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
  museum: "landmark",
  gallery: "landmark",
  attraction: "camera",
  viewpoint: "camera",
  zoo: "camera",
  theme_park: "camera",
  aquarium: "camera",
  castle: "camera",
  monument: "camera",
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
    "eiscafe",
    "ijssalon",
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
  butcher: [
    "metzger",
    "metzgerei",
    "metzgereien",
    "fleischerei",
    "fleischereien",
    "fleischer",
    "schlachter",
    "butcher",
    "butchers",
    "slager",
    "slagerij",
    "slagers",
    "boucherie",
    "boucheries",
    "boucher",
    "charcuterie",
  ],
  bakery: [
    "backerei",
    "backereien",
    "backer",
    "bakery",
    "bakeries",
    "bakker",
    "bakkerij",
    "bakkers",
    "boulangerie",
    "boulangeries",
    "boulanger",
  ],
  hairdresser: [
    "friseur",
    "friseure",
    "frisor",
    "friseursalon",
    "hairdresser",
    "hairdressers",
    "barber",
    "kapper",
    "kappers",
    "kapsalon",
    "coiffeur",
    "coiffeurs",
    "salon de coiffure",
  ],
  doctors: [
    "arzt",
    "arzte",
    "hausarzt",
    "arztpraxis",
    "doctor",
    "doctors",
    "huisarts",
    "huisartsen",
    "dokter",
    "medecin",
    "medecins",
  ],
  bank: ["bank", "banken", "banks", "banque", "banques"],
  sights: [
    "things to do",
    "sights",
    "sightseeing",
    "attractions",
    "tourist attractions",
    "sehenswurdigkeiten",
    "sehenswurdigkeit",
    "ausflugsziele",
    "bezienswaardigheden",
    "bezienswaardigheid",
    "wat te doen",
    "a voir",
    "a faire",
    "que faire",
    "attractions touristiques",
    "lieux a visiter",
  ],
  museum: ["museum", "museums", "museen", "musea", "musee", "musees", "galerie", "gallery"],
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
    // exact word, or the beginning of one while typing (from 5 letters: "tanks" → fuel; with
    // 4, the town of Metz was asked as a butcher)
    if (terms.some((term) => term === q || (q.length >= 5 && term.startsWith(q)))) return id;
  }
  return undefined;
}

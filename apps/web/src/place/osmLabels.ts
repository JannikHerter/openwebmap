import { language } from "../lib/i18n.ts";

/**
 * Human labels for OSM tag values (place types, cuisines) and place attributes.
 * Kept out of the UI dictionary in i18n.ts because there are many and they are data, not
 * UI copy. Unknown values fall back to a humanized form of the raw value in English and are
 * left out in the other languages (an English word in a German list looks broken).
 */

type Lang = "en" | "de" | "nl" | "fr";
const lang: Lang = language === "de" || language === "nl" || language === "fr" ? language : "en";

const KINDS: Record<string, Partial<Record<Lang, string>>> = {
  restaurant: { en: "Restaurant", de: "Restaurant", nl: "Restaurant", fr: "Restaurant" },
  fast_food: { en: "Fast food", de: "Imbiss", nl: "Snackbar", fr: "Restauration rapide" },
  cafe: { en: "Café", de: "Café", nl: "Café", fr: "Café" },
  bar: { en: "Bar", de: "Bar", nl: "Bar", fr: "Bar" },
  pub: { en: "Pub", de: "Kneipe", nl: "Kroeg", fr: "Pub" },
  biergarten: { en: "Beer garden", de: "Biergarten", nl: "Biertuin", fr: "Brasserie en plein air" },
  ice_cream: { en: "Ice cream", de: "Eisdiele", nl: "IJssalon", fr: "Glacier" },
  food_court: { en: "Food court", de: "Food Court", nl: "Foodcourt", fr: "Aire de restauration" },
  bakery: { en: "Bakery", de: "Bäckerei", nl: "Bakkerij", fr: "Boulangerie" },
  supermarket: { en: "Supermarket", de: "Supermarkt", nl: "Supermarkt", fr: "Supermarché" },
  convenience: {
    en: "Convenience store",
    de: "Lebensmittelgeschäft",
    nl: "Buurtwinkel",
    fr: "Supérette",
  },
  pharmacy: { en: "Pharmacy", de: "Apotheke", nl: "Apotheek", fr: "Pharmacie" },
  chemist: { en: "Drugstore", de: "Drogerie", nl: "Drogisterij", fr: "Droguerie" },
  fuel: { en: "Gas station", de: "Tankstelle", nl: "Tankstation", fr: "Station-service" },
  charging_station: {
    en: "Charging station",
    de: "Ladestation",
    nl: "Laadstation",
    fr: "Borne de recharge",
  },
  parking: { en: "Parking", de: "Parkplatz", nl: "Parkeerplaats", fr: "Parking" },
  hotel: { en: "Hotel", de: "Hotel", nl: "Hotel", fr: "Hôtel" },
  hostel: { en: "Hostel", de: "Hostel", nl: "Hostel", fr: "Auberge de jeunesse" },
  guest_house: { en: "Guest house", de: "Pension", nl: "Pension", fr: "Maison d'hôtes" },
  museum: { en: "Museum", de: "Museum", nl: "Museum", fr: "Musée" },
  place_of_worship: {
    en: "Place of worship",
    de: "Gotteshaus",
    nl: "Gebedshuis",
    fr: "Lieu de culte",
  },
  attraction: {
    en: "Attraction",
    de: "Sehenswürdigkeit",
    nl: "Bezienswaardigheid",
    fr: "Attraction",
  },
  hospital: { en: "Hospital", de: "Krankenhaus", nl: "Ziekenhuis", fr: "Hôpital" },
  station: { en: "Station", de: "Bahnhof", nl: "Station", fr: "Gare" },
  railway_station: { en: "Railway station", de: "Bahnhof", nl: "Station", fr: "Gare" },
  train_station: { en: "Railway station", de: "Bahnhof", nl: "Station", fr: "Gare" },
  bus_station: { en: "Bus station", de: "Busbahnhof", nl: "Busstation", fr: "Gare routière" },
  pier: { en: "Pier", de: "Seebrücke", nl: "Pier", fr: "Jetée" },
  board: {
    en: "Information board",
    de: "Infotafel",
    nl: "Informatiebord",
    fr: "Panneau d'information",
  },
  house: { en: "House", de: "Haus", nl: "Huis", fr: "Maison" },
  residential: { en: "Street", de: "Straße", nl: "Straat", fr: "Rue" },
  living_street: { en: "Street", de: "Spielstraße", nl: "Woonerf", fr: "Zone de rencontre" },
  pedestrian: {
    en: "Pedestrian street",
    de: "Fußgängerzone",
    nl: "Voetgangersgebied",
    fr: "Rue piétonne",
  },
  primary: { en: "Main road", de: "Hauptstraße", nl: "Hoofdweg", fr: "Route principale" },
  secondary: { en: "Road", de: "Straße", nl: "Weg", fr: "Route" },
  tertiary: { en: "Road", de: "Straße", nl: "Weg", fr: "Route" },
  unclassified: { en: "Road", de: "Straße", nl: "Weg", fr: "Route" },
  motorway: { en: "Motorway", de: "Autobahn", nl: "Snelweg", fr: "Autoroute" },
  city: { en: "City", de: "Stadt", nl: "Stad", fr: "Ville" },
  town: { en: "Town", de: "Stadt", nl: "Stad", fr: "Ville" },
  village: { en: "Village", de: "Dorf", nl: "Dorp", fr: "Village" },
  tram_stop: {
    en: "Tram stop",
    de: "Straßenbahnhaltestelle",
    nl: "Tramhalte",
    fr: "Arrêt de tram",
  },
  bus_stop: { en: "Bus stop", de: "Bushaltestelle", nl: "Bushalte", fr: "Arrêt de bus" },
  platform: { en: "Platform", de: "Bahnsteig", nl: "Perron", fr: "Quai" },
  stop_position: { en: "Stop", de: "Haltestelle", nl: "Halte", fr: "Arrêt" },
  halt: { en: "Railway halt", de: "Haltepunkt", nl: "Stopplaats", fr: "Halte ferroviaire" },
  subway_entrance: {
    en: "Metro entrance",
    de: "U-Bahn-Eingang",
    nl: "Metro-ingang",
    fr: "Entrée de métro",
  },
  atm: { en: "Cash machine", de: "Geldautomat", nl: "Pinautomaat", fr: "Distributeur" },
  toilets: { en: "Toilets", de: "Toiletten", nl: "Toiletten", fr: "Toilettes" },
  post_office: { en: "Post office", de: "Postfiliale", nl: "Postkantoor", fr: "Bureau de poste" },
  post_box: { en: "Post box", de: "Briefkasten", nl: "Brievenbus", fr: "Boîte aux lettres" },
  bank: { en: "Bank", de: "Bank", nl: "Bank", fr: "Banque" },
  viewpoint: { en: "Viewpoint", de: "Aussichtspunkt", nl: "Uitzichtpunt", fr: "Point de vue" },
  artwork: { en: "Artwork", de: "Kunstwerk", nl: "Kunstwerk", fr: "Œuvre d'art" },
  monument: { en: "Monument", de: "Denkmal", nl: "Monument", fr: "Monument" },
  memorial: { en: "Memorial", de: "Gedenkstätte", nl: "Gedenkteken", fr: "Mémorial" },
  castle: { en: "Castle", de: "Burg", nl: "Kasteel", fr: "Château" },
  townhall: { en: "Town hall", de: "Rathaus", nl: "Stadhuis", fr: "Hôtel de ville" },
  library: { en: "Library", de: "Bibliothek", nl: "Bibliotheek", fr: "Bibliothèque" },
  school: { en: "School", de: "Schule", nl: "School", fr: "École" },
  university: { en: "University", de: "Universität", nl: "Universiteit", fr: "Université" },
  clinic: { en: "Clinic", de: "Klinik", nl: "Kliniek", fr: "Clinique" },
  doctors: { en: "Doctor", de: "Arztpraxis", nl: "Huisarts", fr: "Médecin" },
  dentist: { en: "Dentist", de: "Zahnarzt", nl: "Tandarts", fr: "Dentiste" },
  police: { en: "Police", de: "Polizei", nl: "Politie", fr: "Police" },
  fire_station: {
    en: "Fire station",
    de: "Feuerwache",
    nl: "Brandweerkazerne",
    fr: "Caserne de pompiers",
  },
  bicycle_parking: {
    en: "Bicycle parking",
    de: "Fahrradparkplatz",
    nl: "Fietsenstalling",
    fr: "Parking vélos",
  },
  bicycle_rental: {
    en: "Bike rental",
    de: "Fahrradverleih",
    nl: "Fietsverhuur",
    fr: "Location de vélos",
  },
  taxi: { en: "Taxi rank", de: "Taxistand", nl: "Taxistandplaats", fr: "Station de taxis" },
  ferry_terminal: { en: "Ferry terminal", de: "Fähranleger", nl: "Veerhaven", fr: "Embarcadère" },
  park: { en: "Park", de: "Park", nl: "Park", fr: "Parc" },
  playground: { en: "Playground", de: "Spielplatz", nl: "Speeltuin", fr: "Aire de jeux" },
  zoo: { en: "Zoo", de: "Zoo", nl: "Dierentuin", fr: "Zoo" },
  gallery: { en: "Gallery", de: "Galerie", nl: "Galerie", fr: "Galerie" },
  theme_park: { en: "Theme park", de: "Freizeitpark", nl: "Pretpark", fr: "Parc d'attractions" },
  aquarium: { en: "Aquarium", de: "Aquarium", nl: "Aquarium", fr: "Aquarium" },
  theatre: { en: "Theatre", de: "Theater", nl: "Theater", fr: "Théâtre" },
  cinema: { en: "Cinema", de: "Kino", nl: "Bioscoop", fr: "Cinéma" },
  camp_site: { en: "Campsite", de: "Campingplatz", nl: "Camping", fr: "Camping" },
};

const CUISINES: Record<string, Partial<Record<Lang, string>>> = {
  regional: { en: "Regional", de: "Regional", nl: "Regionaal", fr: "Régionale" },
  german: { en: "German", de: "Deutsch", nl: "Duits", fr: "Allemande" },
  italian: { en: "Italian", de: "Italienisch", nl: "Italiaans", fr: "Italienne" },
  pizza: { en: "Pizza", de: "Pizza", nl: "Pizza", fr: "Pizza" },
  chinese: { en: "Chinese", de: "Chinesisch", nl: "Chinees", fr: "Chinoise" },
  asian: { en: "Asian", de: "Asiatisch", nl: "Aziatisch", fr: "Asiatique" },
  japanese: { en: "Japanese", de: "Japanisch", nl: "Japans", fr: "Japonaise" },
  sushi: { en: "Sushi", de: "Sushi", nl: "Sushi", fr: "Sushi" },
  thai: { en: "Thai", de: "Thailändisch", nl: "Thais", fr: "Thaïlandaise" },
  vietnamese: { en: "Vietnamese", de: "Vietnamesisch", nl: "Vietnamees", fr: "Vietnamienne" },
  indian: { en: "Indian", de: "Indisch", nl: "Indiaas", fr: "Indienne" },
  turkish: { en: "Turkish", de: "Türkisch", nl: "Turks", fr: "Turque" },
  kebab: { en: "Kebab", de: "Döner", nl: "Kebab", fr: "Kebab" },
  greek: { en: "Greek", de: "Griechisch", nl: "Grieks", fr: "Grecque" },
  french: { en: "French", de: "Französisch", nl: "Frans", fr: "Française" },
  spanish: { en: "Spanish", de: "Spanisch", nl: "Spaans", fr: "Espagnole" },
  mexican: { en: "Mexican", de: "Mexikanisch", nl: "Mexicaans", fr: "Mexicaine" },
  american: { en: "American", de: "Amerikanisch", nl: "Amerikaans", fr: "Américaine" },
  burger: { en: "Burgers", de: "Burger", nl: "Hamburgers", fr: "Burgers" },
  steak_house: { en: "Steakhouse", de: "Steakhaus", nl: "Steakhouse", fr: "Grill" },
  seafood: { en: "Seafood", de: "Fisch & Meeresfrüchte", nl: "Vis", fr: "Fruits de mer" },
  vegan: { en: "Vegan", de: "Vegan", nl: "Veganistisch", fr: "Végane" },
  vegetarian: { en: "Vegetarian", de: "Vegetarisch", nl: "Vegetarisch", fr: "Végétarienne" },
  coffee_shop: { en: "Coffee", de: "Kaffee", nl: "Koffie", fr: "Café" },
  cake: { en: "Cake", de: "Kuchen", nl: "Gebak", fr: "Pâtisserie" },
  ice_cream: { en: "Ice cream", de: "Eis", nl: "IJs", fr: "Glaces" },
  dutch: { en: "Dutch", de: "Niederländisch", nl: "Nederlands", fr: "Néerlandaise" },
  international: {
    en: "International",
    de: "International",
    nl: "Internationaal",
    fr: "Internationale",
  },
  lebanese: { en: "Lebanese", de: "Libanesisch", nl: "Libanees", fr: "Libanaise" },
  korean: { en: "Korean", de: "Koreanisch", nl: "Koreaans", fr: "Coréenne" },
};

const ATTRIBUTES = {
  vegetarian: {
    en: "Vegetarian options",
    de: "Vegetarische Gerichte",
    nl: "Vegetarische opties",
    fr: "Options végétariennes",
  },
  vegetarianOnly: {
    en: "Vegetarian",
    de: "Rein vegetarisch",
    nl: "Volledig vegetarisch",
    fr: "Végétarien",
  },
  vegan: {
    en: "Vegan options",
    de: "Vegane Gerichte",
    nl: "Veganistische opties",
    fr: "Options véganes",
  },
  veganOnly: { en: "Vegan", de: "Rein vegan", nl: "Volledig veganistisch", fr: "Végane" },
  glutenFree: {
    en: "Gluten-free options",
    de: "Glutenfrei",
    nl: "Glutenvrij",
    fr: "Options sans gluten",
  },
  outdoor: { en: "Outdoor seating", de: "Außenplätze", nl: "Terras", fr: "Terrasse" },
  takeaway: { en: "Takeaway", de: "Zum Mitnehmen", nl: "Afhalen", fr: "À emporter" },
  takeawayOnly: {
    en: "Takeaway only",
    de: "Nur zum Mitnehmen",
    nl: "Alleen afhalen",
    fr: "Uniquement à emporter",
  },
  delivery: { en: "Delivery", de: "Lieferung", nl: "Bezorging", fr: "Livraison" },
  deliveryOnly: {
    en: "Delivery only",
    de: "Nur Lieferung",
    nl: "Alleen bezorging",
    fr: "Livraison uniquement",
  },
  wifi: { en: "Wi-Fi", de: "WLAN", nl: "Wifi", fr: "Wi-Fi" },
  wifiFree: { en: "Free Wi-Fi", de: "Kostenloses WLAN", nl: "Gratis wifi", fr: "Wi-Fi gratuit" },
  cards: {
    en: "Cards accepted",
    de: "Kartenzahlung",
    nl: "Pinnen mogelijk",
    fr: "Cartes acceptées",
  },
  cashOnly: {
    en: "Cash only",
    de: "Nur Barzahlung",
    nl: "Alleen contant",
    fr: "Espèces uniquement",
  },
  noCash: { en: "No cash", de: "Keine Barzahlung", nl: "Geen contant geld", fr: "Pas d'espèces" },
  nonSmoking: { en: "Non-smoking", de: "Nichtraucher", nl: "Rookvrij", fr: "Non-fumeur" },
  accessibleToilet: {
    en: "Accessible toilet",
    de: "Rollstuhlgerechtes WC",
    nl: "Aangepast toilet",
    fr: "Toilettes accessibles",
  },
  toilets: { en: "Toilets", de: "Toiletten", nl: "Toiletten", fr: "Toilettes" },
  reservation: {
    en: "Reservations",
    de: "Reservierung möglich",
    nl: "Reserveren mogelijk",
    fr: "Réservation possible",
  },
  reservationRecommended: {
    en: "Reservation recommended",
    de: "Reservierung empfohlen",
    nl: "Reserveren aanbevolen",
    fr: "Réservation conseillée",
  },
  reservationRequired: {
    en: "Reservation required",
    de: "Reservierung nötig",
    nl: "Reserveren verplicht",
    fr: "Réservation obligatoire",
  },
  noReservation: {
    en: "No reservations",
    de: "Keine Reservierung",
    nl: "Niet reserveren",
    fr: "Sans réservation",
  },
} satisfies Record<string, Record<Lang, string>>;

function humanize(value: string): string {
  const text = value.replaceAll("_", " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "amenity=fast_food" → "Imbiss" */
export function kindLabel(category: string | undefined): string | undefined {
  const value = category?.split("=")[1];
  if (!value || value === "yes") return undefined;
  const known = KINDS[value]?.[lang];
  if (known) return known;
  // boundary=political, place=… etc. say nothing useful; other languages get no raw English
  if (lang !== "en" || /^(political|administrative|yes|no)$/.test(value)) return undefined;
  return humanize(value);
}

/** "regional;german" → "Regional, Deutsch" */
export function cuisineLabel(cuisine: string | undefined): string | undefined {
  if (!cuisine) return undefined;
  return cuisine
    .split(";")
    .map((c) => c.trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((c) => CUISINES[c]?.[lang] ?? humanize(c))
    .join(", ");
}

export interface Attribute {
  key: keyof typeof ATTRIBUTES;
  icon: string;
  label: string;
}

/** Notable features of a place from its OSM tags, most useful first. */
export function placeAttributes(tags: Record<string, string>): Attribute[] {
  const out: Attribute[] = [];
  const add = (key: keyof typeof ATTRIBUTES, icon: string) =>
    out.push({ key, icon, label: ATTRIBUTES[key][lang] });
  const yes = (v: string | undefined) => v === "yes" || v === "limited" || v === "designated";

  if (tags["diet:vegan"] === "only") add("veganOnly", "leaf");
  else if (yes(tags["diet:vegan"])) add("vegan", "leaf");
  if (tags["diet:vegetarian"] === "only") add("vegetarianOnly", "leaf");
  else if (yes(tags["diet:vegetarian"])) add("vegetarian", "leaf");
  if (yes(tags["diet:gluten_free"])) add("glutenFree", "leaf");
  // yes, or where: terrace, garden, sidewalk, pedestrian_zone, …
  if (tags.outdoor_seating && tags.outdoor_seating !== "no") add("outdoor", "sun");
  if (tags.takeaway === "only") add("takeawayOnly", "bag");
  else if (yes(tags.takeaway)) add("takeaway", "bag");
  // yes, or the hours it delivers ("Mo-Su 17:00-22:00")
  if (tags.delivery === "only") add("deliveryOnly", "bike");
  else if (yes(tags.delivery) || /\d/.test(tags.delivery ?? "")) add("delivery", "bike");
  if (tags.reservation === "required") add("reservationRequired", "calendar");
  else if (tags.reservation === "recommended") add("reservationRecommended", "calendar");
  else if (tags.reservation === "yes") add("reservation", "calendar");
  else if (tags.reservation === "no") add("noReservation", "calendar");
  if (["wlan", "yes", "wifi"].includes(tags.internet_access ?? "")) {
    add(tags["internet_access:fee"] === "no" ? "wifiFree" : "wifi", "wifi");
  }
  const cards =
    yes(tags["payment:credit_cards"]) ||
    yes(tags["payment:debit_cards"]) ||
    yes(tags["payment:contactless"]);
  if (cards) add("cards", "card");
  if (tags["payment:cash"] === "no") add("noCash", "card");
  else if (
    !cards &&
    (tags["payment:credit_cards"] === "no" || tags["payment:debit_cards"] === "no") &&
    yes(tags["payment:cash"])
  ) {
    add("cashOnly", "card");
  }
  if (tags.smoking === "no") add("nonSmoking", "info");
  if (yes(tags["toilets:wheelchair"])) add("accessibleToilet", "wheelchair");
  return out;
}

const SERVES_FOOD = /^amenity=(restaurant|cafe|fast_food|bar|pub|biergarten|ice_cream|food_court)$/;

/** Restaurants, cafés, bars and the like: the places a menu link belongs to. */
export function servesFood(category: string | undefined): boolean {
  return !!category && SERVES_FOOD.test(category);
}

/** A web address from a tag: http(s), or a bare domain ("example.com/karte"); else undefined. */
export function webUrl(value: string | undefined): string | undefined {
  const v = value?.split(";")[0]?.trim();
  if (!v) return undefined;
  if (/^https?:\/\/[^\s/]+/i.test(v)) return v;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(v)) return `https://${v}`;
  return undefined;
}

/**
 * The link to a place's menu, if it is mapped: `website:menu` (wiki: Key:website:menu). Other
 * spellings (menu:url, url:menu) are on a handful of places in our region and not in the index.
 */
export function menuUrl(tags: Record<string, string>): string | undefined {
  return webUrl(tags["website:menu"]);
}

import { language } from "../lib/i18n.ts";

/**
 * Human labels for OSM tag values (place types, cuisines) and place attributes.
 * Kept out of the UI dictionary in i18n.ts because there are many and they are data, not
 * UI copy. Unknown values fall back to a humanized form of the raw value in English and are
 * left out in German and Dutch (an English word in a German list looks broken).
 */

type Lang = "en" | "de" | "nl";
const lang: Lang = language === "de" || language === "nl" ? language : "en";

const KINDS: Record<string, Partial<Record<Lang, string>>> = {
  restaurant: { en: "Restaurant", de: "Restaurant", nl: "Restaurant" },
  fast_food: { en: "Fast food", de: "Imbiss", nl: "Snackbar" },
  cafe: { en: "Café", de: "Café", nl: "Café" },
  bar: { en: "Bar", de: "Bar", nl: "Bar" },
  pub: { en: "Pub", de: "Kneipe", nl: "Kroeg" },
  biergarten: { en: "Beer garden", de: "Biergarten", nl: "Biertuin" },
  ice_cream: { en: "Ice cream", de: "Eisdiele", nl: "IJssalon" },
  food_court: { en: "Food court", de: "Food Court", nl: "Foodcourt" },
  bakery: { en: "Bakery", de: "Bäckerei", nl: "Bakkerij" },
  supermarket: { en: "Supermarket", de: "Supermarkt", nl: "Supermarkt" },
  convenience: { en: "Convenience store", de: "Lebensmittelgeschäft", nl: "Buurtwinkel" },
  pharmacy: { en: "Pharmacy", de: "Apotheke", nl: "Apotheek" },
  chemist: { en: "Drugstore", de: "Drogerie", nl: "Drogisterij" },
  fuel: { en: "Gas station", de: "Tankstelle", nl: "Tankstation" },
  charging_station: { en: "Charging station", de: "Ladestation", nl: "Laadstation" },
  parking: { en: "Parking", de: "Parkplatz", nl: "Parkeerplaats" },
  hotel: { en: "Hotel", de: "Hotel", nl: "Hotel" },
  hostel: { en: "Hostel", de: "Hostel", nl: "Hostel" },
  guest_house: { en: "Guest house", de: "Pension", nl: "Pension" },
  museum: { en: "Museum", de: "Museum", nl: "Museum" },
  place_of_worship: { en: "Place of worship", de: "Gotteshaus", nl: "Gebedshuis" },
  attraction: { en: "Attraction", de: "Sehenswürdigkeit", nl: "Bezienswaardigheid" },
  hospital: { en: "Hospital", de: "Krankenhaus", nl: "Ziekenhuis" },
  station: { en: "Station", de: "Bahnhof", nl: "Station" },
  railway_station: { en: "Railway station", de: "Bahnhof", nl: "Station" },
  train_station: { en: "Railway station", de: "Bahnhof", nl: "Station" },
  bus_station: { en: "Bus station", de: "Busbahnhof", nl: "Busstation" },
  pier: { en: "Pier", de: "Seebrücke", nl: "Pier" },
  board: { en: "Information board", de: "Infotafel", nl: "Informatiebord" },
  house: { en: "House", de: "Haus", nl: "Huis" },
  residential: { en: "Street", de: "Straße", nl: "Straat" },
  living_street: { en: "Street", de: "Spielstraße", nl: "Woonerf" },
  pedestrian: { en: "Pedestrian street", de: "Fußgängerzone", nl: "Voetgangersgebied" },
  primary: { en: "Main road", de: "Hauptstraße", nl: "Hoofdweg" },
  secondary: { en: "Road", de: "Straße", nl: "Weg" },
  tertiary: { en: "Road", de: "Straße", nl: "Weg" },
  unclassified: { en: "Road", de: "Straße", nl: "Weg" },
  motorway: { en: "Motorway", de: "Autobahn", nl: "Snelweg" },
  city: { en: "City", de: "Stadt", nl: "Stad" },
  town: { en: "Town", de: "Stadt", nl: "Stad" },
  village: { en: "Village", de: "Dorf", nl: "Dorp" },
  tram_stop: { en: "Tram stop", de: "Straßenbahnhaltestelle", nl: "Tramhalte" },
  bus_stop: { en: "Bus stop", de: "Bushaltestelle", nl: "Bushalte" },
  platform: { en: "Platform", de: "Bahnsteig", nl: "Perron" },
  stop_position: { en: "Stop", de: "Haltestelle", nl: "Halte" },
  halt: { en: "Railway halt", de: "Haltepunkt", nl: "Stopplaats" },
  subway_entrance: { en: "Metro entrance", de: "U-Bahn-Eingang", nl: "Metro-ingang" },
  atm: { en: "Cash machine", de: "Geldautomat", nl: "Pinautomaat" },
  toilets: { en: "Toilets", de: "Toiletten", nl: "Toiletten" },
  post_office: { en: "Post office", de: "Postfiliale", nl: "Postkantoor" },
  post_box: { en: "Post box", de: "Briefkasten", nl: "Brievenbus" },
  bank: { en: "Bank", de: "Bank", nl: "Bank" },
  viewpoint: { en: "Viewpoint", de: "Aussichtspunkt", nl: "Uitzichtpunt" },
  artwork: { en: "Artwork", de: "Kunstwerk", nl: "Kunstwerk" },
  monument: { en: "Monument", de: "Denkmal", nl: "Monument" },
  memorial: { en: "Memorial", de: "Gedenkstätte", nl: "Gedenkteken" },
  castle: { en: "Castle", de: "Burg", nl: "Kasteel" },
  townhall: { en: "Town hall", de: "Rathaus", nl: "Stadhuis" },
  library: { en: "Library", de: "Bibliothek", nl: "Bibliotheek" },
  school: { en: "School", de: "Schule", nl: "School" },
  university: { en: "University", de: "Universität", nl: "Universiteit" },
  clinic: { en: "Clinic", de: "Klinik", nl: "Kliniek" },
  doctors: { en: "Doctor", de: "Arztpraxis", nl: "Huisarts" },
  dentist: { en: "Dentist", de: "Zahnarzt", nl: "Tandarts" },
  police: { en: "Police", de: "Polizei", nl: "Politie" },
  fire_station: { en: "Fire station", de: "Feuerwache", nl: "Brandweerkazerne" },
  bicycle_parking: { en: "Bicycle parking", de: "Fahrradparkplatz", nl: "Fietsenstalling" },
  bicycle_rental: { en: "Bike rental", de: "Fahrradverleih", nl: "Fietsverhuur" },
  taxi: { en: "Taxi rank", de: "Taxistand", nl: "Taxistandplaats" },
  ferry_terminal: { en: "Ferry terminal", de: "Fähranleger", nl: "Veerhaven" },
  park: { en: "Park", de: "Park", nl: "Park" },
  playground: { en: "Playground", de: "Spielplatz", nl: "Speeltuin" },
  zoo: { en: "Zoo", de: "Zoo", nl: "Dierentuin" },
  theatre: { en: "Theatre", de: "Theater", nl: "Theater" },
  cinema: { en: "Cinema", de: "Kino", nl: "Bioscoop" },
  camp_site: { en: "Campsite", de: "Campingplatz", nl: "Camping" },
};

const CUISINES: Record<string, Partial<Record<Lang, string>>> = {
  regional: { en: "Regional", de: "Regional", nl: "Regionaal" },
  german: { en: "German", de: "Deutsch", nl: "Duits" },
  italian: { en: "Italian", de: "Italienisch", nl: "Italiaans" },
  pizza: { en: "Pizza", de: "Pizza", nl: "Pizza" },
  chinese: { en: "Chinese", de: "Chinesisch", nl: "Chinees" },
  asian: { en: "Asian", de: "Asiatisch", nl: "Aziatisch" },
  japanese: { en: "Japanese", de: "Japanisch", nl: "Japans" },
  sushi: { en: "Sushi", de: "Sushi", nl: "Sushi" },
  thai: { en: "Thai", de: "Thailändisch", nl: "Thais" },
  vietnamese: { en: "Vietnamese", de: "Vietnamesisch", nl: "Vietnamees" },
  indian: { en: "Indian", de: "Indisch", nl: "Indiaas" },
  turkish: { en: "Turkish", de: "Türkisch", nl: "Turks" },
  kebab: { en: "Kebab", de: "Döner", nl: "Kebab" },
  greek: { en: "Greek", de: "Griechisch", nl: "Grieks" },
  french: { en: "French", de: "Französisch", nl: "Frans" },
  spanish: { en: "Spanish", de: "Spanisch", nl: "Spaans" },
  mexican: { en: "Mexican", de: "Mexikanisch", nl: "Mexicaans" },
  american: { en: "American", de: "Amerikanisch", nl: "Amerikaans" },
  burger: { en: "Burgers", de: "Burger", nl: "Hamburgers" },
  steak_house: { en: "Steakhouse", de: "Steakhaus", nl: "Steakhouse" },
  seafood: { en: "Seafood", de: "Fisch & Meeresfrüchte", nl: "Vis" },
  vegan: { en: "Vegan", de: "Vegan", nl: "Veganistisch" },
  vegetarian: { en: "Vegetarian", de: "Vegetarisch", nl: "Vegetarisch" },
  coffee_shop: { en: "Coffee", de: "Kaffee", nl: "Koffie" },
  cake: { en: "Cake", de: "Kuchen", nl: "Gebak" },
  ice_cream: { en: "Ice cream", de: "Eis", nl: "IJs" },
  dutch: { en: "Dutch", de: "Niederländisch", nl: "Nederlands" },
  international: { en: "International", de: "International", nl: "Internationaal" },
  lebanese: { en: "Lebanese", de: "Libanesisch", nl: "Libanees" },
  korean: { en: "Korean", de: "Koreanisch", nl: "Koreaans" },
};

const ATTRIBUTES = {
  vegetarian: { en: "Vegetarian options", de: "Vegetarische Gerichte", nl: "Vegetarische opties" },
  vegetarianOnly: { en: "Vegetarian", de: "Rein vegetarisch", nl: "Volledig vegetarisch" },
  vegan: { en: "Vegan options", de: "Vegane Gerichte", nl: "Veganistische opties" },
  veganOnly: { en: "Vegan", de: "Rein vegan", nl: "Volledig veganistisch" },
  glutenFree: { en: "Gluten-free options", de: "Glutenfrei", nl: "Glutenvrij" },
  outdoor: { en: "Outdoor seating", de: "Außenplätze", nl: "Terras" },
  takeaway: { en: "Takeaway", de: "Zum Mitnehmen", nl: "Afhalen" },
  delivery: { en: "Delivery", de: "Lieferung", nl: "Bezorging" },
  wifi: { en: "Wi-Fi", de: "WLAN", nl: "Wifi" },
  wifiFree: { en: "Free Wi-Fi", de: "Kostenloses WLAN", nl: "Gratis wifi" },
  cards: { en: "Cards accepted", de: "Kartenzahlung", nl: "Pinnen mogelijk" },
  cashOnly: { en: "Cash only", de: "Nur Barzahlung", nl: "Alleen contant" },
  noCash: { en: "No cash", de: "Keine Barzahlung", nl: "Geen contant geld" },
  nonSmoking: { en: "Non-smoking", de: "Nichtraucher", nl: "Rookvrij" },
  accessibleToilet: {
    en: "Accessible toilet",
    de: "Rollstuhlgerechtes WC",
    nl: "Aangepast toilet",
  },
  toilets: { en: "Toilets", de: "Toiletten", nl: "Toiletten" },
  reservation: { en: "Reservations", de: "Reservierung möglich", nl: "Reserveren mogelijk" },
  reservationRequired: {
    en: "Reservation required",
    de: "Reservierung nötig",
    nl: "Reserveren verplicht",
  },
  noReservation: { en: "No reservations", de: "Keine Reservierung", nl: "Niet reserveren" },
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
  if (yes(tags.outdoor_seating)) add("outdoor", "sun");
  if (yes(tags.takeaway) || tags.takeaway === "only") add("takeaway", "bag");
  if (yes(tags.delivery)) add("delivery", "bike");
  if (tags.reservation === "required") add("reservationRequired", "calendar");
  else if (tags.reservation === "yes" || tags.reservation === "recommended")
    add("reservation", "calendar");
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

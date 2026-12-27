import { label, type RequiredLanguageId } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";

/**
 * What a place offers (vegan food, seats outside, card payment) and its links, from its OSM
 * tags. The labels work like those in osmLabels.ts ("attribute.vegan" in locales/<lang>.json),
 * but only cards and lists need them, not the first screen (docs/development.md#performance-budgets).
 */

type Lang = RequiredLanguageId;

export const ATTRIBUTES = {
  vegetarian: {
    en: "Vegetarian options",
    de: "Vegetarische Gerichte",
    nl: "Vegetarische opties",
    fr: "Options végétariennes",
    tr: "Vejetaryen seçenekler",
    ar: "خيارات نباتية",
  },
  vegetarianOnly: {
    en: "Vegetarian",
    de: "Rein vegetarisch",
    nl: "Volledig vegetarisch",
    fr: "Végétarien",
    tr: "Tamamen vejetaryen",
    ar: "نباتي بالكامل",
  },
  vegan: {
    en: "Vegan options",
    de: "Vegane Gerichte",
    nl: "Veganistische opties",
    fr: "Options véganes",
    tr: "Vegan seçenekler",
    ar: "خيارات نباتية صرفة",
  },
  veganOnly: {
    en: "Vegan",
    de: "Rein vegan",
    nl: "Volledig veganistisch",
    fr: "Végane",
    tr: "Tamamen vegan",
    ar: "نباتي صرف بالكامل",
  },
  glutenFree: {
    en: "Gluten-free options",
    de: "Glutenfrei",
    nl: "Glutenvrij",
    fr: "Options sans gluten",
    tr: "Glütensiz seçenekler",
    ar: "خيارات خالية من الغلوتين",
  },
  outdoor: {
    en: "Outdoor seating",
    de: "Außenplätze",
    nl: "Terras",
    fr: "Terrasse",
    tr: "Açık hava oturma alanı",
    ar: "جلسات خارجية",
  },
  takeaway: {
    en: "Takeaway",
    de: "Zum Mitnehmen",
    nl: "Afhalen",
    fr: "À emporter",
    tr: "Paket servis",
    ar: "طلبات خارجية",
  },
  takeawayOnly: {
    en: "Takeaway only",
    de: "Nur zum Mitnehmen",
    nl: "Alleen afhalen",
    fr: "Uniquement à emporter",
    tr: "Yalnızca paket servis",
    ar: "طلبات خارجية فقط",
  },
  delivery: {
    en: "Delivery",
    de: "Lieferung",
    nl: "Bezorging",
    fr: "Livraison",
    tr: "Eve teslimat",
    ar: "توصيل",
  },
  deliveryOnly: {
    en: "Delivery only",
    de: "Nur Lieferung",
    nl: "Alleen bezorging",
    fr: "Livraison uniquement",
    tr: "Yalnızca eve teslimat",
    ar: "توصيل فقط",
  },
  wifi: { en: "Wi-Fi", de: "WLAN", nl: "Wifi", fr: "Wi-Fi", tr: "Wi-Fi", ar: "واي فاي" },
  wifiFree: {
    en: "Free Wi-Fi",
    de: "Kostenloses WLAN",
    nl: "Gratis wifi",
    fr: "Wi-Fi gratuit",
    tr: "Ücretsiz Wi-Fi",
    ar: "واي فاي مجاني",
  },
  cards: {
    en: "Cards accepted",
    de: "Kartenzahlung",
    nl: "Pinnen mogelijk",
    fr: "Cartes acceptées",
    tr: "Kartla ödeme",
    ar: "الدفع بالبطاقة",
  },
  cashOnly: {
    en: "Cash only",
    de: "Nur Barzahlung",
    nl: "Alleen contant",
    fr: "Espèces uniquement",
    tr: "Sadece nakit",
    ar: "نقدًا فقط",
  },
  noCash: {
    en: "No cash",
    de: "Keine Barzahlung",
    nl: "Geen contant geld",
    fr: "Pas d'espèces",
    tr: "Nakit kabul edilmez",
    ar: "لا يُقبل الدفع نقدًا",
  },
  nonSmoking: {
    en: "Non-smoking",
    de: "Nichtraucher",
    nl: "Rookvrij",
    fr: "Non-fumeur",
    tr: "Sigara içilmez",
    ar: "ممنوع التدخين",
  },
  toilets: {
    en: "Toilets",
    de: "Toiletten",
    nl: "Toiletten",
    fr: "Toilettes",
    tr: "Tuvalet",
    ar: "دورات مياه",
  },
  reservation: {
    en: "Reservations accepted",
    de: "Reservierung möglich",
    nl: "Reserveren mogelijk",
    fr: "Réservation possible",
    tr: "Rezervasyon yapılabilir",
    ar: "الحجز متاح",
  },
  reservationRecommended: {
    en: "Reservation recommended",
    de: "Reservierung empfohlen",
    nl: "Reserveren aanbevolen",
    fr: "Réservation conseillée",
    tr: "Rezervasyon önerilir",
    ar: "يُنصح بالحجز",
  },
  reservationRequired: {
    en: "Reservation required",
    de: "Reservierung nötig",
    nl: "Reserveren verplicht",
    fr: "Réservation obligatoire",
    tr: "Rezervasyon gerekli",
    ar: "الحجز مطلوب",
  },
  noReservation: {
    en: "No reservations",
    de: "Keine Reservierung",
    nl: "Niet reserveren",
    fr: "Sans réservation",
    tr: "Rezervasyon yapılmaz",
    ar: "بدون حجز",
  },
  dogs: {
    en: "Dogs welcome",
    de: "Hunde erlaubt",
    nl: "Honden welkom",
    fr: "Chiens acceptés",
    tr: "Köpek girebilir",
    ar: "الكلاب مسموح بها",
  },
  dogsLeashed: {
    en: "Dogs on a lead",
    de: "Hunde an der Leine",
    nl: "Honden aan de lijn",
    fr: "Chiens tenus en laisse",
    tr: "Köpekler tasmalı",
    ar: "الكلاب بمقود",
  },
  dogsOutside: {
    en: "Dogs outside only",
    de: "Hunde nur draußen",
    nl: "Honden alleen buiten",
    fr: "Chiens en extérieur uniquement",
    tr: "Köpekler yalnızca dışarıda",
    ar: "الكلاب في الخارج فقط",
  },
  noDogs: {
    en: "No dogs",
    de: "Keine Hunde",
    nl: "Geen honden",
    fr: "Chiens interdits",
    tr: "Köpek giremez",
    ar: "ممنوع دخول الكلاب",
  },
  changingTable: {
    en: "Baby changing table",
    de: "Wickeltisch",
    nl: "Luiertafel",
    fr: "Table à langer",
    tr: "Bebek bakım masası",
    ar: "طاولة تغيير حفاضات",
  },
} satisfies Record<string, Record<Lang, string>>;

export interface Attribute {
  key: keyof typeof ATTRIBUTES;
  icon: string;
  label: string;
}

/** Notable features of a place from its OSM tags, most useful first. */
export function placeAttributes(
  tags: Record<string, string>,
  hasReservationLink = false,
): Attribute[] {
  const out: Attribute[] = [];
  const add = (key: keyof typeof ATTRIBUTES, icon: string) =>
    out.push({ key, icon, label: label(ATTRIBUTES[key], `attribute.${key}`) });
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
  else if (tags.reservation === undefined && hasReservationLink) add("reservation", "calendar");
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
  if (tags.dog === "leashed") add("dogsLeashed", "paw");
  else if (tags.dog === "outside") add("dogsOutside", "paw");
  else if (tags.dog === "no") add("noDogs", "paw");
  else if (yes(tags.dog) || tags.dog === "unleashed") add("dogs", "paw");
  if (yes(tags.changing_table)) add("changingTable", "baby");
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

/** A table reservation page, never a claim about free tables. See Android's Reservations.kt. */
export function reservationUrl(place: Place): URL | undefined {
  if (!servesFood(place.category)) return;
  const policy = place.tags?.reservation;
  // Don't override "no" or a restriction such as members_only.
  if (policy !== undefined && !["yes", "recommended", "required"].includes(policy)) return;
  for (const key of ["reservation:website", "website:reservation", "website:booking"]) {
    const value = webUrl(place.tags?.[key]);
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.hostname.includes(".") && !url.username && !url.password) return url;
    } catch {
      // A malformed tag needn't hide a usable alternative.
    }
  }
}

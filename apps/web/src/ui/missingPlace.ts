import { label, type RequiredLanguageId } from "../lib/i18n.ts";
import { type NoteHours, parseMenuLink } from "./reportNote.ts";

/**
 * "Add a missing place": what the user tells about a shop, practice or café the map lacks,
 * and the OpenStreetMap note made of it (ADR 0006). The note suggests the tags, so a mapper
 * who knows the spot can add the place without looking anything up. Android ports this file
 * (core/text/MissingPlace.kt): keep both in step.
 */

export type KindGroup = "shop" | "health" | "food" | "other";

export interface MissingKind {
  id: string;
  group: KindGroup;
  /** The tags a mapper would set (OSM wiki); none for "something else". */
  tags: Array<[string, string]>;
  /** In the required languages; the others' are in locales/<lang>.json ("missingKind.bakery"). */
  label: Record<RequiredLanguageId, string>;
}

/** Common kinds of places people miss, in the order of the picker. */
export const MISSING_KINDS: MissingKind[] = [
  {
    id: "supermarket",
    group: "shop",
    tags: [["shop", "supermarket"]],
    label: {
      en: "Supermarket",
      de: "Supermarkt",
      nl: "Supermarkt",
      fr: "Supermarché",
      tr: "Süpermarket",
      ar: "سوبرماركت",
    },
  },
  {
    id: "bakery",
    group: "shop",
    tags: [["shop", "bakery"]],
    label: {
      en: "Bakery",
      de: "Bäckerei",
      nl: "Bakkerij",
      fr: "Boulangerie",
      tr: "Fırın",
      ar: "مخبز",
    },
  },
  {
    id: "butcher",
    group: "shop",
    tags: [["shop", "butcher"]],
    label: {
      en: "Butcher",
      de: "Metzgerei",
      nl: "Slagerij",
      fr: "Boucherie",
      tr: "Kasap",
      ar: "ملحمة",
    },
  },
  {
    id: "kiosk",
    group: "shop",
    tags: [["shop", "kiosk"]],
    label: { en: "Kiosk", de: "Kiosk", nl: "Kiosk", fr: "Kiosque", tr: "Büfe", ar: "كشك" },
  },
  {
    id: "clothes",
    group: "shop",
    tags: [["shop", "clothes"]],
    label: {
      en: "Clothes shop",
      de: "Bekleidungsgeschäft",
      nl: "Kledingwinkel",
      fr: "Magasin de vêtements",
      tr: "Giyim mağazası",
      ar: "متجر ملابس",
    },
  },
  {
    id: "hairdresser",
    group: "shop",
    tags: [["shop", "hairdresser"]],
    label: {
      en: "Hairdresser",
      de: "Friseur",
      nl: "Kapper",
      fr: "Coiffeur",
      tr: "Kuaför",
      ar: "مصفف شعر",
    },
  },
  {
    id: "beauty",
    group: "shop",
    tags: [["shop", "beauty"]],
    label: {
      en: "Beauty salon",
      de: "Kosmetikstudio",
      nl: "Schoonheidssalon",
      fr: "Institut de beauté",
      tr: "Güzellik salonu",
      ar: "صالون تجميل",
    },
  },
  {
    id: "florist",
    group: "shop",
    tags: [["shop", "florist"]],
    label: {
      en: "Florist",
      de: "Blumenladen",
      nl: "Bloemist",
      fr: "Fleuriste",
      tr: "Çiçekçi",
      ar: "محل زهور",
    },
  },
  {
    id: "optician",
    group: "shop",
    tags: [["shop", "optician"]],
    label: {
      en: "Optician",
      de: "Optiker",
      nl: "Opticien",
      fr: "Opticien",
      tr: "Optik",
      ar: "محل نظارات",
    },
  },
  {
    id: "electronics",
    group: "shop",
    tags: [["shop", "electronics"]],
    label: {
      en: "Electronics shop",
      de: "Elektronikgeschäft",
      nl: "Elektronicawinkel",
      fr: "Magasin d'électronique",
      tr: "Elektronik mağazası",
      ar: "متجر إلكترونيات",
    },
  },
  {
    id: "car_repair",
    group: "shop",
    tags: [["shop", "car_repair"]],
    label: {
      en: "Car repair",
      de: "Autowerkstatt",
      nl: "Garage",
      fr: "Garage automobile",
      tr: "Oto tamirci",
      ar: "ورشة سيارات",
    },
  },
  {
    id: "shop",
    group: "shop",
    tags: [["shop", "yes"]],
    label: {
      en: "Other shop",
      de: "Anderes Geschäft",
      nl: "Andere winkel",
      fr: "Autre magasin",
      tr: "Diğer mağaza",
      ar: "متجر آخر",
    },
  },
  {
    id: "doctor",
    group: "health",
    tags: [
      ["amenity", "doctors"],
      ["healthcare", "doctor"],
    ],
    label: {
      en: "Doctor's practice",
      de: "Arztpraxis",
      nl: "Huisartsenpraktijk",
      fr: "Cabinet médical",
      tr: "Doktor muayenehanesi",
      ar: "عيادة طبيب",
    },
  },
  {
    id: "dentist",
    group: "health",
    tags: [
      ["amenity", "dentist"],
      ["healthcare", "dentist"],
    ],
    label: {
      en: "Dentist",
      de: "Zahnarzt",
      nl: "Tandarts",
      fr: "Dentiste",
      tr: "Diş hekimi",
      ar: "طبيب أسنان",
    },
  },
  {
    id: "physiotherapist",
    group: "health",
    tags: [["healthcare", "physiotherapist"]],
    label: {
      en: "Physiotherapist",
      de: "Physiotherapie",
      nl: "Fysiotherapeut",
      fr: "Kinésithérapeute",
      tr: "Fizyoterapist",
      ar: "معالج فيزيائي",
    },
  },
  {
    id: "psychotherapist",
    group: "health",
    tags: [["healthcare", "psychotherapist"]],
    label: {
      en: "Psychotherapist",
      de: "Psychotherapie",
      nl: "Psychotherapeut",
      fr: "Psychothérapeute",
      tr: "Psikoterapist",
      ar: "معالج نفسي",
    },
  },
  {
    id: "pharmacy",
    group: "health",
    tags: [
      ["amenity", "pharmacy"],
      ["healthcare", "pharmacy"],
    ],
    label: {
      en: "Pharmacy",
      de: "Apotheke",
      nl: "Apotheek",
      fr: "Pharmacie",
      tr: "Eczane",
      ar: "صيدلية",
    },
  },
  {
    id: "veterinary",
    group: "health",
    tags: [["amenity", "veterinary"]],
    label: {
      en: "Veterinarian",
      de: "Tierarzt",
      nl: "Dierenarts",
      fr: "Vétérinaire",
      tr: "Veteriner",
      ar: "طبيب بيطري",
    },
  },
  {
    id: "restaurant",
    group: "food",
    tags: [["amenity", "restaurant"]],
    label: {
      en: "Restaurant",
      de: "Restaurant",
      nl: "Restaurant",
      fr: "Restaurant",
      tr: "Restoran",
      ar: "مطعم",
    },
  },
  {
    id: "cafe",
    group: "food",
    tags: [["amenity", "cafe"]],
    label: { en: "Café", de: "Café", nl: "Café", fr: "Café", tr: "Kafe", ar: "مقهى" },
  },
  {
    id: "fast_food",
    group: "food",
    tags: [["amenity", "fast_food"]],
    label: {
      en: "Fast food",
      de: "Imbiss",
      nl: "Snackbar",
      fr: "Restauration rapide",
      tr: "Hızlı yemek",
      ar: "وجبات سريعة",
    },
  },
  {
    id: "bar",
    group: "food",
    tags: [["amenity", "bar"]],
    label: {
      en: "Bar or pub",
      de: "Bar oder Kneipe",
      nl: "Bar of kroeg",
      fr: "Bar",
      tr: "Bar",
      ar: "بار",
    },
  },
  {
    id: "ice_cream",
    group: "food",
    tags: [["amenity", "ice_cream"]],
    label: {
      en: "Ice cream",
      de: "Eisdiele",
      nl: "IJssalon",
      fr: "Glacier",
      tr: "Dondurmacı",
      ar: "محل مثلجات",
    },
  },
  {
    id: "office",
    group: "other",
    tags: [["office", "yes"]],
    label: {
      en: "Office or company",
      de: "Büro oder Firma",
      nl: "Kantoor of bedrijf",
      fr: "Bureau ou entreprise",
      tr: "Ofis veya şirket",
      ar: "مكتب أو شركة",
    },
  },
  {
    id: "fitness",
    group: "other",
    tags: [["leisure", "fitness_centre"]],
    label: {
      en: "Gym",
      de: "Fitnessstudio",
      nl: "Sportschool",
      fr: "Salle de sport",
      tr: "Spor salonu",
      ar: "صالة رياضية",
    },
  },
  {
    id: "other",
    group: "other",
    tags: [],
    label: {
      en: "Something else",
      de: "Etwas anderes",
      nl: "Iets anders",
      fr: "Autre chose",
      tr: "Başka bir şey",
      ar: "شيء آخر",
    },
  },
];

export function kindName(kind: MissingKind): string {
  return label(kind.label, `missingKind.${kind.id}`);
}

/**
 * The longest each field takes: together they stay under the service's 1000 characters, but for
 * picked hours that are different on every day (the form looks at the whole note then).
 */
export const MISSING_MAX = { name: 80, hours: 100, website: 150, phone: 30, note: 300 } as const;

export interface MissingPlace {
  name: string;
  kind: MissingKind;
  hours?: string;
  /** Hours from the picker, beside the words or instead of them. */
  picked?: NoteHours;
  website?: string;
  phone?: string;
  note?: string;
}

/** The words around the user's, in their language. */
export interface MissingNoteLabels {
  /** "Missing place" */
  title: string;
  /** "Kind" */
  kind: string;
  /** "Opening hours" */
  hours: string;
  /** "Opening hours not known for" */
  unknown: string;
  /** "Suggested tags" */
  tags: string;
}

/** One line: what is typed into a field goes on one line of the note (a tag is one line). */
const line = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();

/** A phone number as typed, else undefined: digits with the usual separators, at least five. */
export function parsePhone(input: string | undefined): string | undefined {
  const value = line(input);
  if (!value || value.length > MISSING_MAX.phone) return undefined;
  if (!/^\+?[\d ()./-]+$/.test(value)) return undefined;
  return (value.match(/\d/g) ?? []).length >= 5 ? value : undefined;
}

/** A website as typed (with or without https://), else undefined. */
export function parseWebsite(input: string | undefined): string | undefined {
  const link = parseMenuLink(line(input));
  if (!link || link.length > MISSING_MAX.website) return undefined;
  // a name or password before the host (an e-mail address typed here becomes one): never in a
  // public note
  if (/^https?:\/\/[^/?#]*@/i.test(link)) return undefined;
  return link;
}

/** Why the form can't be sent yet, or undefined. */
export function missingPlaceProblem(
  place: Partial<MissingPlace>,
): "name" | "kind" | "note" | "website" | "phone" | undefined {
  if (line(place.name).length < 2) return "name";
  if (!place.kind) return "kind";
  // "something else" needs a word on what it is
  if (place.kind.tags.length === 0 && line(place.note).length < 3) return "note";
  if (line(place.website) && !parseWebsite(place.website)) return "website";
  if (line(place.phone) && !parsePhone(place.phone)) return "phone";
  return undefined;
}

/**
 * The note: what the user said, in their words and language (a local mapper reads it), then
 * the tags it suggests, one per line as an editor's text view takes them. Typed opening hours stay
 * words ("Mo–Fr 8–18 Uhr" isn't the tag's syntax, a mapper writes that), picked ones are a tag.
 */
export function missingPlaceNoteText(place: MissingPlace, labels: MissingNoteLabels): string {
  const name = line(place.name).slice(0, MISSING_MAX.name);
  const hours = line(place.hours).slice(0, MISSING_MAX.hours);
  const note = (place.note ?? "").trim().slice(0, MISSING_MAX.note);
  const website = parseWebsite(place.website);
  const phone = parsePhone(place.phone);
  const told = [
    `${labels.title}: ${name}`,
    place.kind.tags.length ? `${labels.kind}: ${kindName(place.kind)}` : undefined,
    hours ? `${labels.hours}: ${hours}` : undefined,
    place.picked?.unknown ? `${labels.unknown}: ${place.picked.unknown}` : undefined,
    note || undefined,
  ];
  const tags = [
    `name=${name}`,
    ...place.kind.tags.map(([k, v]) => `${k}=${v}`),
    website ? `website=${website}` : undefined,
    phone ? `phone=${phone}` : undefined,
    place.picked?.value ? `opening_hours=${place.picked.value}` : undefined,
  ];
  return [...told.filter(Boolean), "", `${labels.tags}:`, ...tags.filter(Boolean)].join("\n");
}

/**
 * What the apps call a kind of place they have no word of their own for ("Blumengeschäft"), from
 * OpenStreetMap's id-tagging-schema (ISC licence, src/parse/presets.LICENSE.md):
 *   node apps/ask/scripts/kind-names.ts <the unpacked npm package> > apps/ask/src/kind-names.json
 */
import { readFileSync } from "node:fs";
import { KIND_KEYS, kindsOf } from "../src/places.ts";

/** The apps' languages (docs/i18n.md). */
const LANGUAGES = "en de nl fr tr ar es it pl pt cs da sv".split(" ");
/** Kinds that say more about another tag: a mosque is `amenity=place_of_worship` + `religion=muslim`. */
const DETAILS = ["religion", "water", "tower:type", "castle_type", "recycling_type"];
/** What the schema has no name for, or a clumsy one: our own kinds, and a sport wherever it is done. */
const OWN: Record<string, Record<string, string>> = {
  en: {
    "leisure=bbq": "Barbecue",
    "leisure=climbing": "Climbing",
    "leisure=skatepark": "Skatepark",
    "rental=boat": "Boat rental",
    "rental=ski": "Ski rental",
    "rental=sled": "Sledge rental",
    "rental=snowboard": "Snowboard rental",
    "sport=basketball": "Basketball",
    "sport=climbing": "Climbing",
    "sport=skateboard": "Skateboarding",
    "sport=soccer": "Football",
    "sport=swimming": "Swimming",
    "sport=table_tennis": "Table tennis",
    "sport=tennis": "Tennis",
    "religion=christian": "Church",
    "religion=muslim": "Mosque",
    "religion=jewish": "Synagogue",
    "tower:type=observation": "Observation tower",
    "water=river": "River",
  },
  de: {
    "leisure=bbq": "Grillplatz",
    "leisure=climbing": "Klettern",
    "leisure=skatepark": "Skatepark",
    "rental=boat": "Bootsverleih",
    "rental=ski": "Skiverleih",
    "rental=sled": "Schlittenverleih",
    "rental=snowboard": "Snowboardverleih",
    "sport=basketball": "Basketball",
    "sport=climbing": "Klettern",
    "sport=skateboard": "Skateboard",
    "sport=soccer": "Fußball",
    "sport=swimming": "Schwimmen",
    "sport=table_tennis": "Tischtennis",
    "sport=tennis": "Tennis",
    "religion=christian": "Kirche",
    "religion=muslim": "Moschee",
    "religion=jewish": "Synagoge",
    "tower:type=observation": "Aussichtsturm",
    "water=river": "Fluss",
  },
  nl: {
    "leisure=bbq": "Barbecueplek",
    "leisure=climbing": "Klimmen",
    "leisure=skatepark": "Skatepark",
    "rental=boat": "Bootverhuur",
    "rental=ski": "Skiverhuur",
    "rental=sled": "Sleeverhuur",
    "rental=snowboard": "Snowboardverhuur",
    "sport=basketball": "Basketbal",
    "sport=climbing": "Klimmen",
    "sport=skateboard": "Skateboarden",
    "sport=soccer": "Voetbal",
    "sport=swimming": "Zwemmen",
    "sport=table_tennis": "Tafeltennis",
    "sport=tennis": "Tennis",
    "religion=christian": "Kerk",
    "religion=muslim": "Moskee",
    "religion=jewish": "Synagoge",
    "tower:type=observation": "Uitkijktoren",
    "water=river": "Rivier",
  },
  fr: {
    "leisure=bbq": "Barbecue",
    "leisure=climbing": "Escalade",
    "leisure=skatepark": "Skatepark",
    "rental=boat": "Location de bateaux",
    "rental=ski": "Location de skis",
    "rental=sled": "Location de luges",
    "rental=snowboard": "Location de snowboards",
    "sport=basketball": "Basket",
    "sport=climbing": "Escalade",
    "sport=skateboard": "Skateboard",
    "sport=soccer": "Football",
    "sport=swimming": "Natation",
    "sport=table_tennis": "Tennis de table",
    "sport=tennis": "Tennis",
    "religion=christian": "Église",
    "religion=muslim": "Mosquée",
    "religion=jewish": "Synagogue",
    "tower:type=observation": "Tour d’observation",
    "water=river": "Rivière",
  },
  tr: {
    "leisure=bbq": "Mangal yeri",
    "leisure=climbing": "Tırmanış",
    "leisure=skatepark": "Kaykay parkı",
    "rental=boat": "Tekne kiralama",
    "rental=ski": "Kayak kiralama",
    "rental=sled": "Kızak kiralama",
    "rental=snowboard": "Snowboard kiralama",
    "sport=basketball": "Basketbol",
    "sport=climbing": "Tırmanış",
    "sport=skateboard": "Kaykay",
    "sport=soccer": "Futbol",
    "sport=swimming": "Yüzme",
    "sport=table_tennis": "Masa tenisi",
    "sport=tennis": "Tenis",
    "religion=christian": "Kilise",
    "religion=muslim": "Cami",
    "religion=jewish": "Sinagog",
    "tower:type=observation": "Seyir kulesi",
    "water=river": "Nehir",
  },
  ar: {
    "leisure=bbq": "مكان شواء",
    "leisure=climbing": "تسلق",
    "leisure=skatepark": "ساحة تزلج",
    "rental=boat": "تأجير قوارب",
    "rental=ski": "تأجير زلاجات",
    "rental=sled": "تأجير مزالج",
    "rental=snowboard": "تأجير ألواح تزلج",
    "sport=basketball": "كرة السلة",
    "sport=climbing": "تسلق",
    "sport=skateboard": "التزلج على اللوح",
    "sport=soccer": "كرة القدم",
    "sport=swimming": "سباحة",
    "sport=table_tennis": "تنس الطاولة",
    "sport=tennis": "تنس",
    "religion=christian": "كنيسة",
    "religion=muslim": "مسجد",
    "religion=jewish": "كنيس",
    "tower:type=observation": "برج مراقبة",
    "water=river": "نهر",
  },
};

const folder = process.argv[2];
if (!folder) {
  console.error("kind-names.ts <the unpacked npm package>");
  process.exit(2);
}
const json = (file: string) => JSON.parse(readFileSync(`${folder}/dist/${file}`, "utf8"));
const presets = json("presets.json") as Record<string, { tags: Record<string, string> }>;
const keys: readonly string[] = KIND_KEYS;

/** The kind a preset is the name of. */
function kindOf(tags: Record<string, string>): string | undefined {
  const pairs = Object.entries(tags).filter(([k]) => keys.includes(k));
  const [first] = pairs;
  const detail = pairs.find(([k]) => DETAILS.includes(k));
  const [key, value] =
    pairs.length === 1 && Object.keys(tags).length === 1
      ? (first as [string, string])
      : (Object.keys(tags).length === 2 && detail) || [];
  if (!key || !value || value === "*" || value === "yes") return undefined;
  const kind = `${key}=${value}`;
  // (roads and the like are no places)
  return kindsOf(tags).includes(kind) || DETAILS.includes(key) ? kind : undefined;
}

const out: Record<string, Record<string, string>> = {};
for (const language of LANGUAGES) {
  const names = json(`translations/${language}.json`)[language].presets.presets as Record<
    string,
    { name?: string }
  >;
  const mine: Record<string, string> = { ...OWN[language] };
  for (const [id, { tags }] of Object.entries(presets)) {
    const kind = kindOf(tags);
    const name = names[id]?.name;
    // "Café / Bar (indoor)": one short name
    if (kind && name) mine[kind] ??= name.replace(/\s*(\(.*| \/ .*)$/, "").trim() || name;
  }
  out[language] = Object.fromEntries(Object.entries(mine).sort(([a], [b]) => (a < b ? -1 : 1)));
}
console.log(JSON.stringify(out, null, 2));

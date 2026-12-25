/**
 * The names of kinds of places in the languages people ask in, from OpenStreetMap's
 * id-tagging-schema (ISC licence, https://github.com/openstreetmap/id-tagging-schema):
 *   node apps/ask/scripts/presets.ts <the unpacked npm package> > apps/ask/src/parse/presets.json
 * Only names, not the search terms: those are loose ("beer" for a pub).
 */
import { readFileSync } from "node:fs";
import { fold } from "../src/extract/match.ts";
import { KIND_KEYS, kindsOf } from "../src/places.ts";

/** First come, first served: a word that means two things in two languages goes to the first. */
const LANGUAGES = "de en fr nl it cs da sl es pl pt sv tr hr".split(" ");
/** Kinds that nobody looks for, or whose name is an everyday word ("Platz", "Weg", "Stein"). */
const LEFT_OUT = new RegExp(
  "^(place|playground|emergency)=|" +
    "^natural=(?!beach|bay|cave_entrance|cliff|geyser|glacier|hot_spring|peak|volcano)|" +
    "^railway=(?!station|halt|tram_stop)|^man_made=(?!observatory|lighthouse|windmill|watermill|tower|pier)|" +
    "^historic=(?!archaeological|castle|church|city_gate|citywalls|fort|manor|memorial|monastery|monument|ruins|ship|tomb)|" +
    "^craft=(?!brewery|carpenter|confectionery|electrician|key_cutter|locksmith|photographer|pottery|shoemaker|tailor|watchmaker|winery|plumber|distillery|goldsmith|dressmaker)|" +
    "^leisure=(common|garden|sports_hall|outdoor_seating|indoor|resort|bleachers|track|slipway|bandstand)$|" +
    "^(sport|club|office|healthcare|shop|amenity|leisure|tourism)=(yes|multi|vacant|street_lamp|table|chair|dressing_room|" +
    "loading_dock|lounge|lounger|shelter|parking_space|bench|clock|letter_box|baking_oven|watering_place|water_point|mortuary|" +
    "funeral_hall|studio|gambling|courthouse|exhibition_centre|lavoir|apartment|information|artwork|company|newspaper|" +
    "foundation|ngo|surveyor|bag|bed|psychic|esoteric|radiotechnics|rental|video|wigs|money_lender|anime|gas)$",
);
/** Words of everyday language, food on menus ("Chai" is a French winery), and the town of Liège. */
const EVERYDAY = new Set(
  "water top tour tours spring source medium expert radio solar sad kort vand tal ton bade market delo rev gran col bahn envoi liege kunst fyr vez vik koy kir spa bad rost usni optimist general office shop store platz place point spot center centre zentrum chai grill gril plaza bay".split(
    " ",
  ),
);

interface Preset {
  tags: Record<string, string>;
  addTags?: Record<string, string>;
  searchable?: boolean;
  matchScore?: number;
  name?: string;
  aliases?: string[];
}
const folder = process.argv[2];
if (!folder) {
  console.error("presets.ts <the unpacked npm package>");
  process.exit(2);
}
const json = (file: string) => JSON.parse(readFileSync(`${folder}/dist/${file}`, "utf8"));
const presets = json("presets.json") as Record<string, Preset>;
const words = (s: string) =>
  fold(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ");

const out = new Map<string, { kind: string; language: string }>();
for (const language of LANGUAGES) {
  const names = json(`translations/${language}.json`)[language].presets.presets as Record<
    string,
    { name?: string; aliases?: string[] }
  >;
  const mine = new Map<string, Set<string>>();
  for (const [id, preset] of Object.entries(presets)) {
    const tags = Object.entries(preset.tags);
    const [key, value] = tags[0] ?? ["", ""];
    const kind = `${key}=${value}`;
    if (tags.length !== 1 || value === "*" || preset.searchable === false) continue;
    if (!(KIND_KEYS as readonly string[]).includes(key) || LEFT_OUT.test(kind)) continue;
    if (!kindsOf({ [key]: value }).length) continue;
    const t = names[id];
    const all = [t?.name ?? "", ...(t?.aliases ?? [])];
    for (const name of all.flatMap((n) => n.split(/\s*[/,(]\s*/))) {
      const w = words(name);
      if (w.length < 3 || w.split(" ").length > 4 || EVERYDAY.has(w)) continue;
      mine.set(w, (mine.get(w) ?? new Set()).add(kind));
    }
  }
  for (const [w, kinds] of mine) {
    const [kind] = kinds;
    if (kind && kinds.size === 1 && !out.has(w)) out.set(w, { kind, language });
  }
}
const byKind: Record<string, string[]> = {};
for (const [w, { kind }] of out) byKind[kind] = [...(byKind[kind] ?? []), w];
const sorted = Object.entries(byKind).sort(([a], [b]) => (a < b ? -1 : 1));
console.log(
  `{\n${sorted.map(([k, w]) => `  ${JSON.stringify(k)}: ${JSON.stringify(w.join("|"))}`).join(",\n")}\n}`,
);

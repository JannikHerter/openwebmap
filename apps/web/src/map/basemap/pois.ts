/**
 * Which POIs the map shows, in which POI category (its colour), from which zoom, with which
 * icon (ADR 0015, docs/map-style.md). A kind that is not in POI_KINDS is not drawn: the tiles
 * also carry trees, street lamps, crossings and the like.
 *
 * Kinds are Protomaps' `kind` (the OSM tag value, whatever the key); `kind_detail` carries the
 * cuisine, religion or sport and picks a more specific icon (DETAIL_ICONS).
 *
 * Icons are `<set>:<name>`: maki (Mapbox Maki), temaki (Temaki), carto (OpenStreetMap Carto),
 * all CC0 (an `owm/` set of our own drawings would go next to them; none was needed so far).
 * Files: apps/web/map-icons/<set>/.
 */
import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  MapGeoJSONFeature,
} from "maplibre-gl";
import type { Palette, PoiCategory } from "./palette.ts";
import { POI_COLORS } from "./palette.ts";

/** Tier → the zoom a POI of that tier appears from. */
export const TIER_ZOOM = { 1: 13, 2: 15, 3: 16, 4: 17 } as const;
export type Tier = keyof typeof TIER_ZOOM;

/** POIs without a name are shown only from this zoom, and only kinds marked `unnamed`. */
export const UNNAMED_ZOOM = 17;

export interface PoiKind {
  category: PoiCategory;
  tier: Tier;
  /** `null`: a label without an icon (large named areas such as forests). */
  icon: string | null;
  /** Worth showing without a name (toilets, playgrounds, drinking water, ATM, parking). */
  unnamed?: boolean;
  /**
   * Which POI layer has the kind: the basemap's (`pois`, the default), the extra one
   * (EXTRA_POI_LAYER: offices, healthcare and playgrounds, scripts/data/extra-pois.ts) or
   * both: the extra layer also has the Overture places OSM lacks, as the tag of their category
   * (scripts/data/overture-categories.ts), and unnamed toilet areas. Each layer's
   * expressions list only its kinds to keep the style small.
   */
  layer?: "extra" | "both";
}

const k = (category: PoiCategory, tier: Tier, icon: string | null, unnamed = false): PoiKind => ({
  category,
  tier,
  icon,
  ...(unnamed ? { unnamed } : {}),
});

/** A kind of the extra POI layer only (PoiKind.layer). */
const x = (category: PoiCategory, tier: Tier, icon: string | null, unnamed = false): PoiKind => ({
  ...k(category, tier, icon, unnamed),
  layer: "extra",
});
/** A kind both POI layers have (PoiKind.layer). */
const b = (category: PoiCategory, tier: Tier, icon: string | null, unnamed = false): PoiKind => ({
  ...k(category, tier, icon, unnamed),
  layer: "both",
});

export const POI_KINDS: Record<string, PoiKind> = {
  // Food & drink
  restaurant: b("food", 3, "maki:restaurant"),
  cafe: b("food", 3, "maki:cafe"),
  fast_food: b("food", 3, "maki:fast-food"),
  bar: b("food", 3, "maki:bar"),
  pub: b("food", 3, "maki:beer"),
  biergarten: b("food", 3, "maki:beer"),
  hookah_lounge: b("food", 4, "maki:bar"),
  ice_cream: b("food", 3, "maki:ice-cream"),
  food_court: k("food", 3, "maki:restaurant"),
  canteen: b("food", 4, "maki:restaurant"),

  // Shopping
  supermarket: b("shopping", 2, "carto:shop/supermarket"),
  department_store: b("shopping", 2, "carto:shop/department_store"),
  mall: b("shopping", 2, "temaki:shopping_mall"),
  marketplace: b("shopping", 3, "carto:shop/marketplace"),
  convenience: b("shopping", 3, "maki:convenience"),
  bakery: b("shopping", 3, "maki:bakery"),
  butcher: b("shopping", 3, "carto:shop/butcher"),
  kiosk: k("shopping", 4, "carto:shop/newsagent"),
  newsagent: b("shopping", 4, "carto:shop/newsagent"),
  pastry: k("shopping", 4, "maki:bakery"),
  confectionery: b("shopping", 4, "maki:confectionery"),
  chocolate: b("shopping", 4, "temaki:chocolate"),
  deli: b("shopping", 4, "carto:shop/deli"),
  cheese: b("shopping", 4, "carto:shop/deli"),
  greengrocer: b("shopping", 4, "carto:shop/greengrocer"),
  health_food: b("shopping", 4, "carto:shop/greengrocer"),
  seafood: b("shopping", 4, "carto:shop/seafood"),
  beverages: k("shopping", 4, "carto:shop/beverages"),
  alcohol: b("shopping", 4, "maki:alcohol-shop"),
  wine: k("shopping", 4, "maki:alcohol-shop"),
  coffee: k("shopping", 4, "carto:shop/coffee"),
  tea: k("shopping", 4, "carto:shop/tea"),
  spices: b("shopping", 4, "temaki:spice_bottle"),
  tobacco: b("shopping", 4, "carto:shop/tobacco"),
  "e-cigarette": b("shopping", 4, "carto:shop/tobacco"),
  clothes: b("shopping", 4, "maki:clothing-store"),
  fashion_accessories: b("shopping", 4, "temaki:fashion_accessories"),
  shoes: b("shopping", 4, "maki:shoe"),
  bag: b("shopping", 4, "carto:shop/bag"),
  leather: b("shopping", 4, "carto:shop/bag"),
  jewelry: b("shopping", 4, "maki:jewelry-store"),
  jeweller: k("shopping", 4, "maki:jewelry-store"),
  watches: b("shopping", 4, "maki:watch"),
  boutique: b("shopping", 4, "maki:clothing-store"),
  second_hand: b("shopping", 4, "carto:shop/second_hand"),
  charity: k("shopping", 4, "carto:shop/charity"),
  variety_store: b("shopping", 4, "carto:shop/variety_store"),
  gift: b("shopping", 4, "maki:gift"),
  books: b("shopping", 4, "temaki:book_store"),
  stationery: b("shopping", 4, "carto:shop/stationery"),
  toys: b("shopping", 4, "carto:shop/toys"),
  games: k("shopping", 4, "temaki:dice"),
  video_games: b("shopping", 4, "carto:shop/video_games"),
  music: b("shopping", 4, "carto:shop/music"),
  musical_instrument: b("shopping", 4, "carto:shop/musical_instrument"),
  art: b("shopping", 4, "carto:shop/art"),
  antiques: b("shopping", 4, "temaki:vase"),
  frame: b("shopping", 4, "temaki:portrait_framed"),
  photo: b("shopping", 4, "carto:shop/photo"),
  florist: b("shopping", 4, "maki:florist"),
  garden_centre: b("shopping", 3, "maki:garden-centre"),
  furniture: b("shopping", 4, "maki:furniture"),
  interior_decoration: b("shopping", 4, "carto:shop/interior_decoration"),
  houseware: b("shopping", 4, "carto:shop/houseware"),
  kitchen: b("shopping", 4, "temaki:kitchen_sink"),
  bed: b("shopping", 4, "carto:shop/bed"),
  carpet: b("shopping", 4, "carto:shop/carpet"),
  curtain: k("shopping", 4, "temaki:curtains"),
  lighting: b("shopping", 4, "temaki:desk_lamp"),
  fabric: b("shopping", 4, "carto:shop/fabric"),
  sewing: k("shopping", 4, "temaki:needle_and_spool"),
  hardware: b("shopping", 4, "maki:hardware"),
  doityourself: b("shopping", 3, "carto:shop/diy"),
  paint: b("shopping", 4, "carto:shop/paint"),
  trade: b("shopping", 4, "carto:shop/trade"),
  wholesale: b("shopping", 4, "carto:shop/trade"),
  electronics: b("shopping", 4, "carto:shop/electronics"),
  hifi: b("shopping", 4, "carto:shop/hifi"),
  computer: b("shopping", 4, "carto:shop/computer"),
  mobile_phone: b("shopping", 4, "maki:mobile-phone"),
  appliance: b("shopping", 4, "carto:shop/electronics"),
  chemist: b("shopping", 4, "carto:shop/chemist"),
  cosmetics: b("shopping", 4, "temaki:lipstick"),
  perfumery: b("shopping", 4, "carto:shop/perfumery"),
  optician: b("shopping", 4, "maki:optician"),
  sports: b("shopping", 4, "carto:shop/sports"),
  outdoor: b("shopping", 4, "carto:shop/outdoor"),
  bicycle: b("shopping", 4, "maki:bicycle"),
  pet: b("shopping", 4, "carto:shop/pet"),
  ticket: k("shopping", 4, "carto:shop/ticket"),
  car: b("shopping", 4, "carto:shop/car"),
  car_parts: b("shopping", 4, "carto:shop/car_parts"),
  tyres: b("shopping", 4, "carto:shop/tyres"),
  motorcycle: b("shopping", 4, "carto:shop/motorcycle"),
  baby_goods: b("shopping", 4, "maki:shop"),
  bathroom_furnishing: k("shopping", 4, "maki:shop"),
  cannabis: k("shopping", 4, "maki:shop"),
  erotic: k("shopping", 4, "maki:shop"),
  general: k("shopping", 4, "maki:shop"),
  retail: k("shopping", 4, "maki:shop"),
  // the most-named kinds that weren't drawn (region, 2026-12)
  farm: k("shopping", 4, "carto:shop/greengrocer"),
  agrarian: k("shopping", 4, "maki:garden-centre"),
  electrical: k("shopping", 4, "carto:shop/electronics"),
  tiles: b("shopping", 4, "maki:shop"),
  flooring: b("shopping", 4, "carto:shop/carpet"),
  fireplace: k("shopping", 4, "maki:shop"),
  window_blind: b("shopping", 4, "temaki:curtains"),
  fishing: b("shopping", 4, "carto:shop/outdoor"),
  caravan: k("shopping", 4, "carto:shop/car"),
  rental: k("shopping", 4, "maki:shop"),
  lottery: b("shopping", 4, "temaki:dice"),
  pottery: k("shopping", 4, "temaki:vase"),

  // Services
  hairdresser: b("services", 4, "carto:shop/hairdresser"),
  beauty: b("services", 4, "temaki:beauty_salon"),
  massage: b("services", 4, "carto:shop/massage"),
  tattoo: b("services", 4, "temaki:tattoo_machine"),
  tanning_salon: b("services", 4, "temaki:tanning"),
  laundry: b("services", 4, "maki:laundry"),
  dry_cleaning: b("services", 4, "maki:laundry"),
  bank: b("services", 3, "maki:bank"),
  atm: k("services", 4, "temaki:atm", true),
  bureau_de_change: k("services", 4, "carto:amenity/bureau_de_change"),
  money_transfer: b("services", 4, "temaki:money_hand"),
  pawnbroker: k("services", 4, "temaki:money_hand"),
  post_office: k("services", 3, "maki:post"),
  travel_agency: b("services", 4, "carto:shop/travel_agency"),
  copyshop: k("services", 4, "carto:shop/copyshop"),
  estate_agent: b("services", 4, "temaki:real_estate_agency"),
  funeral_directors: b("services", 4, "maki:cemetery"),
  locksmith: b("services", 4, "temaki:lock"),
  key_cutter: k("services", 4, "temaki:lock"),
  shoe_repair: k("services", 4, "temaki:hammer_shoe"),
  shoemaker: b("services", 4, "temaki:hammer_shoe"),
  tailor: b("services", 4, "temaki:needle_and_spool"),
  dressmaker: k("services", 4, "temaki:needle_and_spool"),
  photographer: k("services", 4, "carto:shop/photo"),
  electronics_repair: k("services", 4, "temaki:tools"),
  repair: k("services", 4, "temaki:tools"),
  pet_grooming: b("services", 4, "temaki:pet_grooming"),
  storage_rental: k("services", 4, "temaki:storage_rental"),
  coworking_space: b("services", 4, "temaki:briefcase"),
  bookmaker: k("services", 4, "carto:shop/bookmaker"),
  // crafts
  // (b: Overture's trades too, scripts/data/overture-categories.ts)
  carpenter: b("services", 4, "temaki:toolbox"),
  joiner: k("services", 4, "temaki:toolbox"),
  electrician: b("services", 4, "temaki:bulb"),
  plumber: b("services", 4, "temaki:plumber"),
  painter: b("services", 4, "maki:paint"),
  glaziery: k("services", 4, "temaki:window"),
  window_construction: k("services", 4, "temaki:window"),
  upholsterer: k("services", 4, "temaki:toolbox"),
  metal_construction: k("services", 4, "temaki:anvil"),
  stonemason: k("services", 4, "temaki:toolbox"),
  gardener: b("services", 4, "temaki:plant"),
  hvac: b("services", 4, "temaki:toolbox"),
  roofer: b("services", 4, "temaki:toolbox"),
  goldsmith: b("services", 4, "maki:jewelry-store"),
  watchmaker: k("services", 4, "maki:watch"),
  craft: b("services", 4, "temaki:toolbox"),
  builder: b("services", 4, "temaki:toolbox"),
  tiler: b("services", 4, "temaki:toolbox"),
  handicraft: k("services", 4, "temaki:toolbox"),
  blacksmith: k("services", 4, "temaki:anvil"),
  printer: k("services", 4, "carto:shop/copyshop"),
  winery: b("services", 4, "maki:alcohol-shop"),
  brewery: b("services", 4, "maki:beer"),
  distillery: b("services", 4, "maki:alcohol-shop"),
  caterer: b("services", 4, "maki:restaurant"),
  funeral_hall: k("services", 4, "maki:cemetery"),
  animal_boarding: k("services", 4, "maki:dog-park"),
  animal_shelter: k("services", 4, "maki:dog-park"),
  // offices: office=* (the extra POI layer, scripts/data/extra-pois.ts)
  company: x("services", 4, "temaki:briefcase"),
  insurance: x("services", 4, "temaki:briefcase_shield"),
  health_insurance: x("services", 4, "temaki:briefcase_shield"),
  lawyer: x("services", 4, "temaki:lawyer"),
  notary: x("services", 4, "temaki:lawyer"),
  tax_advisor: x("services", 4, "temaki:accounting"),
  accountant: x("services", 4, "temaki:accounting"),
  financial_advisor: x("services", 4, "temaki:accounting"),
  financial: x("services", 4, "temaki:accounting"),
  property_management: x("services", 4, "temaki:real_estate_agency"),
  travel_agent: x("services", 4, "carto:shop/travel_agency"),
  telecommunication: b("services", 4, "maki:mobile-phone"),
  energy_supplier: x("services", 4, "temaki:bulb"),
  moving_company: x("services", 4, "temaki:truck"),
  logistics: x("services", 4, "temaki:truck"),
  coworking: x("services", 4, "temaki:briefcase"),
  it: x("services", 4, "temaki:briefcase"),
  architect: x("services", 4, "temaki:briefcase"),
  engineer: x("services", 4, "temaki:briefcase"),
  surveyor: x("services", 4, "temaki:briefcase"),
  consulting: x("services", 4, "temaki:briefcase"),
  advertising_agency: x("services", 4, "temaki:briefcase"),
  graphic_design: b("services", 4, "temaki:briefcase"),
  construction_company: x("services", 4, "temaki:briefcase"),
  security: x("services", 4, "temaki:briefcase"),
  newspaper: x("services", 4, "temaki:briefcase"),
  publisher: x("services", 4, "temaki:briefcase"),
  translator: x("services", 4, "temaki:briefcase"),
  association: x("services", 4, "temaki:briefcase"),
  ngo: x("services", 4, "temaki:briefcase"),
  foundation: x("services", 4, "temaki:briefcase"),
  union: x("services", 4, "temaki:briefcase"),
  political_party: x("services", 4, "temaki:briefcase"),
  cooperative: x("services", 4, "temaki:briefcase"),

  // Health
  hospital: b("health", 1, "maki:hospital"),
  clinic: b("health", 3, "maki:doctor"),
  doctors: b("health", 3, "maki:doctor"),
  pharmacy: b("health", 3, "maki:pharmacy"),
  dentist: b("health", 4, "maki:dentist"),
  veterinary: b("health", 4, "maki:veterinary"),
  physiotherapist: b("health", 4, "temaki:physiotherapist"),
  hearing_aids: b("health", 4, "temaki:hearing_aid"),
  medical_supply: b("health", 4, "carto:shop/medical_supply"),
  nursing_home: k("health", 4, "temaki:social_facility"),
  // healthcare=* without an amenity (the extra POI layer, scripts/data/extra-pois.ts)
  doctor: x("health", 3, "maki:doctor"),
  physician: x("health", 3, "maki:doctor"),
  centre: x("health", 3, "maki:doctor"),
  psychotherapist: x("health", 4, "maki:doctor"),
  alternative: x("health", 4, "maki:doctor"),
  podiatrist: b("health", 4, "maki:doctor"),
  podologist: x("health", 4, "maki:doctor"),
  speech_therapist: x("health", 4, "maki:doctor"),
  occupational_therapist: x("health", 4, "temaki:physiotherapist"),
  therapist: x("health", 4, "temaki:physiotherapist"),
  rehabilitation: x("health", 4, "temaki:physiotherapist"),
  counselling: x("health", 4, "maki:doctor"),
  midwife: x("health", 4, "maki:doctor"),
  birthing_centre: x("health", 4, "maki:doctor"),
  laboratory: x("health", 4, "maki:doctor"),
  optometrist: x("health", 4, "maki:optician"),
  audiologist: x("health", 4, "temaki:hearing_aid"),
  blood_donation: x("health", 4, "maki:blood-bank"),
  hospice: x("health", 4, "temaki:social_facility"),

  // Public & emergency
  fire_station: k("public", 2, "maki:fire-station"),
  police: k("public", 2, "maki:police"),
  townhall: k("public", 2, "maki:town-hall"),
  courthouse: k("public", 3, "temaki:courthouse"),
  community_centre: k("public", 3, "carto:amenity/community_centre"),
  social_centre: k("public", 4, "carto:amenity/community_centre"),
  social_facility: k("public", 4, "temaki:social_facility"),
  public_building: k("public", 3, "maki:town-hall"),
  embassy: k("public", 3, "maki:embassy"),
  prison: k("public", 3, "maki:prison"),
  ranger_station: k("public", 3, "maki:ranger-station"),
  toilets: b("public", 4, "maki:toilet", true),
  drinking_water: k("public", 4, "maki:drinking-water", true),
  recycling: k("public", 4, "maki:recycling"),
  // offices of the state: office=* (the extra POI layer)
  government: x("public", 3, "maki:town-hall"),
  employment_agency: x("public", 3, "maki:town-hall"),
  diplomatic: x("public", 3, "maki:embassy"),
  chamber: x("public", 4, "maki:town-hall"),
  religion: x("public", 4, "maki:place-of-worship"),
  parish: x("public", 4, "maki:place-of-worship"),

  // Education
  university: b("education", 1, "maki:college"),
  college: k("education", 2, "maki:college"),
  school: k("education", 2, "maki:school"),
  library: k("education", 3, "maki:library"),
  kindergarten: k("education", 3, "temaki:playhouse"),
  childcare: k("education", 4, "temaki:playhouse"),
  music_school: b("education", 4, "maki:music"),
  language_school: b("education", 4, "maki:school"),
  driving_school: b("education", 4, "maki:car"),
  dancing_school: k("education", 4, "carto:leisure/dance"),
  prep_school: k("education", 4, "maki:school"),
  research_institute: b("education", 4, "maki:college"),
  // office=* (the extra POI layer)
  educational_institution: x("education", 4, "maki:school"),
  research: x("education", 4, "maki:college"),

  // Culture & sights
  attraction: k("culture", 2, "maki:attraction"),
  castle: k("culture", 1, "maki:castle"),
  palace: k("culture", 2, "maki:castle"),
  palais: k("culture", 3, "maki:castle"),
  fort: k("culture", 2, "carto:historic/fort"),
  manor: k("culture", 3, "carto:historic/manor"),
  city_gate: k("culture", 3, "carto:historic/city_gate"),
  monastery: k("culture", 2, "maki:place-of-worship"),
  place_of_worship: b("culture", 2, "maki:place-of-worship"),
  monument: k("culture", 2, "maki:monument"),
  memorial: k("culture", 4, "carto:historic/memorial"),
  artwork: k("culture", 4, "carto:tourism/artwork"),
  ruins: k("culture", 3, "temaki:ruins"),
  archaeological_site: k("culture", 3, "carto:historic/archaeological_site"),
  museum: k("culture", 2, "maki:museum"),
  gallery: k("culture", 3, "maki:art-gallery"),
  arts_centre: k("culture", 3, "carto:amenity/arts_centre"),
  theatre: k("culture", 2, "maki:theatre"),
  cinema: b("culture", 2, "maki:cinema"),
  events_venue: k("culture", 3, "maki:theatre"),
  conference_centre: k("culture", 4, "maki:town-hall"),
  nightclub: b("culture", 4, "maki:nightclub"),
  casino: b("culture", 3, "maki:casino"),
  amusement_arcade: b("culture", 4, "carto:leisure/amusement_arcade"),
  adult_gaming_centre: k("culture", 4, "carto:leisure/amusement_arcade"),
  escape_game: b("culture", 4, "temaki:dice"),
  bowling_alley: b("culture", 3, "maki:bowling-alley"),
  dance: b("culture", 4, "carto:leisure/dance"),
  studio: k("culture", 4, "maki:music"),
  gambling: k("culture", 4, "temaki:dice"),
  zoo: k("culture", 1, "maki:zoo"),
  theme_park: k("culture", 1, "maki:amusement-park"),
  aquarium: k("culture", 2, "maki:aquarium"),
  viewpoint: k("culture", 2, "maki:viewpoint"),
  information: k("culture", 4, "maki:information"),
  fountain: k("culture", 4, "carto:amenity/fountain"),

  // Transport & car
  aerodrome: k("transport", 1, "maki:airport"),
  station: k("transport", 1, "maki:rail"),
  halt: k("transport", 2, "maki:rail"),
  bus_station: k("transport", 2, "maki:bus"),
  ferry_terminal: k("transport", 2, "maki:ferry"),
  tram_stop: k("transport", 3, "maki:rail-light"),
  bus_stop: k("transport", 3, "maki:bus"),
  fuel: k("transport", 2, "maki:fuel"),
  charging_station: k("transport", 3, "maki:charging-station"),
  parking: k("transport", 3, "maki:parking", true),
  car_repair: b("transport", 4, "maki:car-repair"),
  car_wash: b("transport", 4, "temaki:car_wash"),
  car_rental: b("transport", 4, "maki:car-rental"),
  car_sharing: k("transport", 4, "temaki:car_pool"),
  vehicle_inspection: b("transport", 4, "carto:amenity/vehicle_inspection"),
  motorcycle_repair: b("transport", 4, "carto:shop/motorcycle_repair"),
  bicycle_rental: k("transport", 4, "maki:bicycle-share"),
  boat_rental: k("transport", 4, "temaki:boat_rental"),
  taxi: b("transport", 4, "maki:taxi"),

  // Nature & sport
  park: k("nature", 2, "maki:park"),
  garden: k("nature", 3, "maki:garden"),
  // Only the overlay can check access. Even named points in the basemap lack those tags.
  playground: x("nature", 3, "maki:playground", true),
  dog_park: k("nature", 4, "maki:dog-park"),
  cemetery: k("nature", 3, "maki:cemetery"),
  picnic_site: k("nature", 4, "maki:picnic-site"),
  peak: k("nature", 2, "maki:mountain"),
  waterfall: k("nature", 3, "maki:waterfall"),
  spring: k("nature", 4, "carto:natural/spring"),
  cave_entrance: k("nature", 4, "carto:natural/cave"),
  beach: k("nature", 2, "maki:beach"),
  marina: k("nature", 2, "maki:harbor"),
  stadium: k("nature", 2, "maki:stadium"),
  sports_centre: k("nature", 3, "maki:pitch"),
  sports_hall: k("nature", 3, "maki:pitch"),
  pitch: k("nature", 4, "maki:pitch"),
  swimming_pool: k("nature", 3, "maki:swimming"),
  water_park: k("nature", 2, "carto:leisure/water_park"),
  fitness_centre: b("nature", 4, "maki:fitness-centre"),
  golf_course: k("nature", 2, "maki:golf"),
  miniature_golf: k("nature", 4, "carto:leisure/miniature_golf"),
  ice_rink: k("nature", 3, "temaki:ice_skating"),
  horse_riding: k("nature", 4, "maki:horse-riding"),
  sauna: b("nature", 4, "carto:leisure/sauna"),
  public_bath: k("nature", 4, "maki:swimming"),
  indoor_play: k("nature", 4, "maki:playground"),
  dojo: k("nature", 4, "maki:pitch"),
  forest: k("nature", 2, null),
  nature_reserve: k("nature", 2, null),

  // Accommodation
  hotel: b("lodging", 2, "maki:lodging"),
  motel: b("lodging", 3, "carto:tourism/motel"),
  guest_house: b("lodging", 3, "carto:tourism/guest_house"),
  hostel: b("lodging", 3, "carto:tourism/hostel"),
  apartment: b("lodging", 4, "carto:tourism/apartment"),
  chalet: k("lodging", 4, "carto:tourism/chalet"),
  camp_site: b("lodging", 2, "maki:campsite"),
  caravan_site: b("lodging", 3, "carto:tourism/caravan_park"),
  alpine_hut: k("lodging", 3, "carto:tourism/alpinehut"),
  wilderness_hut: k("lodging", 4, "carto:tourism/wilderness_hut"),
};

/** A more specific icon by `kind_detail` (cuisine, religion, sport). */
export const DETAIL_ICONS: Record<string, Record<string, string>> = {
  place_of_worship: {
    christian: "maki:religious-christian",
    muslim: "maki:religious-muslim",
    jewish: "maki:religious-jewish",
    buddhist: "maki:religious-buddhist",
    hindu: "temaki:hinduism",
  },
  restaurant: {
    pizza: "maki:restaurant-pizza",
    italian: "maki:restaurant-pizza",
    seafood: "maki:restaurant-seafood",
    fish: "maki:restaurant-seafood",
    sushi: "maki:restaurant-sushi",
    japanese: "maki:restaurant-sushi",
    noodle: "maki:restaurant-noodle",
    ramen: "maki:restaurant-noodle",
    barbecue: "maki:restaurant-bbq",
    steak_house: "maki:restaurant-bbq",
  },
  fast_food: {
    pizza: "maki:restaurant-pizza",
    kebab: "temaki:vertical_rotisserie",
    ice_cream: "maki:ice-cream",
  },
  cafe: { ice_cream: "maki:ice-cream" },
  pitch: {
    soccer: "maki:soccer",
    tennis: "maki:tennis",
    basketball: "maki:basketball",
    table_tennis: "maki:table-tennis",
    volleyball: "maki:volleyball",
    beachvolleyball: "maki:volleyball",
    baseball: "maki:baseball",
    golf: "maki:golf",
    skateboard: "maki:skateboard",
  },
};

/** The sprite image of a POI: one per category and icon, the icon on a circle of its colour. */
export function poiSprite(category: PoiCategory, icon: string): string {
  return `poi:${category}:${icon}`;
}

/** Every sprite image the POI layer can ask for (the sprite builder draws these). */
export function poiSprites(): { id: string; category: PoiCategory; icon: string }[] {
  const out = new Map<string, { id: string; category: PoiCategory; icon: string }>();
  const add = (category: PoiCategory, icon: string) => {
    const id = poiSprite(category, icon);
    out.set(id, { id, category, icon });
  };
  for (const [kind, poi] of Object.entries(POI_KINDS)) {
    if (!poi.icon) continue;
    add(poi.category, poi.icon);
    for (const icon of Object.values(DETAIL_ICONS[kind] ?? {})) add(poi.category, icon);
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
}

const KIND: ExpressionSpecification = ["get", "kind"];
const DETAIL: ExpressionSpecification = ["get", "kind_detail"];

/**
 * The kinds of the extra POI layer, never before tier 3's zoom: a university's office
 * (office=university) isn't the university, a hospital's (healthcare=hospital) can be a ward,
 * and a supermarket only Overture knows of is less sure than one in OSM.
 */
export const EXTRA_POI_KINDS: Record<string, PoiKind> = Object.fromEntries(
  Object.entries(POI_KINDS)
    .filter(([, poi]) => poi.layer)
    .map(([kind, poi]) => [kind, { ...poi, tier: Math.max(poi.tier, 3) as Tier }]),
);
/** The kinds of the basemap's POI layer. */
export const BASEMAP_POI_KINDS: Record<string, PoiKind> = Object.fromEntries(
  Object.entries(POI_KINDS).filter(([, poi]) => poi.layer !== "extra"),
);

/** The kinds of the tiers up to this one: 1 for landmarks, 2 with museums, supermarkets, hotels. */
export const kindsUpTo = (tier: Tier) =>
  Object.keys(POI_KINDS).filter((k) => (POI_KINDS[k]?.tier ?? 4) <= tier);

type Kinds = Record<string, PoiKind>;

/**
 * `["match", kind, k1, v1, …, fallback]` over the kinds, grouped by value. Without a fallback
 * the most common value is it, and its kinds aren't listed: for properties of the POIs the
 * filter lets through only (poiFilter), which keeps the style small.
 */
function matchKind<T extends string | number>(
  kinds: Kinds,
  value: (kind: string, poi: PoiKind) => T | undefined,
  fallback?: T,
): ExpressionSpecification {
  const groups = new Map<T, string[]>();
  for (const [kind, poi] of Object.entries(kinds)) {
    const v = value(kind, poi);
    if (v === undefined) continue;
    groups.set(v, [...(groups.get(v) ?? []), kind]);
  }
  if (fallback === undefined) {
    const common = [...groups].sort((a, b) => b[1].length - a[1].length)[0];
    if (!common) throw new Error("matchKind: no kinds");
    fallback = common[0];
    groups.delete(fallback);
  }
  // none (every kind of the extra layer has an icon): a `match` needs a branch
  if (!groups.size) return ["literal", fallback] as ExpressionSpecification;
  const branches = [...groups].flatMap(([v, names]) => [names.length === 1 ? names[0] : names, v]);
  return ["match", KIND, ...branches, fallback] as unknown as ExpressionSpecification;
}

/** The zoom a POI appears from: its tier, and for unnamed ones UNNAMED_ZOOM. */
export function poiMinZoom(kinds: Kinds = BASEMAP_POI_KINDS): ExpressionSpecification {
  return [
    "case",
    ["has", "name"],
    matchKind(kinds, (_, poi) => TIER_ZOOM[poi.tier], 99),
    matchKind(
      kinds,
      (_, poi) => (poi.unnamed ? Math.max(UNNAMED_ZOOM, TIER_ZOOM[poi.tier]) : undefined),
      99,
    ),
  ];
}

/** Only the kinds listed, from their zoom: any other kind's zoom is 99 (poiMinZoom). */
export function poiFilter(kinds: Kinds = BASEMAP_POI_KINDS): FilterSpecification {
  return [">=", ["zoom"], poiMinZoom(kinds)] as FilterSpecification;
}

/** Sprite name per feature, with the detail icon where there is one. */
export function poiIcon(kinds: Kinds = BASEMAP_POI_KINDS): ExpressionSpecification {
  // kinds of the same icon in one branch: many share one (offices, doctors)
  const plainKinds = Object.fromEntries(
    Object.entries(kinds).filter(([kind]) => !DETAIL_ICONS[kind]),
  );
  const plain = matchKind(
    plainKinds,
    (_, poi) => (poi.icon ? poiSprite(poi.category, poi.icon) : undefined),
    "",
  );
  const branches: unknown[] = [];
  for (const [kind, poi] of Object.entries(kinds)) {
    const details = DETAIL_ICONS[kind];
    if (!poi.icon || !details) continue;
    const plain = poiSprite(poi.category, poi.icon);
    const byIcon = new Map<string, string[]>();
    for (const [detail, icon] of Object.entries(details))
      byIcon.set(icon, [...(byIcon.get(icon) ?? []), detail]);
    const inner = [...byIcon].flatMap(([icon, ds]) => [
      ds.length === 1 ? ds[0] : ds,
      poiSprite(poi.category, icon),
    ]);
    branches.push(kind, ["match", ["coalesce", DETAIL, ""], ...inner, plain]);
  }
  if (!branches.length) return plain;
  return ["match", KIND, ...branches, plain] as unknown as ExpressionSpecification;
}

export function poiColor(dark: boolean, kinds: Kinds = BASEMAP_POI_KINDS): ExpressionSpecification {
  const colors = POI_COLORS[dark ? "dark" : "light"];
  return matchKind(kinds, (_, poi) => colors[poi.category]);
}

/** Lower is placed first: tier, then named before unnamed. */
export function poiSortKey(kinds: Kinds = BASEMAP_POI_KINDS): ExpressionSpecification {
  return ["+", matchKind(kinds, (_, poi) => poi.tier * 10), ["case", ["has", "name"], 0, 5]];
}

/**
 * Feature-state of a POI that a 3D building hides (map/labelOcclusion.ts). It stays placed,
 * only invisible: dropping it would move the labels around it on every camera stop.
 */
export const OCCLUDED_STATE = "occluded";
/** Clicks and the keyboard must skip labels hidden behind a building. */
export const occluded = (f: Pick<MapGeoJSONFeature, "state">): boolean =>
  f.state?.[OCCLUDED_STATE] === true;

const unlessOccluded: ExpressionSpecification = [
  "case",
  ["boolean", ["feature-state", OCCLUDED_STATE], false],
  0,
  1,
];

/** The basemap's POI layer: the app looks POIs up by its id (map clicks, category search). */
export const POI_LAYER = "pois";
/**
 * Public playgrounds and the offices, healthcare places and unnamed toilets the basemap leaves out
 * (scripts/data/extra-pois.ts) and the Overture places OSM doesn't have (scripts/data/build-overture.sh, ADR 0020), from our own
 * tiles (overlays.pmtiles, layer `pois`): drawn like the `pois` layer, right below it, so the
 * basemap's POIs are placed first where two collide.
 */
export const EXTRA_POI_LAYER = "pois_extra";
/** Every layer of POIs, for clicks, the keyboard, filters and 3D occlusion. */
export const POI_LAYERS = [POI_LAYER, EXTRA_POI_LAYER];

/**
 * A POI layer: the basemap's (`pois`), or the extra one (EXTRA_POI_LAYER,
 * only its kinds: EXTRA_POI_KINDS).
 */
export function poiLayer(
  source: string,
  palette: Palette,
  dark: boolean,
  name: ExpressionSpecification,
  mode: "flat" | "tilted" | "extra",
): LayerSpecification {
  const extra = mode === "extra";
  const label: ExpressionSpecification = ["coalesce", name, ""];
  const kinds = extra ? EXTRA_POI_KINDS : BASEMAP_POI_KINDS;
  return {
    id: extra ? EXTRA_POI_LAYER : POI_LAYER,
    type: "symbol",
    source,
    "source-layer": "pois",
    // no POI before its tier's zoom: below this the tiles aren't even searched
    minzoom: Math.min(...Object.values(kinds).map((poi) => TIER_ZOOM[poi.tier])),
    filter: poiFilter(kinds),
    layout: {
      "symbol-sort-key": poiSortKey(kinds),
      "icon-image": poiIcon(kinds),
      "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.85, 17, 1],
      // Leave space between the signs over the skyline. Only the basemap is laid out
      // again for buildings. Changing "extra" would reprocess the overlay tiles too.
      "icon-padding": mode === "tilted" ? 18 : 1,
      // Keep local shops and cafés tappable, but only lay out their names up close.
      "text-field":
        mode === "tilted"
          ? [
              "step",
              ["zoom"],
              ["case", ["in", KIND, ["literal", kindsUpTo(2)]], label, ""],
              17,
              label,
            ]
          : label,
      "text-font": ["Noto Sans Medium"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 15, 10.5, 19, 13],
      "text-max-width": 8,
      // One position above the icon saves shaping and placing three versions of each
      // name while panning the much deeper view. A crowded spot keeps just the icon.
      ...(mode === "tilted"
        ? { "text-anchor": "bottom" as const, "text-padding": 7 }
        : { "text-variable-anchor": ["left", "right", "top", "bottom"] as const }),
      // labels without an icon sit on the point itself
      "text-radial-offset": matchKind(kinds, (_, poi) => (poi.icon ? undefined : 0), 1.05),
      "text-justify": "auto",
      "text-optional": true,
    },
    paint: {
      "text-color": poiColor(dark, kinds),
      "text-halo-color": palette.label.halo,
      "text-halo-width": 1.4,
      "text-opacity": unlessOccluded,
      "icon-opacity": unlessOccluded,
    },
  };
}

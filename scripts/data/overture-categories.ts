/**
 * Overture's place categories (its `taxonomy`, release 2026-11 on) as the OSM tag we treat the
 * place as: `key=value`, with `;detail` for the basemap's `kind_detail` (a cuisine, which picks
 * a more specific icon). The value is the POI kind (apps/web/src/map/basemap/pois.ts), and it
 * goes into the search index as the place's tag. A place takes the deepest category of its
 * taxonomy hierarchy that is listed here; `null` drops it (a hospital is too important to take
 * from a guess, a holiday flat isn't a place to go to). A place none of whose categories
 * is listed is left out (schools, churches, transport, parks, fuel: OSM covers those well;
 * events, clubs, parcel lockers: no place to go to, or a junk drawer like the bare
 * `shopping`); an unlisted category under a listed one takes its parent's (`dental_clinic` →
 * `dentist`). Firms and trades are listed since 2026-12: people search for them by name
 * (the broad ones only in search, SEARCH_ONLY) (docs/data-sources/overture-places.md).
 *
 * `node scripts/data/overture-categories.ts` prints the table as CSV for overture-places.sql.
 */
export const CATEGORIES: Record<string, string | null> = {
  // Food & drink
  restaurant: "amenity=restaurant",
  pizza_restaurant: "amenity=restaurant;pizza",
  italian_restaurant: "amenity=restaurant;italian",
  sushi_restaurant: "amenity=restaurant;sushi",
  japanese_restaurant: "amenity=restaurant;japanese",
  seafood_restaurant: "amenity=restaurant;seafood",
  steakhouse: "amenity=restaurant;steak_house",
  barbecue_restaurant: "amenity=restaurant;barbecue",
  doner_kebab_restaurant: "amenity=fast_food;kebab",
  fast_food_restaurant: "amenity=fast_food",
  burger_restaurant: "amenity=fast_food;burger",
  sandwich_shop: "amenity=fast_food",
  food_truck_stand: "amenity=fast_food",
  chicken_restaurant: "amenity=fast_food",
  cafeteria: "amenity=canteen",
  cafe: "amenity=cafe",
  coffee_shop: "amenity=cafe",
  tea_room: "amenity=cafe",
  bubble_tea_shop: "amenity=cafe",
  smoothie_juice_bar: "amenity=cafe",
  bistro: "amenity=restaurant",
  diner: "amenity=restaurant",
  gastropub: "amenity=pub",
  tapas_bar: "amenity=restaurant",
  delicatessen: "shop=deli",
  bakery: "shop=bakery",
  ice_cream_shop: "amenity=ice_cream",
  gelato_shop: "amenity=ice_cream",
  dessert_shop: "shop=confectionery",
  candy_store: "shop=confectionery",
  chocolatier: "shop=chocolate",
  bar: "amenity=bar",
  pub: "amenity=pub",
  beer_garden: "amenity=biergarten",
  hookah_bar: "amenity=hookah_lounge",
  lounge: "amenity=bar",
  brewery: "craft=brewery",
  winery: "craft=winery",
  distillery: "craft=distillery",
  food_delivery_service: null,
  caterer: "craft=caterer",

  // Shopping
  grocery_store: "shop=supermarket",
  convenience_store: "shop=convenience",
  discount_store: "shop=variety_store",
  department_store: "shop=department_store",
  shopping_mall: "shop=mall",
  warehouse_club_store: "shop=wholesale",
  farmers_market: "amenity=marketplace",
  butcher_shop: "shop=butcher",
  fishmonger: "shop=seafood",
  cheese_shop: "shop=cheese",
  produce_store: "shop=greengrocer",
  health_food_store: "shop=health_food",
  organic_grocery_store: "shop=health_food",
  vitamin_and_supplement_store: "shop=health_food",
  specialty_foods_store: "shop=deli",
  herb_and_spice_store: "shop=spices",
  liquor_store: "shop=alcohol",
  beer_wine_spirits_store: "shop=alcohol",
  tobacco_shop: "shop=tobacco",
  smoke_and_vape_store: "shop=e-cigarette",
  newspaper_and_magazines_store: "shop=newsagent",
  lottery_vendor: "shop=lottery",
  clothing_store: "shop=clothes",
  fashion_boutique: "shop=boutique",
  bridal_shop: "shop=clothes",
  fashion_accessories_store: "shop=fashion_accessories",
  shoe_store: "shop=shoes",
  leather_goods_store: "shop=leather",
  luggage_store: "shop=bag",
  jewelry_store: "shop=jewelry",
  goldsmith: "craft=goldsmith",
  watch_store: "shop=watches",
  eyewear_store: "shop=optician",
  second_hand_store: "shop=second_hand",
  antique_store: "shop=antiques",
  flea_market: "amenity=marketplace",
  flowers_and_gifts_store: "shop=gift",
  florist: "shop=florist",
  gift_shop: "shop=gift",
  souvenir_store: "shop=gift",
  bookstore: "shop=books",
  books_music_and_video_store: "shop=books",
  music_and_dvd_store: "shop=music",
  video_game_store: "shop=video_games",
  office_supply_store: "shop=stationery",
  toy_store: "shop=toys",
  arts_crafts_and_hobby_store: "shop=craft",
  fabric_store: "shop=fabric",
  framing_store: "shop=frame",
  musical_instrument_store: "shop=musical_instrument",
  camera_and_photography_store: "shop=photo",
  electronics_store: "shop=electronics",
  computer_store: "shop=computer",
  mobile_phone_store: "shop=mobile_phone",
  audio_visual_equipment_store: "shop=hifi",
  appliance_store: "shop=appliance",
  hardware_store: "shop=hardware",
  building_supply_store: "shop=trade",
  home_improvement_store: "shop=doityourself",
  do_it_yourself_store: "shop=doityourself",
  paint_store: "shop=paint",
  furniture_store: "shop=furniture",
  mattress_store: "shop=bed",
  home_goods_store: "shop=houseware",
  home_decor_store: "shop=interior_decoration",
  kitchen_and_bath_store: "shop=kitchen",
  lighting_store: "shop=lighting",
  carpet_store: "shop=carpet",
  flooring_store: "shop=flooring",
  tile_store: "shop=tiles",
  window_treatment_store: "shop=window_blind",
  nursery_and_gardening_store: "shop=garden_centre",
  pharmacy: "amenity=pharmacy",
  drugstore: "shop=chemist",
  beauty_supply_store: "shop=cosmetics",
  cosmetics_and_fragrance_store: "shop=perfumery",
  medical_supply_store: "shop=medical_supply",
  hearing_aid_store: "shop=hearing_aids",
  sporting_goods_store: "shop=sports",
  outdoor_store: "shop=outdoor",
  bike_store: "shop=bicycle",
  hunting_and_fishing_store: "shop=fishing",
  pet_store: "shop=pet",
  auto_dealer: "shop=car",
  motorcycle_dealer: "shop=motorcycle",
  auto_parts_store: "shop=car_parts",
  tire_shop: "shop=tyres",
  tire_dealer_and_repair: "shop=tyres",
  baby_gear_and_nursery_store: "shop=baby_goods",

  // Services
  hair_salon: "shop=hairdresser",
  barber: "shop=hairdresser",
  beauty_salon: "shop=beauty",
  nail_salon: "shop=beauty",
  skin_care_and_makeup: "shop=beauty",
  tanning_salon: "shop=tanning_salon",
  tattoo_and_piercing: "shop=tattoo",
  massage_therapy: "shop=massage",
  spa: "leisure=sauna",
  laundromat: "shop=laundry",
  dry_cleaning: "shop=dry_cleaning",
  shoe_repair: "craft=shoemaker",
  sewing_and_alterations: "craft=tailor",
  key_and_locksmith: "shop=locksmith",
  mobile_phone_repair: "shop=mobile_phone",
  bike_repair_maintenance: "shop=bicycle",
  photography_service: null,
  pet_groomer: "shop=pet_grooming",
  veterinarian: "amenity=veterinary",
  funeral_service: "shop=funeral_directors",
  travel_agent: "shop=travel_agency",
  real_estate_agent: "office=estate_agent",
  insurance_agency: "office=insurance",
  health_insurance_office: "office=health_insurance",
  tax_service: "office=tax_advisor",
  accountant: "office=accountant",
  financial_advising: "office=financial_advisor",
  attorney_or_law_firm: "office=lawyer",
  notary_public: "office=notary",
  bank_or_credit_union: "amenity=bank",
  atm: null,
  money_transfer_service: "shop=money_transfer",
  coworking_space: "office=coworking",
  car_rental_service: "amenity=car_rental",
  automotive_repair: "shop=car_repair",
  auto_body_shop: "shop=car_repair",
  car_wash: "amenity=car_wash",
  car_inspection: "amenity=vehicle_inspection",
  motorcycle_repair: "shop=motorcycle_repair",
  driving_school: "amenity=driving_school",
  language_school: "amenity=language_school",
  music_school: "amenity=music_school",
  dance_studio: "leisure=dance",
  gym: "leisure=fitness_centre",
  fitness_studio: "leisure=fitness_centre",
  yoga_studio: "leisure=fitness_centre",
  pilates_studio: "leisure=fitness_centre",
  escape_room: "leisure=escape_game",
  bowling_alley: "leisure=bowling_alley",
  dance_club: "amenity=nightclub",
  casino: "amenity=casino",
  arcade: "leisure=amusement_arcade",
  movie_theater: "amenity=cinema",
  art_gallery: "shop=art",

  // Health
  doctors_office: "amenity=doctors",
  family_practice: "amenity=doctors",
  primary_care_or_general_clinic: "amenity=doctors",
  internal_medicine: "amenity=doctors",
  pediatric_clinic: "amenity=doctors",
  obstetrics_and_gynecology: "amenity=doctors",
  dermatology: "amenity=doctors",
  ophthalmology: "amenity=doctors",
  ear_nose_and_throat: "amenity=doctors",
  orthopedics: "amenity=doctors",
  urology: "amenity=doctors",
  neurology: "amenity=doctors",
  cardiology: "amenity=doctors",
  radiology: "amenity=doctors",
  psychiatry: "amenity=doctors",
  dental_clinic: "amenity=dentist",
  orthodontics: "amenity=dentist",
  physical_therapy: "amenity=physiotherapist",
  occupational_therapy: "healthcare=occupational_therapist",
  speech_therapy: "healthcare=speech_therapist",
  podiatry: "healthcare=podiatrist",
  psychotherapy: "healthcare=psychotherapist",
  psychology: "healthcare=psychotherapist",
  naturopathic_medicine: "healthcare=alternative",
  osteopathic_medicine: "healthcare=alternative",
  chiropractic: "healthcare=alternative",
  acupuncture: "healthcare=alternative",
  midwifery: "healthcare=midwife",
  laboratory_testing: "healthcare=laboratory",
  optometry: "shop=optician",
  hospital: null,
  hearing_aid_provider: "shop=hearing_aids",

  // Lodging
  hotel: "tourism=hotel",
  motel: "tourism=motel",
  inn: "tourism=guest_house",
  bed_and_breakfast: "tourism=guest_house",
  guest_house: "tourism=guest_house",
  hostel: "tourism=hostel",
  service_apartment: "tourism=apartment",
  holiday_rental_home: null,
  campground: "tourism=camp_site",
  rv_park: "tourism=caravan_site",

  // Trades: people look up the electrician or the joiner by name, and many have a workshop
  contractor: "craft=builder",
  building_contractor: "craft=builder",
  masonry_contractor: "craft=builder",
  drywall_service: "craft=builder",
  electrician: "craft=electrician",
  carpenter: "craft=carpenter",
  painting: "craft=painter",
  hvac_service: "craft=hvac",
  roofing: "craft=roofer",
  plumbing: "craft=plumber",
  bathroom_remodeling: "craft=plumber",
  tiling: "craft=tiler",
  flooring_contractor: "craft=tiler",
  gardener: "craft=gardener",
  landscaping: "craft=gardener",
  landscape_architect: "office=architect",
  interior_design: "shop=interior_decoration",
  cabinet_sales_service: "shop=kitchen",

  // Firms and offices: employers, suppliers, the firm a delivery or a job interview goes to
  wholesaler: "shop=wholesale",
  b2b_transportation_and_storage_service: "office=logistics",
  freight_and_cargo_service: "office=logistics",
  information_technology_company: "office=it",
  it_service_and_computer_repair: "office=it",
  software_development: "office=it",
  telecommunications_company: "office=telecommunication",
  energy_company: "office=energy_supplier",
  engineering_service: "office=engineer",
  mechanical_engineer: "office=engineer",
  civil_engineer: "office=engineer",
  architect: "office=architect",
  architectural_designer: "office=architect",
  web_designer: "office=graphic_design",
  graphic_designer: "office=graphic_design",
  advertising_agency: "office=advertising_agency",
  marketing_agency: "office=advertising_agency",
  internet_marketing_service: "office=advertising_agency",
  business_consulting: "office=consulting",
  // (a temp agency, not the state's: office=employment_agency is the Arbeitsagentur's kind)
  employment_agency: "office=company",
  translation_service: "office=translator",
  property_management: "office=property_management",
  land_surveying: "office=surveyor",
  publisher: "office=publisher",
  // The broad ones (SEARCH_ONLY): a manufacturer, a supplier, a firm of no narrower category
  b2b_service: "office=company",
  manufacturer: "office=company",
  commercial_industrial: "office=company",
  supplier_or_distributor: "office=company",
  corporate_or_business_office: "office=company",
  professional_service: "office=company",
  building_or_construction_service: "office=construction_company",
  financial_service: "office=financial",
  // (process servers, detectives, developers, cooperatives: no lawyers or estate agents, who
  // have categories of their own above)
  legal_service: "office=company",
  real_estate_service: "office=company",
};

/**
 * Categories whose places go into search but not on the map: broad ones that hold every kind
 * of firm, from a factory ("Sailer GmbH", industrial_equipment_manufacturer under
 * manufacturer) to a one-person business registered at home, with more wrongly filed ones
 * than the narrow categories. Found by name, they help; as briefcases all over industrial
 * estates and housing they wouldn't. A narrower category listed in CATEGORIES wins (a
 * place's deepest listed category decides), and so does its map.
 */
export const SEARCH_ONLY: ReadonlySet<string> = new Set([
  "b2b_service",
  "manufacturer",
  "commercial_industrial",
  "supplier_or_distributor",
  "corporate_or_business_office",
  "professional_service",
  "building_or_construction_service",
  "financial_service",
  "legal_service",
  "real_estate_service",
]);

export interface Category {
  key: string;
  value: string;
  detail?: string;
}

/** A row of the table: `amenity=restaurant;pizza` → its key, value and detail. */
export function parseCategory(tag: string): Category {
  const [kv = "", detail] = tag.split(";");
  const [key = "", value = ""] = kv.split("=");
  if (!key || !value) throw new Error(`not key=value: ${tag}`);
  return { key, value, ...(detail ? { detail } : {}) };
}

/** CSV `category,key,value,detail,search_only`; a dropped category has no key. */
export function categoriesCsv(
  table: Record<string, string | null> = CATEGORIES,
  searchOnly: ReadonlySet<string> = SEARCH_ONLY,
): string {
  const rows = Object.entries(table).map(([category, tag]) => {
    if (tag === null) return `${category},,,,false`;
    const { key, value, detail } = parseCategory(tag);
    return [category, key, value, detail ?? "", searchOnly.has(category)].join(",");
  });
  return `${["category,key,value,detail,search_only", ...rows].join("\n")}\n`;
}

if (import.meta.main) process.stdout.write(categoriesCsv());

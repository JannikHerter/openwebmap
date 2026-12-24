import { label, language, type RequiredLanguageId } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";

/**
 * Human labels for OSM tag values (place types, cuisines) and place attributes.
 * Kept out of the UI dictionaries because there are many and they are data, not UI copy.
 * Every entry names the required languages (a missing one is a type error); the others have
 * theirs in locales/<lang>.json ("kind.cafe", "cuisine.pizza", "attribute.vegan"). Unknown
 * values fall back to a humanized form of the raw value in English and are left out in the other
 * languages (an English word in a German list looks broken).
 */

type Lang = RequiredLanguageId;

export const KINDS: Record<string, Record<Lang, string>> = {
  restaurant: {
    en: "Restaurant",
    de: "Restaurant",
    nl: "Restaurant",
    fr: "Restaurant",
    tr: "Restoran",
    ar: "مطعم",
  },
  fast_food: {
    en: "Fast food",
    de: "Imbiss",
    nl: "Snackbar",
    fr: "Restauration rapide",
    tr: "Hızlı yemek",
    ar: "وجبات سريعة",
  },
  cafe: { en: "Café", de: "Café", nl: "Café", fr: "Café", tr: "Kafe", ar: "مقهى" },
  bar: { en: "Bar", de: "Bar", nl: "Bar", fr: "Bar", tr: "Bar", ar: "بار" },
  pub: { en: "Pub", de: "Kneipe", nl: "Kroeg", fr: "Pub", tr: "Birahane", ar: "حانة" },
  biergarten: {
    en: "Beer garden",
    de: "Biergarten",
    nl: "Biertuin",
    fr: "Brasserie en plein air",
    tr: "Bira bahçesi",
    ar: "حديقة بيرة",
  },
  ice_cream: {
    en: "Ice cream",
    de: "Eisdiele",
    nl: "IJssalon",
    fr: "Glacier",
    tr: "Dondurmacı",
    ar: "محل مثلجات",
  },
  food_court: {
    en: "Food court",
    de: "Food Court",
    nl: "Foodcourt",
    fr: "Aire de restauration",
    tr: "Yemek alanı",
    ar: "ساحة مطاعم",
  },
  bakery: {
    en: "Bakery",
    de: "Bäckerei",
    nl: "Bakkerij",
    fr: "Boulangerie",
    tr: "Fırın",
    ar: "مخبز",
  },
  supermarket: {
    en: "Supermarket",
    de: "Supermarkt",
    nl: "Supermarkt",
    fr: "Supermarché",
    tr: "Süpermarket",
    ar: "سوبر ماركت",
  },
  convenience: {
    en: "Convenience store",
    de: "Lebensmittelgeschäft",
    nl: "Buurtwinkel",
    fr: "Supérette",
    tr: "Bakkal",
    ar: "بقالة",
  },
  pharmacy: {
    en: "Pharmacy",
    de: "Apotheke",
    nl: "Apotheek",
    fr: "Pharmacie",
    tr: "Eczane",
    ar: "صيدلية",
  },
  chemist: {
    en: "Drugstore",
    de: "Drogerie",
    nl: "Drogisterij",
    fr: "Droguerie",
    tr: "Kişisel bakım mağazası",
    ar: "متجر مستلزمات العناية",
  },
  fuel: {
    en: "Gas station",
    de: "Tankstelle",
    nl: "Tankstation",
    fr: "Station-service",
    tr: "Benzin istasyonu",
    ar: "محطة وقود",
  },
  charging_station: {
    en: "Charging station",
    de: "Ladestation",
    nl: "Laadstation",
    fr: "Borne de recharge",
    tr: "Şarj istasyonu",
    ar: "محطة شحن",
  },
  parking: {
    en: "Parking",
    de: "Parkplatz",
    nl: "Parkeerplaats",
    fr: "Parking",
    tr: "Otopark",
    ar: "موقف سيارات",
  },
  hotel: { en: "Hotel", de: "Hotel", nl: "Hotel", fr: "Hôtel", tr: "Otel", ar: "فندق" },
  hostel: {
    en: "Hostel",
    de: "Hostel",
    nl: "Hostel",
    fr: "Auberge de jeunesse",
    tr: "Hostel",
    ar: "نُزُل",
  },
  guest_house: {
    en: "Guest house",
    de: "Pension",
    nl: "Pension",
    fr: "Maison d'hôtes",
    tr: "Pansiyon",
    ar: "دار ضيافة",
  },
  museum: { en: "Museum", de: "Museum", nl: "Museum", fr: "Musée", tr: "Müze", ar: "متحف" },
  // (religion=…: what "Ask the map" looks for)
  christian: { en: "Church", de: "Kirche", nl: "Kerk", fr: "Église", tr: "Kilise", ar: "كنيسة" },
  muslim: { en: "Mosque", de: "Moschee", nl: "Moskee", fr: "Mosquée", tr: "Cami", ar: "مسجد" },
  jewish: {
    en: "Synagogue",
    de: "Synagoge",
    nl: "Synagoge",
    fr: "Synagogue",
    tr: "Sinagog",
    ar: "كنيس",
  },
  place_of_worship: {
    en: "Place of worship",
    de: "Gotteshaus",
    nl: "Gebedshuis",
    fr: "Lieu de culte",
    tr: "İbadethane",
    ar: "دار عبادة",
  },
  attraction: {
    en: "Attraction",
    de: "Sehenswürdigkeit",
    nl: "Bezienswaardigheid",
    fr: "Attraction",
    tr: "Turistik yer",
    ar: "معلم سياحي",
  },
  hospital: {
    en: "Hospital",
    de: "Krankenhaus",
    nl: "Ziekenhuis",
    fr: "Hôpital",
    tr: "Hastane",
    ar: "مستشفى",
  },
  aerodrome: {
    en: "Airport",
    de: "Flughafen",
    nl: "Luchthaven",
    fr: "Aéroport",
    tr: "Havalimanı",
    ar: "مطار",
  },
  station: { en: "Station", de: "Bahnhof", nl: "Station", fr: "Gare", tr: "İstasyon", ar: "محطة" },
  railway_station: {
    en: "Railway station",
    de: "Bahnhof",
    nl: "Station",
    fr: "Gare",
    tr: "Tren istasyonu",
    ar: "محطة قطار",
  },
  train_station: {
    en: "Railway station",
    de: "Bahnhof",
    nl: "Station",
    fr: "Gare",
    tr: "Tren istasyonu",
    ar: "محطة قطار",
  },
  bus_station: {
    en: "Bus station",
    de: "Busbahnhof",
    nl: "Busstation",
    fr: "Gare routière",
    tr: "Otogar",
    ar: "محطة حافلات",
  },
  pier: { en: "Pier", de: "Seebrücke", nl: "Pier", fr: "Jetée", tr: "İskele", ar: "رصيف بحري" },
  board: {
    en: "Information board",
    de: "Infotafel",
    nl: "Informatiebord",
    fr: "Panneau d'information",
    tr: "Bilgi panosu",
    ar: "لوحة معلومات",
  },
  house: { en: "House", de: "Haus", nl: "Huis", fr: "Maison", tr: "Ev", ar: "منزل" },
  residential: { en: "Street", de: "Straße", nl: "Straat", fr: "Rue", tr: "Sokak", ar: "شارع" },
  living_street: {
    en: "Street",
    de: "Spielstraße",
    nl: "Woonerf",
    fr: "Zone de rencontre",
    tr: "Yaya öncelikli sokak",
    ar: "شارع سكني هادئ",
  },
  pedestrian: {
    en: "Pedestrian street",
    de: "Fußgängerzone",
    nl: "Voetgangersgebied",
    fr: "Rue piétonne",
    tr: "Yaya bölgesi",
    ar: "منطقة مشاة",
  },
  primary: {
    en: "Main road",
    de: "Hauptstraße",
    nl: "Hoofdweg",
    fr: "Route principale",
    tr: "Ana yol",
    ar: "طريق رئيسي",
  },
  secondary: { en: "Road", de: "Straße", nl: "Weg", fr: "Route", tr: "Yol", ar: "طريق" },
  tertiary: { en: "Road", de: "Straße", nl: "Weg", fr: "Route", tr: "Yol", ar: "طريق" },
  unclassified: { en: "Road", de: "Straße", nl: "Weg", fr: "Route", tr: "Yol", ar: "طريق" },
  motorway: {
    en: "Motorway",
    de: "Autobahn",
    nl: "Snelweg",
    fr: "Autoroute",
    tr: "Otoyol",
    ar: "طريق سريع",
  },
  city: { en: "City", de: "Stadt", nl: "Stad", fr: "Ville", tr: "Şehir", ar: "مدينة" },
  town: { en: "Town", de: "Stadt", nl: "Stad", fr: "Ville", tr: "Şehir", ar: "مدينة" },
  village: { en: "Village", de: "Dorf", nl: "Dorp", fr: "Village", tr: "Köy", ar: "قرية" },
  tram_stop: {
    en: "Tram stop",
    de: "Straßenbahnhaltestelle",
    nl: "Tramhalte",
    fr: "Arrêt de tram",
    tr: "Tramvay durağı",
    ar: "محطة ترام",
  },
  bus_stop: {
    en: "Bus stop",
    de: "Bushaltestelle",
    nl: "Bushalte",
    fr: "Arrêt de bus",
    tr: "Otobüs durağı",
    ar: "موقف حافلات",
  },
  platform: { en: "Platform", de: "Bahnsteig", nl: "Perron", fr: "Quai", tr: "Peron", ar: "رصيف" },
  stop_position: {
    en: "Stop",
    de: "Haltestelle",
    nl: "Halte",
    fr: "Arrêt",
    tr: "Durak",
    ar: "محطة توقف",
  },
  halt: {
    en: "Railway halt",
    de: "Haltepunkt",
    nl: "Stopplaats",
    fr: "Halte ferroviaire",
    tr: "Tren durağı",
    ar: "محطة قطار صغيرة",
  },
  subway_entrance: {
    en: "Metro entrance",
    de: "U-Bahn-Eingang",
    nl: "Metro-ingang",
    fr: "Entrée de métro",
    tr: "Metro girişi",
    ar: "مدخل المترو",
  },
  atm: {
    en: "Cash machine",
    de: "Geldautomat",
    nl: "Pinautomaat",
    fr: "Distributeur",
    tr: "ATM",
    ar: "صراف آلي",
  },
  toilets: {
    en: "Toilets",
    de: "Toiletten",
    nl: "Toiletten",
    fr: "Toilettes",
    tr: "Tuvalet",
    ar: "دورات مياه",
  },
  post_office: {
    en: "Post office",
    de: "Postfiliale",
    nl: "Postkantoor",
    fr: "Bureau de poste",
    tr: "Postane",
    ar: "مكتب بريد",
  },
  post_box: {
    en: "Post box",
    de: "Briefkasten",
    nl: "Brievenbus",
    fr: "Boîte aux lettres",
    tr: "Posta kutusu",
    ar: "صندوق بريد",
  },
  bank: { en: "Bank", de: "Bank", nl: "Bank", fr: "Banque", tr: "Banka", ar: "بنك" },
  viewpoint: {
    en: "Viewpoint",
    de: "Aussichtspunkt",
    nl: "Uitzichtpunt",
    fr: "Point de vue",
    tr: "Seyir noktası",
    ar: "نقطة مشاهدة",
  },
  artwork: {
    en: "Artwork",
    de: "Kunstwerk",
    nl: "Kunstwerk",
    fr: "Œuvre d'art",
    tr: "Sanat eseri",
    ar: "عمل فني",
  },
  monument: {
    en: "Monument",
    de: "Denkmal",
    nl: "Monument",
    fr: "Monument",
    tr: "Anıt",
    ar: "نصب تذكاري",
  },
  memorial: {
    en: "Memorial",
    de: "Gedenkstätte",
    nl: "Gedenkteken",
    fr: "Mémorial",
    tr: "Anma yeri",
    ar: "موقع تذكاري",
  },
  castle: { en: "Castle", de: "Burg", nl: "Kasteel", fr: "Château", tr: "Kale", ar: "قلعة" },
  townhall: {
    en: "Town hall",
    de: "Rathaus",
    nl: "Stadhuis",
    fr: "Hôtel de ville",
    tr: "Belediye binası",
    ar: "مبنى البلدية",
  },
  library: {
    en: "Library",
    de: "Bibliothek",
    nl: "Bibliotheek",
    fr: "Bibliothèque",
    tr: "Kütüphane",
    ar: "مكتبة",
  },
  school: { en: "School", de: "Schule", nl: "School", fr: "École", tr: "Okul", ar: "مدرسة" },
  university: {
    en: "University",
    de: "Universität",
    nl: "Universiteit",
    fr: "Université",
    tr: "Üniversite",
    ar: "جامعة",
  },
  clinic: { en: "Clinic", de: "Klinik", nl: "Kliniek", fr: "Clinique", tr: "Klinik", ar: "عيادة" },
  doctors: {
    en: "Doctor",
    de: "Arztpraxis",
    nl: "Huisarts",
    fr: "Médecin",
    tr: "Doktor muayenehanesi",
    ar: "عيادة طبيب",
  },
  dentist: {
    en: "Dentist",
    de: "Zahnarzt",
    nl: "Tandarts",
    fr: "Dentiste",
    tr: "Diş hekimi",
    ar: "طبيب أسنان",
  },
  // offices and healthcare places of the map's extra POI layer
  doctor: {
    en: "Doctor",
    de: "Arzt",
    nl: "Arts",
    fr: "Médecin",
    tr: "Doktor",
    ar: "طبيب",
  },
  physiotherapist: {
    en: "Physiotherapist",
    de: "Physiotherapie",
    nl: "Fysiotherapeut",
    fr: "Kinésithérapeute",
    tr: "Fizyoterapist",
    ar: "أخصائي علاج طبيعي",
  },
  psychotherapist: {
    en: "Psychotherapist",
    de: "Psychotherapie",
    nl: "Psychotherapeut",
    fr: "Psychothérapeute",
    tr: "Psikoterapist",
    ar: "معالج نفسي",
  },
  lawyer: {
    en: "Lawyer",
    de: "Rechtsanwalt",
    nl: "Advocaat",
    fr: "Avocat",
    tr: "Avukat",
    ar: "محامٍ",
  },
  notary: {
    en: "Notary",
    de: "Notar",
    nl: "Notaris",
    fr: "Notaire",
    tr: "Noter",
    ar: "كاتب عدل",
  },
  insurance: {
    en: "Insurance",
    de: "Versicherung",
    nl: "Verzekering",
    fr: "Assurance",
    tr: "Sigorta",
    ar: "تأمين",
  },
  tax_advisor: {
    en: "Tax advisor",
    de: "Steuerberater",
    nl: "Belastingadviseur",
    fr: "Conseiller fiscal",
    tr: "Vergi danışmanı",
    ar: "مستشار ضرائب",
  },
  accountant: {
    en: "Accountant",
    de: "Buchhaltung",
    nl: "Boekhouder",
    fr: "Comptable",
    tr: "Muhasebeci",
    ar: "محاسب",
  },
  company: {
    en: "Company",
    de: "Firma",
    nl: "Bedrijf",
    fr: "Entreprise",
    tr: "Şirket",
    ar: "شركة",
  },
  government: {
    en: "Government office",
    de: "Behörde",
    nl: "Overheidsinstantie",
    fr: "Administration",
    tr: "Devlet dairesi",
    ar: "مكتب حكومي",
  },
  estate_agent: {
    en: "Estate agent",
    de: "Immobilienmakler",
    nl: "Makelaar",
    fr: "Agence immobilière",
    tr: "Emlakçı",
    ar: "وكيل عقارات",
  },
  employment_agency: {
    en: "Employment agency",
    de: "Arbeitsvermittlung",
    nl: "Uitzendbureau",
    fr: "Agence pour l'emploi",
    tr: "İş bulma ajansı",
    ar: "وكالة توظيف",
  },
  it: {
    en: "IT company",
    de: "IT-Dienstleister",
    nl: "IT-bedrijf",
    fr: "Entreprise informatique",
    tr: "Bilişim şirketi",
    ar: "شركة تقنية معلومات",
  },
  architect: {
    en: "Architect",
    de: "Architekt",
    nl: "Architect",
    fr: "Architecte",
    tr: "Mimar",
    ar: "مهندس معماري",
  },
  coworking: {
    en: "Coworking space",
    de: "Coworking-Space",
    nl: "Coworkingruimte",
    fr: "Espace de coworking",
    tr: "Ortak çalışma alanı",
    ar: "مساحة عمل مشتركة",
  },
  // firms and trades (also Overture's, scripts/data/overture-categories.ts)
  telecommunication: {
    en: "Telecommunications company",
    de: "Telekommunikationsanbieter",
    nl: "Telecombedrijf",
    fr: "Opérateur télécom",
    tr: "Telekomünikasyon şirketi",
    ar: "شركة اتصالات",
  },
  energy_supplier: {
    en: "Energy supplier",
    de: "Energieversorger",
    nl: "Energieleverancier",
    fr: "Fournisseur d'énergie",
    tr: "Enerji tedarikçisi",
    ar: "مورد طاقة",
  },
  engineer: {
    en: "Engineering office",
    de: "Ingenieurbüro",
    nl: "Ingenieursbureau",
    fr: "Bureau d'ingénieurs",
    tr: "Mühendislik bürosu",
    ar: "مكتب هندسي",
  },
  graphic_design: {
    en: "Graphic design",
    de: "Grafikdesign",
    nl: "Grafisch ontwerp",
    fr: "Graphisme",
    tr: "Grafik tasarım",
    ar: "تصميم جرافيك",
  },
  advertising_agency: {
    en: "Advertising agency",
    de: "Werbeagentur",
    nl: "Reclamebureau",
    fr: "Agence de publicité",
    tr: "Reklam ajansı",
    ar: "وكالة إعلانات",
  },
  consulting: {
    en: "Consultancy",
    de: "Unternehmensberatung",
    nl: "Adviesbureau",
    fr: "Cabinet de conseil",
    tr: "Danışmanlık",
    ar: "مكتب استشارات",
  },
  translator: {
    en: "Translator",
    de: "Übersetzungsbüro",
    nl: "Vertaalbureau",
    fr: "Traducteur",
    tr: "Tercüme bürosu",
    ar: "مكتب ترجمة",
  },
  financial: {
    en: "Financial services",
    de: "Finanzdienstleister",
    nl: "Financiële dienstverlening",
    fr: "Services financiers",
    tr: "Finansal hizmetler",
    ar: "خدمات مالية",
  },
  property_management: {
    en: "Property management",
    de: "Hausverwaltung",
    nl: "Vastgoedbeheer",
    fr: "Gestion immobilière",
    tr: "Mülk yönetimi",
    ar: "إدارة عقارات",
  },
  surveyor: {
    en: "Surveyor",
    de: "Vermessungsbüro",
    nl: "Landmeter",
    fr: "Géomètre",
    tr: "Harita mühendisi",
    ar: "مساح",
  },
  publisher: {
    en: "Publisher",
    de: "Verlag",
    nl: "Uitgeverij",
    fr: "Maison d'édition",
    tr: "Yayınevi",
    ar: "دار نشر",
  },
  logistics: {
    en: "Logistics",
    de: "Spedition",
    nl: "Logistiek bedrijf",
    fr: "Logistique",
    tr: "Lojistik",
    ar: "خدمات لوجستية",
  },
  construction_company: {
    en: "Construction company",
    de: "Bauunternehmen",
    nl: "Bouwbedrijf",
    fr: "Entreprise de construction",
    tr: "İnşaat şirketi",
    ar: "شركة بناء",
  },
  wholesale: {
    en: "Wholesale",
    de: "Großhandel",
    nl: "Groothandel",
    fr: "Commerce de gros",
    tr: "Toptancı",
    ar: "بيع بالجملة",
  },
  interior_decoration: {
    en: "Interior decoration",
    de: "Raumausstattung",
    nl: "Woninginrichting",
    fr: "Décoration intérieure",
    tr: "İç dekorasyon",
    ar: "ديكور داخلي",
  },
  kitchen: {
    en: "Kitchen studio",
    de: "Küchenstudio",
    nl: "Keukenzaak",
    fr: "Cuisiniste",
    tr: "Mutfak mağazası",
    ar: "متجر مطابخ",
  },
  builder: {
    en: "Builder",
    de: "Bauhandwerk",
    nl: "Aannemer",
    fr: "Entreprise du bâtiment",
    tr: "Yapı ustası",
    ar: "مقاول بناء",
  },
  electrician: {
    en: "Electrician",
    de: "Elektriker",
    nl: "Elektricien",
    fr: "Électricien",
    tr: "Elektrikçi",
    ar: "كهربائي",
  },
  carpenter: {
    en: "Carpenter",
    de: "Zimmerei",
    nl: "Timmerman",
    fr: "Charpentier",
    tr: "Marangoz",
    ar: "نجار",
  },
  painter: {
    en: "Painter and decorator",
    de: "Maler",
    nl: "Schilder",
    fr: "Peintre en bâtiment",
    tr: "Boyacı",
    ar: "دهان",
  },
  hvac: {
    en: "Heating and air conditioning",
    de: "Heizung und Klima",
    nl: "Verwarming en klimaat",
    fr: "Chauffage et climatisation",
    tr: "Isıtma ve klima",
    ar: "تدفئة وتكييف",
  },
  roofer: {
    en: "Roofer",
    de: "Dachdecker",
    nl: "Dakdekker",
    fr: "Couvreur",
    tr: "Çatı ustası",
    ar: "عامل أسقف",
  },
  plumber: {
    en: "Plumber",
    de: "Sanitärinstallateur",
    nl: "Loodgieter",
    fr: "Plombier",
    tr: "Tesisatçı",
    ar: "سباك",
  },
  tiler: {
    en: "Tiler",
    de: "Fliesenleger",
    nl: "Tegelzetter",
    fr: "Carreleur",
    tr: "Fayansçı",
    ar: "مبلط",
  },
  gardener: {
    en: "Gardener",
    de: "Garten- und Landschaftsbau",
    nl: "Hovenier",
    fr: "Paysagiste",
    tr: "Bahçıvan",
    ar: "بستاني",
  },
  police: { en: "Police", de: "Polizei", nl: "Politie", fr: "Police", tr: "Polis", ar: "شرطة" },
  fire_station: {
    en: "Fire station",
    de: "Feuerwache",
    nl: "Brandweerkazerne",
    fr: "Caserne de pompiers",
    tr: "İtfaiye",
    ar: "مركز إطفاء",
  },
  bicycle_parking: {
    en: "Bicycle parking",
    de: "Fahrradparkplatz",
    nl: "Fietsenstalling",
    fr: "Parking vélos",
    tr: "Bisiklet parkı",
    ar: "موقف دراجات",
  },
  bicycle_rental: {
    en: "Bike rental",
    de: "Fahrradverleih",
    nl: "Fietsverhuur",
    fr: "Location de vélos",
    tr: "Bisiklet kiralama",
    ar: "تأجير دراجات",
  },
  taxi: {
    en: "Taxi rank",
    de: "Taxistand",
    nl: "Taxistandplaats",
    fr: "Station de taxis",
    tr: "Taksi durağı",
    ar: "موقف سيارات أجرة",
  },
  ferry_terminal: {
    en: "Ferry terminal",
    de: "Fähranleger",
    nl: "Veerhaven",
    fr: "Embarcadère",
    tr: "Feribot iskelesi",
    ar: "محطة عبّارات",
  },
  park: { en: "Park", de: "Park", nl: "Park", fr: "Parc", tr: "Park", ar: "حديقة عامة" },
  playground: {
    en: "Playground",
    de: "Spielplatz",
    nl: "Speeltuin",
    fr: "Aire de jeux",
    tr: "Oyun parkı",
    ar: "ملعب أطفال",
  },
  zoo: {
    en: "Zoo",
    de: "Zoo",
    nl: "Dierentuin",
    fr: "Zoo",
    tr: "Hayvanat bahçesi",
    ar: "حديقة حيوانات",
  },
  gallery: {
    en: "Gallery",
    de: "Galerie",
    nl: "Galerie",
    fr: "Galerie",
    tr: "Galeri",
    ar: "معرض فني",
  },
  theme_park: {
    en: "Theme park",
    de: "Freizeitpark",
    nl: "Pretpark",
    fr: "Parc d'attractions",
    tr: "Eğlence parkı",
    ar: "مدينة ملاهٍ",
  },
  aquarium: {
    en: "Aquarium",
    de: "Aquarium",
    nl: "Aquarium",
    fr: "Aquarium",
    tr: "Akvaryum",
    ar: "أكواريوم",
  },
  theatre: {
    en: "Theatre",
    de: "Theater",
    nl: "Theater",
    fr: "Théâtre",
    tr: "Tiyatro",
    ar: "مسرح",
  },
  cinema: { en: "Cinema", de: "Kino", nl: "Bioscoop", fr: "Cinéma", tr: "Sinema", ar: "سينما" },
  camp_site: {
    en: "Campsite",
    de: "Campingplatz",
    nl: "Camping",
    fr: "Camping",
    tr: "Kamp alanı",
    ar: "مخيم",
  },
};

export const CUISINES: Record<string, Record<Lang, string>> = {
  regional: {
    en: "Regional",
    de: "Regional",
    nl: "Regionaal",
    fr: "Régionale",
    tr: "Yöresel",
    ar: "محلي",
  },
  german: { en: "German", de: "Deutsch", nl: "Duits", fr: "Allemande", tr: "Alman", ar: "ألماني" },
  italian: {
    en: "Italian",
    de: "Italienisch",
    nl: "Italiaans",
    fr: "Italienne",
    tr: "İtalyan",
    ar: "إيطالي",
  },
  pizza: { en: "Pizza", de: "Pizza", nl: "Pizza", fr: "Pizza", tr: "Pizza", ar: "بيتزا" },
  chinese: {
    en: "Chinese",
    de: "Chinesisch",
    nl: "Chinees",
    fr: "Chinoise",
    tr: "Çin",
    ar: "صيني",
  },
  asian: {
    en: "Asian",
    de: "Asiatisch",
    nl: "Aziatisch",
    fr: "Asiatique",
    tr: "Asya",
    ar: "آسيوي",
  },
  japanese: {
    en: "Japanese",
    de: "Japanisch",
    nl: "Japans",
    fr: "Japonaise",
    tr: "Japon",
    ar: "ياباني",
  },
  sushi: { en: "Sushi", de: "Sushi", nl: "Sushi", fr: "Sushi", tr: "Suşi", ar: "سوشي" },
  thai: {
    en: "Thai",
    de: "Thailändisch",
    nl: "Thais",
    fr: "Thaïlandaise",
    tr: "Tayland",
    ar: "تايلاندي",
  },
  vietnamese: {
    en: "Vietnamese",
    de: "Vietnamesisch",
    nl: "Vietnamees",
    fr: "Vietnamienne",
    tr: "Vietnam",
    ar: "فيتنامي",
  },
  indian: { en: "Indian", de: "Indisch", nl: "Indiaas", fr: "Indienne", tr: "Hint", ar: "هندي" },
  turkish: { en: "Turkish", de: "Türkisch", nl: "Turks", fr: "Turque", tr: "Türk", ar: "تركي" },
  kebab: { en: "Kebab", de: "Döner", nl: "Kebab", fr: "Kebab", tr: "Döner", ar: "كباب" },
  greek: { en: "Greek", de: "Griechisch", nl: "Grieks", fr: "Grecque", tr: "Yunan", ar: "يوناني" },
  french: {
    en: "French",
    de: "Französisch",
    nl: "Frans",
    fr: "Française",
    tr: "Fransız",
    ar: "فرنسي",
  },
  spanish: {
    en: "Spanish",
    de: "Spanisch",
    nl: "Spaans",
    fr: "Espagnole",
    tr: "İspanyol",
    ar: "إسباني",
  },
  mexican: {
    en: "Mexican",
    de: "Mexikanisch",
    nl: "Mexicaans",
    fr: "Mexicaine",
    tr: "Meksika",
    ar: "مكسيكي",
  },
  american: {
    en: "American",
    de: "Amerikanisch",
    nl: "Amerikaans",
    fr: "Américaine",
    tr: "Amerikan",
    ar: "أمريكي",
  },
  burger: {
    en: "Burgers",
    de: "Burger",
    nl: "Hamburgers",
    fr: "Burgers",
    tr: "Burger",
    ar: "برغر",
  },
  steak_house: {
    en: "Steakhouse",
    de: "Steakhaus",
    nl: "Steakhouse",
    fr: "Grill",
    tr: "Et lokantası",
    ar: "مطعم ستيك",
  },
  seafood: {
    en: "Seafood",
    de: "Fisch & Meeresfrüchte",
    nl: "Vis",
    fr: "Fruits de mer",
    tr: "Deniz ürünleri",
    ar: "مأكولات بحرية",
  },
  vegan: {
    en: "Vegan",
    de: "Vegan",
    nl: "Veganistisch",
    fr: "Végane",
    tr: "Vegan",
    ar: "نباتي صرف",
  },
  vegetarian: {
    en: "Vegetarian",
    de: "Vegetarisch",
    nl: "Vegetarisch",
    fr: "Végétarienne",
    tr: "Vejetaryen",
    ar: "نباتي",
  },
  coffee_shop: { en: "Coffee", de: "Kaffee", nl: "Koffie", fr: "Café", tr: "Kahve", ar: "قهوة" },
  cake: { en: "Cake", de: "Kuchen", nl: "Gebak", fr: "Pâtisserie", tr: "Pasta", ar: "كعك" },
  ice_cream: { en: "Ice cream", de: "Eis", nl: "IJs", fr: "Glaces", tr: "Dondurma", ar: "مثلجات" },
  dutch: {
    en: "Dutch",
    de: "Niederländisch",
    nl: "Nederlands",
    fr: "Néerlandaise",
    tr: "Hollanda",
    ar: "هولندي",
  },
  international: {
    en: "International",
    de: "International",
    nl: "Internationaal",
    fr: "Internationale",
    tr: "Uluslararası",
    ar: "عالمي",
  },
  lebanese: {
    en: "Lebanese",
    de: "Libanesisch",
    nl: "Libanees",
    fr: "Libanaise",
    tr: "Lübnan",
    ar: "لبناني",
  },
  korean: {
    en: "Korean",
    de: "Koreanisch",
    nl: "Koreaans",
    fr: "Coréenne",
    tr: "Kore",
    ar: "كوري",
  },
};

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
} satisfies Record<string, Record<Lang, string>>;

function humanize(value: string): string {
  const text = value.replaceAll("_", " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "amenity=fast_food" → "Imbiss" */
export function kindLabel(
  category: string | undefined,
  /** Names for the kinds this app has none for, by category. */
  more?: Record<string, string>,
): string | undefined {
  const value = category?.split("=")[1];
  if (!value || value === "yes") return undefined;
  const known = KINDS[value];
  if (known) return label(known, `kind.${value}`);
  const other = more?.[category as string];
  if (typeof other === "string") return other;
  // boundary=political, place=… etc. say nothing useful; other languages get no raw English
  if (language !== "en" || /^(political|administrative|yes|no)$/.test(value)) return undefined;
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
    .map((c) => (CUISINES[c] ? label(CUISINES[c], `cuisine.${c}`) : humanize(c)))
    .join(", ");
}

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

/**
 * What place-kinds.ts makes the table of: which kinds of place a word in the search can ask for,
 * and the words the iD tagging schema doesn't have for them.
 *
 * A kind belongs here when the search index has places of it in most countries (many `man_made`
 * things aren't in it) and when somebody would look for one.
 */

/** The kinds the apps have a category for: their words open it, in more languages than its own list. */
export const CATEGORY_KINDS: Record<string, string> = {
  "amenity=restaurant": "restaurant",
  "amenity=cafe": "cafe",
  "tourism=attraction": "sights",
  "shop=supermarket": "supermarket",
  "amenity=fuel": "fuel",
  "amenity=charging_station": "charging",
  "amenity=parking": "parking",
  "amenity=pharmacy": "pharmacy",
  "tourism=hotel": "hotel",
  "amenity=atm": "atm",
  "amenity=toilets": "toilets",
  "amenity=post_office": "post",
  "shop=butcher": "butcher",
  "shop=bakery": "bakery",
  "shop=hairdresser": "hairdresser",
  "amenity=doctors": "doctors",
  "amenity=bank": "bank",
  "tourism=museum": "museum",
  "amenity=bar": "bar",
  "amenity=pub": "bar",
  "amenity=biergarten": "bar",
};

/**
 * The other kinds, one line a key: `value`, or `value+key=value` for tags that mean the same to
 * whoever looks for one. Of two kinds with the same word in a language the first gets it.
 */
const LIST = `
amenity: hospital+healthcare=hospital dentist+healthcare=dentist veterinary clinic+healthcare=clinic
amenity: cinema theatre library police townhall fire_station courthouse university+amenity=college
amenity: school kindergarten childcare music_school driving_school language_school prison
amenity: swimming_pool=leisure drinking_water fountain bbq recycling place_of_worship monastery
amenity: fast_food+amenity=food_court ice_cream+shop=ice_cream nightclub casino+amenity=gambling+leisure=adult_gaming_centre
amenity: car_wash car_rental car_sharing bicycle_rental bicycle_parking bicycle_repair_station taxi
amenity: bus_station ferry_terminal boat_rental vehicle_inspection
amenity: post_box parcel_locker bureau_de_change marketplace internet_cafe coworking_space
amenity: luggage_locker public_bookcase community_centre+amenity=social_centre arts_centre animal_shelter
amenity: nursing_home public_bath planetarium crematorium
leisure: playground+leisure=indoor_play park garden dog_park sports_centre pitch
leisure: fitness_centre fitness_station sauna stadium ice_rink bowling_alley miniature_golf golf_course
leisure: horse_riding water_park trampoline_park escape_game amusement_arcade dance marina
leisure: nature_reserve swimming_area+leisure=bathing_place beach_resort disc_golf_course bird_hide
tourism: camp_site caravan_site viewpoint zoo aquarium theme_park gallery hostel guest_house chalet
tourism: motel alpine_hut+tourism=wilderness_hut picnic_site artwork
natural: beach cave_entrance spring hot_spring peak
waterway: waterfall
landuse: cemetery+amenity=grave_yard
historic: castle+historic=fort ruins monument memorial archaeological_site city_gate
man_made: lighthouse
emergency: defibrillator ambulance_station
railway: station+railway=halt tram_stop
highway: bus_stop rest_area
aeroway: aerodrome
healthcare: physiotherapist psychotherapist midwife speech_therapist occupational_therapist
healthcare: podiatrist alternative laboratory blood_donation
office: lawyer notary tax_advisor accountant architect estate_agent insurance employment_agency
office: translator diplomatic
craft: electrician plumber carpenter painter roofer glaziery upholsterer brewery winery watchmaker
craft: photographer+shop=photo+shop=camera shoemaker+shop=shoe_repair pottery electronics_repair
shop: tailor+craft=tailor+craft=dressmaker locksmith+craft=locksmith+craft=key_cutter
shop: car_repair car car_parts tyres motorcycle motorcycle_repair bicycle
shop: books clothes+shop=boutique+shop=fashion shoes jewelry watches department_store mall
shop: convenience greengrocer farm beverages alcohol wine tea coffee cheese deli pastry confectionery
shop: chocolate seafood health_food dairy frozen_food spices
shop: chemist cosmetics perfumery beauty massage tattoo optician hearing_aids+healthcare=audiologist
shop: medical_supply herbalist
shop: florist garden_centre pet pet_grooming hardware doityourself+shop=trade furniture kitchen
shop: houseware carpet lighting bed curtain appliance electronics electrical computer mobile_phone hifi
shop: toys games video_games baby_goods music musical_instrument sports outdoor fishing
shop: stationery newsagent kiosk tobacco e-cigarette lottery copyshop gift antiques second_hand+shop=charity
shop: art craft fabric sewing leather laundry+shop=laundrette dry_cleaning travel_agency ticket
shop: funeral_directors pawnbroker variety_store cannabis
`;

export interface ListedKind {
  /** The schema's kind: `leisure=playground`. */
  id: string;
  /** What the search index is asked for, as its `osm_tag`: `leisure:playground`. */
  tags: string[];
}

export const KINDS: ListedKind[] = LIST.trim()
  .split("\n")
  .flatMap((line) => {
    const [key = "", values = ""] = line.split(": ");
    return values.split(" ").map((entry) => {
      const [first = "", ...more] = entry.split("+");
      // (`swimming_pool=leisure`: next to its like, though its key is another)
      const [value = "", own = key] = first.split("=");
      const tags = [`${own}=${value}`, ...more];
      return { id: tags[0] as string, tags: tags.map((tag) => tag.replace("=", ":")) };
    });
  });

/** What a town has one of, or few: "Flughafen Köln", "Berlin Zoo" mean that one, not a list. */
export const ONE_PER_TOWN = new Set([
  "aeroway=aerodrome",
  "amenity=bus_station",
  "amenity=planetarium",
  "amenity=townhall",
  "amenity=university",
  "historic=castle",
  "leisure=stadium",
  "railway=station",
  "tourism=aquarium",
  "tourism=theme_park",
  "tourism=zoo",
]);

/** What people choose between: the list has notable ones first, not the nearest (nearbyRank.ts). */
export const RANKED = new Set(
  `tourism: zoo aquarium theme_park gallery viewpoint artwork hostel guest_house motel chalet
tourism: camp_site alpine_hut
historic: castle ruins monument archaeological_site city_gate
natural: beach cave_entrance hot_spring
waterway: waterfall
man_made: lighthouse
leisure: park garden nature_reserve water_park
amenity: ice_cream nightclub theatre
craft: brewery winery`
    .split("\n")
    .flatMap((line) => {
      const [key, values = ""] = line.split(": ");
      return values.split(" ").map((value) => `${key}=${value}`);
    }),
);

/**
 * How places of a kind are tagged too, for the search's ranking only: a stadium is often mapped as its
 * pitch, a castle as a sight. "Nearby" lists don't ask for these: most sports centres are no pool. What
 * is also a building of the kind (building=school) needs no entry. Found with places that have the kind's
 * word in their name (docs/architecture.md, "What isn't of that kind").
 */
export const ALSO_TAGGED: Record<string, string> = {
  "leisure=stadium": "leisure=pitch leisure=sports_centre leisure=track leisure=ice_rink",
  "leisure=swimming_pool": "leisure=sports_centre leisure=water_park",
  "leisure=pitch": "leisure=sports_centre",
  "railway=station": "building=train_station building=transportation",
  "historic=castle":
    "tourism=attraction tourism=museum historic=ruins historic=archaeological_site historic=manor",
  "shop=supermarket": "shop=convenience shop=grocery",
  "shop=bakery": "shop=pastry craft=bakery",
  // (Nuremberg's airport isn't called "Flughafen", its terminal is)
  "aeroway=aerodrome": "aeroway=terminal",
  "amenity=kindergarten": "amenity=childcare",
  "amenity=townhall":
    "building=public building=civic building=government office=government tourism=attraction",
  // (older Spielhallen)
  "amenity=casino": "leisure=amusement_arcade",
  "amenity=theatre": "amenity=cinema",
  "amenity=cinema": "amenity=theatre",
  "amenity=clinic": "amenity=hospital",
  "amenity=doctors": "amenity=clinic",
  "amenity=public_bath": "leisure=water_park",
  "natural=beach": "leisure=beach_resort",
  "tourism=camp_site": "tourism=caravan_site",
  "tourism=museum": "tourism=gallery",
  // (what OSM tags them today)
  "amenity=nursing_home": "amenity=social_facility",
  "historic=monument": "historic=memorial",
  "shop=watches": "craft=clockmaker craft=watchmaker",
  "craft=watchmaker": "craft=clockmaker shop=watches",
};

/**
 * Words only the search's ranking knows as a kind of place, for the tags (`kinds.txt`). The apps offer no
 * category for them: the index doesn't say which religion a place of worship is for ("Churches nearby"), or
 * the word is one part of a kind ("Grundschule", "Hausarzt"). Towns called so (Kapelle, Burg, Strand) and
 * short words are fine here: a town still leads in its own country, and only the whole query counts.
 * Without the ones that nearly always mean the place (Porto, Münster) or are the start of one (Port, Bar).
 */
export const RANKING_WORDS: { tags: string[]; words: string }[] = [
  {
    tags: [
      "amenity=place_of_worship",
      ...["church", "chapel", "cathedral", "mosque", "synagogue"].map((v) => `building=${v}`),
      "historic=church",
    ],
    words: `church|churches|chapel|chapels|cathedral|cathedrals|mosque|mosques|synagogue|synagogues|kirche|kathedrale
      |moschee|moscheen|synagoge|synagogen|kerk|kapel|kathedraal|moskee|moskeeën|église|églises|chapelle|chapelles
      |cathédrale|cathédrales|mosquée|mosquées|cami|camii|camiler|kilise|kiliseler|mescit|sinagog|مسجد|جامع|مساجد|كنيسة
      |كنائس|كاتدرائية|iglesia|capilla|capillas|catedral|catedrales|mezquita|mezquitas|ermita|sinagoga|chiesa|chiese
      |cappella|cappelle|cattedrale|moschea|kościół|kościoły|kaplica|katedra|meczet|synagoga|cerkiew|igreja|igrejas|capela
      |capelas|mesquita|kostel|kostely|kaple|katedrála|mešita|kirke|kirker|domkirke|moské|kyrka|kyrkor|kapell|domkyrka|katedral
      |kapelle|kapellen|iglesias|duomo|basilica|basilika|basiliek|basilique|basiliques|basílica|basílicas|bazylika
      |bazilika|bazilikası`,
  },
  {
    tags: [
      "historic=castle",
      "historic=fort",
      "historic=manor",
      "historic=ruins",
      "historic=archaeological_site",
      "tourism=attraction",
      "tourism=museum",
      "building=castle",
    ],
    words: "burg|castello|castel|alcázar|rocca|ruine|burgruine",
  },
  {
    tags: [
      "man_made=tower",
      "man_made=water_tower",
      "man_made=communications_tower",
      "historic=tower",
      "historic=castle",
      "historic=city_gate",
      "historic=citywalls",
      "tourism=viewpoint",
      "tourism=attraction",
    ],
    words: `tower|towers|turm|türme|aussichtsturm|aussichtstürme|tour|tours|toren|torens|kule|kulesi|برج|أبراج|torre|torres
      |torri|wieża|wieże|věž|věže|tårn|torn`,
  },
  {
    tags: [
      "natural=beach",
      "leisure=beach_resort",
      "leisure=swimming_area",
      "leisure=bathing_place",
    ],
    words: "strand|strände|stranden",
  },
  {
    tags: [
      "leisure=marina",
      "landuse=harbour",
      "landuse=port",
      "industrial=port",
      "harbour=yes",
      "amenity=ferry_terminal",
    ],
    words: "harbour|harbor|hafen|häfen|haven|havens|puerto|puertos|liman|přístav|havn|havne|hamn",
  },
  {
    tags: [
      "natural=water",
      "water=lake",
      "water=reservoir",
      "water=pond",
      "water=lagoon",
      "natural=bay",
    ],
    words:
      "lake|lakes|lac|lacs|lago|lagos|laghi|meer|meren|göl|gölü|بحيرة|jezioro|jeziora|jezero|jezera",
  },
  { tags: ["tourism=zoo", "tourism=aquarium", "tourism=theme_park"], words: "zoo" },
  {
    tags: ["leisure=fitness_centre", "leisure=sports_centre", "leisure=sports_hall"],
    words: "gym|gyms|turnhalle|turnhallen|sporthalle|sporthallen",
  },
  {
    tags: ["amenity=theatre", "amenity=arts_centre", "building=opera_house", "amenity=opera_house"],
    words: "opera|opera house|oper|opernhaus|opéra|ópera|teatro dell'opera|opéras",
  },
  { tags: ["amenity=marketplace"], words: "marché|marchés|mercato|mercati|wochenmarkt" },
  {
    tags: ["railway=station", "railway=halt", "building=train_station", "building=transportation"],
    words: `hauptbahnhof|centraal station|gare centrale|istasyon|stazione centrale|estación central|estação
      |dworzec główny|hlavní nádraží|hovedbanegård|hovedbanegården|centralstation|centralstationen`,
  },
  // (a small town's only one is for buses)
  { tags: ["amenity=bus_station"], words: "stazione|stazioni|estación|estaciones" },
  { tags: ["aeroway=terminal", "amenity=ferry_terminal"], words: "terminal|terminál" },
  {
    tags: ["highway=bus_stop", "railway=tram_stop", "public_transport=station"],
    words: "durak|duraklar",
  },
  {
    tags: [
      "amenity=doctors",
      "healthcare=doctor",
      "amenity=clinic",
      "healthcare=clinic",
      "healthcare=centre",
    ],
    words: `hausarzt|hausärzte|hausärztin|frauenarzt|frauenärztin|frauenärzte|gynäkologe|gynäkologie|kinderarzt|kinderärzte
      |kinderärztin|augenarzt|augenärzte|augenärztin|hautarzt|hautärzte|orthopäde|orthopädie|urologe|kardiologe|radiologie
      |huisarts|huisartsen|huisartsenpraktijk|surgery|gynécologue|pédiatre|ophtalmologue|dermatologue|cardiologue`,
  },
  {
    tags: ["amenity=school", "amenity=college"],
    words: `grundschule|grundschulen|gymnasium|gymnasien|realschule|realschulen|hauptschule|gesamtschule|gesamtschulen
      |berufsschule|primary school|primary schools|secondary school|secondary schools|high school|high schools|basisschool
      |basisscholen|middelbare school|école primaire|école élémentaire|lycée|lycées|ilkokul|ilkokulu|ortaokul|lise|lisesi|liceo
      |licei|scuola elementare|scuola primaria|scuola media|liceum|szkoła podstawowa|escola primária|escola secundária
      |základní škola|gymnázium|folkeskole|grundskola`,
  },
  {
    tags: ["shop=bakery", "shop=pastry", "craft=bakery", "amenity=cafe"],
    words: "bäcker|bakker|bakkers|bager|bagare",
  },
  { tags: ["shop=butcher"], words: "metzger|slager|slagers|slagter|slaktare" },
  {
    tags: ["shop=supermarket", "shop=convenience", "shop=grocery"],
    words:
      "grocery store|grocery stores|grocery|groceries|lebensmittel|lebensmittelladen|sklep spożywczy",
  },
  {
    tags: ["amenity=cafe", "amenity=restaurant", "amenity=bar", "shop=coffee"],
    words: "kavárna|kavárny",
  },
  {
    tags: [
      "amenity=restaurant",
      "amenity=fast_food",
      "amenity=pub",
      "amenity=bar",
      "tourism=hotel",
      "tourism=guest_house",
    ],
    words: `pizzeria|pizzerias|pizzerie|pizzería|pizzerías|trattoria|trattorie|osteria|osterie|gaststätte|gaststätten|gasthaus
      |gasthof|wirtshaus|wirtshäuser`,
  },
  {
    tags: ["amenity=parking", "building=parking"],
    words:
      "parkhaus|parkhäuser|tiefgarage|parkeergarage|parkeergarages|parking garage|multi-storey car park",
  },
  {
    tags: ["tourism=hotel", "tourism=hostel", "tourism=guest_house", "tourism=apartment"],
    words: "hostal|hostales",
  },
  { tags: ["amenity=veterinary"], words: "vet|vets" },
  // the apps' words for one kind that are as often tagged as another
  { tags: ["amenity=kindergarten"], words: "garderie" },
  { tags: ["amenity=school"], words: "maternelle|école maternelle" },
  { tags: ["tourism=hostel", "tourism=hotel"], words: "pansiyon|butik otel" },
  { tags: ["tourism=apartment"], words: "ferienwohnung|ferienwohnungen" },
  { tags: ["shop=hardware"], words: "bouwmarkt|bouwmarkten" },
  { tags: ["amenity=restaurant"], words: "churrasqueira" },
  { tags: ["craft=caterer"], words: "traiteur" },
  { tags: ["amenity=bar", "amenity=pub"], words: "herna" },
];

/**
 * Words that are the name of a place too: towns (place-kinds.ts --towns lists them), islands,
 * sights. They mean the kind only in the app's own language ("Strand" is a beach for a German, a
 * town in Norway and a street in London for others), and never complete to a longer word
 * ("Massa" to "Massage", "Castel" to "Castello").
 */
export const ALSO_NAMES: string[] = [
  "casa de campo",
  ...`alcazar banca belvedere berca bron burg campamento carregado castel castello cave chios dieren
faro feira flores fontaine fontana grotte grotten holic isola kastel kavarna kuchen
lido lomme loppi lotte mack march marche marin marina marke massa matera mercato olari
panorama pinto police pont rocca schilde strand street terme tierp trani turis vinga
vitre viveiro`.split(/\s/),
];

/**
 * Words the schema or a dictionary has for a kind, but who types them means the place: Tivoli,
 * Berlin's Tiergarten, the many towns called Berg.
 */
export const NEVER_KINDS = new Set("berg bergen burcht montana tiergarten tivoli".split(" "));

/**
 * Our own words, a language each: how people say it, plurals, and with `!` first the name the
 * apps show instead of the schema's ("Hospital Grounds"). The schema's search terms aren't used:
 * they are for an editor's list ("plaza" for a playground, "medicine" for a pharmacy).
 */
export const WORDS: Record<string, string> = {
  "amenity=pharmacy": `en !Pharmacy|pharmacies|drugstore; tr eczaneler; ar الصيدلية|صيدليات;
    es farmacias; it farmacie; pl apteki; pt farmácias; cs lékárny; da apoteker; sv !Apotek|apoteket`,
  "amenity=atm": `en atms|cash point; tr bankamatik|para çekme; ar صراف; es cajeros|cajero; it bancomat;
    pl bankomaty; pt !Caixa automático|multibanco|caixas automáticos; cs bankomaty;
    da hæveautomat|kontantautomat; sv bankomat|bankomater`,
  "amenity=bank": `en banks; de !Bank; nl !Bank; tr bankalar; ar مصرف|بنوك; es bancos; it banche; pl banki;
    pt bancos; cs banky; da banker; sv banker`,
  "amenity=bar": `ar بار; es bares|!Bar|coctelería; it !Bar|bar; pl !Bar|bary; pt bares; cs bary; da barer; sv barer`,
  "amenity=pub": `en pubs; es !Pub; it pub|birreria; pl puby|piwiarnia; pt pubs; cs hospody|pivnice;
    da værtshuse|bodega; sv pubar|krog; tr birahane|meyhane`,
  "amenity=restaurant": `tr restoran|restoranlar|lokantalar; ar مطاعم; es restaurantes|comer; it ristoranti|mangiare;
    pl restauracje|jedzenie; pt restaurantes|comer; cs restaurace|jídlo; da restauranter|spisested;
    sv restauranger|äta|mat`,
  "amenity=cafe": `tr kafeler|kahve|kahveci; ar مقاهي|كافيه|قهوة; es cafeterías|café|cafés; it caffetteria|caffè;
    pl kawiarnie|kawa; pt cafés|cafetaria; cs kavárny|káva; da caféer|kaffe; sv kaféer|kafé|fik|kaffe`,
  "amenity=fuel": `en gas|petrol; tr benzinlik|akaryakıt|benzin istasyonu; ar محطة بنزين|بنزين;
    es gasolineras|gasolinera; it distributore|benzinaio|benzina|distributore di benzina;
    pl stacja benzynowa|stacje paliw|benzyna; pt gasolineira|bomba de gasolina|gasolina|bombas de gasolina;
    cs benzínka|benzínová pumpa|čerpací stanice|benzínky; da tank|benzin|tankstationer;
    sv mack|bensin|bensinmack|bensinstationer|mackar`,
  "amenity=charging_station": `tr elektrikli araç şarj istasyonu|şarj; ar شحن سيارات;
    es punto de recarga|cargador|puntos de recarga|cargadores; it colonnina|colonnine|ricarica;
    pl ładowarka|stacja ładowania|ładowarki|stacje ładowania; pt carregador|posto de carregamento elétrico|carregadores;
    cs !Nabíjecí stanice|nabíječka|dobíjecí stanice|nabíječky; da ladestander|ladestationer|ladestandere;
    sv laddstolpe|laddstationer|laddstolpar`,
  "amenity=parking": `de !Parkplatz; tr park yeri|otoparklar; ar موقف سيارات|مواقف سيارات;
    es aparcamiento|parking|aparcamientos; it parcheggi|parcheggiare; pl parking|parkingi;
    pt parque de estacionamento|estacionar; cs parkoviště|parkování|garáže; da parkeringsplads|p-hus|parkeringshus;
    sv parkeringsplats|p-hus|parkeringshus|parkeringar`,
  "amenity=toilets": `ar !مرحاض|حمام|حمامات|دورة مياه; tr tuvaletler|lavabo; es aseos|aseo|servicios|baños|lavabo;
    it bagno|bagni|toilette|wc; pl !Toaleta|toalety|wc|ubikacja; pt wc|casa de banho|banheiro|sanitários;
    cs toalety|wc|záchod|záchody; da toiletter|wc; sv toalett|wc`,
  "amenity=post_office": `tr ptt; ar بريد|مكتب بريد; es correos|oficina de correos; it posta|poste|uffici postali;
    pl !Poczta|urząd pocztowy; pt correios|ctt; cs pošty; da posthus|postbutik; sv post|postombud`,
  "amenity=doctors": `en gp|physician; tr doktorlar|hekim|aile hekimi; ar أطباء|دكتور;
    es médicos|centro de salud|ambulatorio|doctor; it medico|medici|dottore; pl lekarz|lekarze|przychodnia|doktor;
    pt médico|médicos|centro de saúde|doutor; cs lékaři|doktor|ordinace; da læger|lægehus|doktor;
    sv läkare|vårdcentral|doktorer`,
  "tourism=museum": `ar متاحف; tr müzeler; es museos; it musei; pl muzea; pt museus; cs muzea; da museer; sv museer|muséer`,
  "tourism=hotel": `ar فنادق; tr oteller|konaklama; es hoteles|alojamiento; it hotel|alberghi|alloggio; pl hotele|nocleg|noclegi;
    pt hotéis|alojamento; cs hotely|ubytování; da hoteller|overnatning; sv hotell|boende`,
  "tourism=attraction": `tr gezilecek yerler|turistik yerler; ar معالم سياحية|أماكن سياحية;
    es qué ver|lugares de interés|atracciones|atracciones turísticas|turismo;
    it cosa vedere|attrazioni|attrazioni turistiche|cose da vedere; pl atrakcje|atrakcje turystyczne|zabytki|co zobaczyć;
    pt o que ver|atrações|atrações turísticas|pontos turísticos; cs památky|co vidět|turistické atrakce|zajímavosti;
    da seværdigheder|seværdighed|attraktioner; sv sevärdheter|sevärdhet|attraktioner`,
  "shop=supermarket": `tr süpermarketler|market|marketler; ar سوبرماركت|بقالة; es supermercados|súper;
    it supermercati|spesa; pl supermarkety|spożywczy|sklep spożywczy|zakupy; pt !Supermercado|supermercados|hipermercado;
    cs supermarkety|potraviny|nákup; da supermarkeder|dagligvarer; sv !Matbutik|supermarket|mataffärer|matbutiker|livsmedel`,
  "shop=bakery": `tr fırınlar|ekmek; ar مخابز|فرن; es panaderías|pan; it fornaio|forno|panetteria|panifici|pane;
    pl piekarnie|chleb; pt padarias|pão; cs pekárna|pekárny|pekařství; da bagere|bageri; sv bagerier`,
  "shop=butcher": `tr kasaplar; ar ملحمة|لحام; es carnicerías|carnicero; it macelleria|macellerie;
    pl rzeźnik|mięsny|masarnia; pt talhos|açougue; cs řezník|řeznictví|maso; da slagtere|slagterbutik; sv slaktare|charkuteri`,
  "shop=hairdresser": `en barbers|haircut|hair salons; tr berber|kuaförler; ar كوافير|صالون حلاقة;
    es peluquerías|barbería|peluquero; it barbiere|parrucchieri|parrucchiera; pl salon fryzjerski|barber|fryzjerzy;
    pt !Cabeleireiro|barbeiro|barbearia|cabeleireiros; cs kadeřník|holič|kadeřnice|kadeřnictví;
    da frisører|barber; sv !Frisör|frisörer|barberare|frisersalong`,
  "amenity=hospital": `en !Hospital|hospitals|emergency room; de Krankenhäuser|Spital|Klinikum|Notaufnahme;
    nl !Ziekenhuis|ziekenhuizen|spoedeisende hulp; fr !Hôpital|hôpitaux|urgences; tr hastaneler|acil servis;
    ar !مستشفى|مستشفيات; es !Hospital|hospitales|urgencias; it ospedali|pronto soccorso; pl !Szpital|szpitale;
    pt hospitais|urgências; cs !Nemocnice|pohotovost; da !Sygehus|hospital|sygehuse|hospitaler|skadestue;
    sv !Sjukhus|lasarett|akutmottagning`,
  "amenity=dentist": `en dentists|dental clinic; de Zahnärzte|Zahnarztpraxis; nl tandartsen|tandartspraktijk;
    fr dentistes|cabinet dentaire; tr diş hekimi|dişçiler; ar دكتور أسنان|أطباء أسنان; es dentistas|clínica dental;
    it dentisti|studio dentistico; pl stomatolog|dentyści; pt dentistas|clínica dentária; cs zubaři|stomatolog;
    da tandlæger|tandlægehus; sv tandläkarna|tandvård`,
  "amenity=veterinary": `en !Vet|veterinary|vets|veterinarian|animal hospital; de !Tierarzt|Tierärzte|Tierklinik|Tierärztin;
    nl dierenartsen|dierenkliniek; fr vétérinaires|clinique vétérinaire; tr veterinerler; ar طبيب بيطري|بيطري;
    es veterinarios|clínica veterinaria; it veterinari|clinica veterinaria; pl weterynarze|lecznica dla zwierząt;
    pt veterinários|clínica veterinária; cs !Veterinář|veterináři|zvěrolékař; da dyrlæger|dyreklinik; sv veterinärer|djursjukhus`,
  "amenity=clinic": `en clinics|medical centre|medical center; de Kliniken|Poliklinik|Medizinisches Versorgungszentrum;
    nl !Kliniek|polikliniek; fr !Centre médical|clinique|centre de santé; tr klinikler|sağlık merkezi; ar عيادات;
    es clínicas; it !Clinica|poliambulatorio; pl !Przychodnia|przychodnie|poliklinika; pt !Clínica|clínicas;
    cs polikliniky; da klinikker; sv kliniker|klinik`,
  "amenity=cinema": `en cinemas|movie theater|movies; de Kinos; nl bioscopen|film; fr cinémas|ciné; tr sinemalar;
    ar دور سينما; es cines; it cinema multisala; pl kina; pt cinemas; cs kina; da biografer; sv biografer|bio`,
  "amenity=theatre": `en theaters|theatre|theatres; de !Theater|Schauspielhaus; nl theaters|schouwburg; fr théâtres;
    tr tiyatrolar; ar مسارح; es teatros; it teatri; pl teatry; pt teatros; cs divadla; da teatre; sv teatrar`,
  "amenity=library": `en libraries; de Bibliotheken|Bücherei|Büchereien|Stadtbibliothek; nl bibliotheken; fr bibliothèques|médiathèque;
    tr kütüphaneler; ar !مكتبة|مكتبات; es bibliotecas; it biblioteche; pl biblioteki; pt bibliotecas; cs knihovny;
    da biblioteker; sv biblioteket`,
  "amenity=police": `en police station; de Polizeiwache|Polizeirevier|Polizeistation; nl !Politie|politiebureau; fr !Police|commissariat|gendarmerie;
    tr !Polis|polis merkezi|karakol; ar مركز شرطة; es comisaría|estación de policía; it !Polizia|carabinieri|questura;
    pl !Policja|komisariat|posterunek policji; pt !Polícia|esquadra|psp; cs policejní stanice; da politistation; sv polisstation`,
  "amenity=townhall": `en city hall|town halls; de !Rathaus|Gemeindeamt|Bürgeramt; nl stadhuis; fr !Mairie|hôtel de ville;
    tr belediye; ar بلدية; es !Ayuntamiento|municipalidad; it comune; pl !Urząd miasta|ratusz|urząd gminy;
    pt !Câmara municipal|junta de freguesia; cs !Městský úřad|radnice|obecní úřad; da kommune; sv rådhus|stadshus`,
  "amenity=fire_station": `de Feuerwehr; nl brandweer; fr pompiers; es bomberos; it vigili del fuoco|pompieri; pl straż pożarna;
    pt bombeiros; cs hasiči; da brandvæsen; sv räddningstjänst`,
  "amenity=university": `en !University|universities|college; de !Universität|Universitäten|Uni|Hochschule; nl !Universiteit|universiteiten|hogeschool;
    fr !Université|universités|fac; tr !Üniversite|üniversiteler; ar !جامعة|جامعات; es !Universidad|universidades;
    it atenei; pl !Uczelnia|uniwersytet|uczelnie; pt universidades|faculdade; cs !Univerzita|univerzity|vysoká škola;
    da !Universitet|universiteter; sv !Universitet|högskola`,
  "amenity=school": `en !School|schools; de !Schule|Schulen; nl scholen; fr !École|écoles; tr !Okul|okullar; ar !مدرسة|مدارس;
    es !Escuela|colegio|escuelas|colegios; it scuole; pl !Szkoła|szkoły; pt escolas; cs !Škola|školy; da !Skole|skoler; sv !Skola|skolor`,
  "amenity=kindergarten": `en !Kindergarten|preschool|kindergartens|nursery school; de !Kindergarten|Kita|Kindergärten|Kitas|Kindertagesstätte;
    nl kleuterscholen; fr !École maternelle|maternelle; tr !Anaokulu|kreş; ar !روضة أطفال|روضة; es !Jardín de infancia|guardería|preescolar;
    it asilo|scuola materna; pl !Przedszkole|przedszkola; pt !Infantário|jardim de infância|pré-escola; cs !Mateřská škola|školka|školky;
    da !Børnehave|vuggestue|børnehaver; sv !Förskola|dagis|förskolor`,
  "amenity=childcare": `en !Childcare|nursery|daycare|day care; nl kinderopvang|kinderdagverblijf; fr crèches|garderie; es !Cuidado infantil|ludoteca; it !Asilo nido|nido; pl żłobek; pt !Creche|berçário; cs !Jesle; da dagpleje; sv barnpassning; ar !حضانة; tr !Çocuk bakımı`,
  "leisure=playground": `en playgrounds|play area; de Spielplätze|Kinderspielplatz; nl speeltuinen|speelplaats;
    fr !Aire de jeux|aires de jeux|terrain de jeux|parc pour enfants; tr çocuk parkları|oyun parkı|oyun alanı;
    ar !ملعب أطفال|ملاعب أطفال|حديقة أطفال; es !Parque infantil|parques infantiles|zona de juegos|área de juegos;
    it parchi giochi|area giochi|parco giochi; pl place zabaw; pt parques infantis; cs hřiště|dětská hřiště;
    da legepladser; sv lekplatser|lekpark`,
  "leisure=park": `en parks; de Parks|Parkanlage; nl parken; fr parcs; tr parklar; ar حديقة عامة; es !Parque|parques; it parchi;
    pl parki; pt !Parque|parques|jardim público; cs parky; da parker; sv parker`,
  "leisure=swimming_pool": `en swimming pools|pool|pools|swimming; de !Schwimmbad|Freibad|Hallenbad|Schwimmbäder|Schwimmhalle|Freibäder;
    nl !Zwembad|zwembaden|zwemmen; fr piscines; tr havuz|yüzme; ar !مسبح|مسابح; es piscinas; it piscine; pl baseny|pływalnia;
    pt piscinas; cs !Bazén|koupaliště|plavecký bazén|bazény; da !Svømmehal|friluftsbad|svømmebad|svømmehaller;
    sv !Simhall|badhus|bad|utomhusbad|simhallar`,
  "leisure=sports_centre": `en !Sports center|sports centre|leisure centre; de !Sportzentrum|Sporthalle; nl !Sportcentrum|sporthal; it !Centro sportivo|palazzetto dello sport; es polideportivo; pl hala sportowa; pt pavilhão desportivo; cs sportovní hala; da !Sportscenter|idrætshal; sv !Sportcenter|idrottshall|sporthall; ar !مركز رياضي`,
  "leisure=pitch": `en !Sports pitch|football pitch|soccer field|sports field; de Sportplätze|Fußballplatz|Bolzplatz; nl sportvelden|voetbalveld;
    fr terrain de foot; tr futbol sahası; es !Campo deportivo|cancha|campo de fútbol; it !Campo sportivo|campo da calcio; pl boiska|boisko;
    pt campo de futebol; cs !Sportovní hřiště|fotbalové hřiště; da boldbane|fodboldbane; sv fotbollsplan`,
  "leisure=fitness_centre": `en !Gym|gyms|fitness center|fitness; de !Fitnessstudio|Fitness|Fitnessstudios|Fitness-Studio; nl sportschool|fitness|sportscholen;
    fr !Salle de sport|salle de fitness|centre de fitness; tr spor salonları|fitness|gym; ar جيم|نادي رياضي; es !Gimnasio|gimnasios|gym;
    it !Palestra|palestre; pl !Siłownia|siłownie|klub fitness; pt ginásios; cs !Posilovna|posilovny|fitko|fitness;
    da !Fitnesscenter|fitness; sv !Gym|gymmet|träning`,
  "leisure=sauna": `en saunas; de Saunen|Dampfbad; fr saunas; tr saunalar; es saunas; it saune; pt saunas; cs sauny; da saunaer; sv bastur|sauna`,
  "leisure=ice_rink": `en skating rink|ice skating; de Eisbahn|Schlittschuhlaufen|Eishalle; nl ijsbaan|schaatsen; fr patinoires; es patinaje sobre hielo;
    it pattinaggio; pl łyżwy; cs zimní stadion|bruslení; da skøjtehal; sv ishall`,
  "leisure=bowling_alley": `en bowling; de Bowling|Kegelbahn; nl bowlen|bowling; fr bowlings; tr bowling; es !Bolera|bowling; it bowling;
    pl bowling|kręgle; pt bowling; cs bowling; da bowling|bowlinghal; sv bowling`,
  "leisure=miniature_golf": `en !Mini golf|minigolf|crazy golf; de Minigolf; pt minigolfe`,
  "leisure=dog_park": `de Hundewiese|Hundeauslauf|Hundefreilauf|Hundezone; nl losloopgebied|hondenlosloopgebied; fr parc à chiens; es pipicán; it area cani`,
  "leisure=water_park": `en water parks|waterpark; de Spaßbad|Wasserpark|Aquapark; nl !Waterpark|waterparken; fr !Parc aquatique|parcs aquatiques; tr aquapark;
    pl aquapark|park wodny; cs aquapark; sv !Äventyrsbad|vattenpark`,
  "leisure=garden": `en gardens|botanical garden; de Gärten|botanischer Garten; fr jardins; es jardines; it giardini; pt jardins`,
  "leisure=stadium": `en stadiums; de Stadien; fr stades; es estadios; it stadi; pl stadiony; pt estádios; cs stadiony; da stadioner; sv !Stadion|arena|idrottsarena`,
  "leisure=horse_riding": `en !Riding school|horse riding|riding stable; de Reitstall|Reitschule|Reiterhof; nl !Manege|paardrijden|manege; fr équitation; es hípica; it maneggio; pl stadnina; cs jízdárna; da rideskole; tr !Binicilik merkezi|at binme|binicilik`,
  "leisure=escape_game": `en escape rooms|escape game; de Escape Rooms; fr escape room; es escape room; it escape rooms; pl pokój zagadek; pt escape room; cs únikovka|úniková hra`,
  "leisure=swimming_area": `en !Bathing spot|swimming lake|bathing area|wild swimming; de !Badestelle|Badesee|Strandbad|Badeseen; nl !Zwemplas|zwemwater;
    fr !Baignade|plan d'eau; es !Zona de baño|zonas de baño; it !Zona balneabile|balneazione; pl !Kąpielisko|kąpieliska; pt !Praia fluvial|zona balnear;
    cs !Přírodní koupaliště; da !Badested|badesø|badesteder; sv !Badplats|badplatser`,
  "leisure=nature_reserve": `en nature reserves; de Naturschutzgebiete; nl natuurgebied; es reserva natural; da naturreservater`,
  "leisure=dance": `en dance hall|dancing; de Tanzen|Tanzschule; nl dansschool; fr école de danse; es escuela de baile; it scuola di ballo`,
  "leisure=marina": `en marinas|yacht harbour; de Sportboothafen|Bootshafen; fr !Port de plaisance|marina; pl !Marina|port jachtowy`,
  "natural=beach": `en beaches; de Strände; nl stranden; fr plages; tr plaj|plajlar; ar شواطئ; es playas; it spiagge; pl plaże; pt praias; cs pláže;
    da strande; sv stränder|badstrand`,
  "tourism=camp_site": `en !Campsite|camping|campsites|campgrounds|campground; de Camping|Campingplätze|Zeltplatz; nl campings|kamperen; fr campings;
    tr kamp|kamp alanı|kamp alanları; ar تخييم|مخيم; es !Camping|campings|zona de acampada; it campeggi|camping; pl camping|kempingi|pole namiotowe;
    pt campismo|acampamento; cs kempy|kempink|autokemp; da camping|campingpladser; sv camping|campingplatser`,
  "tourism=caravan_site": `en !Motorhome site|rv parks|camper stop|motorhome parking; de !Wohnmobilstellplatz|Wohnmobilstellplätze|Womo Stellplatz|Stellplatz;
    nl !Camperplaats|camperplaatsen; fr !Aire de camping-car|aires de camping-car|aire camping car; es área de autocaravanas|autocaravanas;
    it area sosta camper|area camper; pl camper park; pt autocaravanas; cs stellplatz; sv ställplatser`,
  "tourism=viewpoint": `en viewpoints|lookout|scenic view; de Aussichtspunkte|Aussicht; nl uitzichtpunten|uitzicht; fr points de vue|belvédère|panorama; tr manzara|seyir terası;
    ar إطلالة; es !Mirador|miradores|vistas; it belvedere|punti panoramici|panorama; pl punkty widokowe; pt miradouros|mirante; cs !Vyhlídka|vyhlídky|výhled;
    da udsigt|udsigtspunkter; sv utsikt|utsiktsplats`,
  "tourism=zoo": `en zoos; de Tierpark|Zoos|Tiergarten|Wildpark; nl dierentuinen; es !Zoo|zoológico; it zoo|bioparco; pt !Zoo|jardim zoológico; cs zoologická zahrada; da !Zoo|zoologisk have; sv djurpark`,
  "tourism=theme_park": `en !Theme park|amusement park|theme parks; de !Freizeitpark|Vergnügungspark|Freizeitparks|Themenpark; nl !Pretpark|attractiepark|pretparken;
    fr !Parc d'attractions|parcs d'attractions; tr lunapark; ar مدينة ملاهي|ملاهي; es parque temático; it !Parco divertimenti|parco a tema|luna park;
    pl wesołe miasteczko|parki rozrywki; pt parque temático; cs lunapark; da tivoli|forlystelsesparker; sv nöjesparker|tivoli`,
  "tourism=gallery": `en art galleries; de Kunstgalerien; nl kunstgalerie|galerij; fr galeries d'art|galerie d'art; es galerías de arte; it gallerie d'arte; pl !Galeria sztuki|galerie sztuki; pt galerias de arte;
    da kunstgallerier; sv konstgallerier`,
  "tourism=hostel": `en hostels|youth hostel; de Jugendherberge|Hostels|Jugendherbergen; nl hostel; fr hostel; tr !Hostel|hostel; es hostel|albergue juvenil; it ostelli|hostel; pl schronisko młodzieżowe; pt albergue|pousada da juventude; cs hostely; da hostel; sv vandrarhem|hostel`,
  "tourism=guest_house": `en guest houses|bed and breakfast|b&b; de Pensionen|Gästehaus|Privatzimmer; nl bed and breakfast|b&b; fr maison d'hôtes|chambres d'hôtes; tr pansiyon|butik otel; es !Casa de huéspedes|pensión|casa rural;
    it b&b|bed and breakfast|affittacamere; pl pensjonaty|pokoje gościnne|kwatery; pt residencial|turismo rural; cs penziony; da bed and breakfast|pensionat; sv pensionat|bed and breakfast`,
  "tourism=chalet": `en !Holiday home|holiday cottages|holiday house|vacation rental; de Ferienhäuser|Ferienwohnung|Ferienwohnungen; nl vakantiehuizen|vakantiewoning; fr gîtes; it !Casa vacanze|case vacanze; es !Casa de vacaciones|bungalow; pl !Domek letniskowy|domki; da feriehuse|sommerhus; sv stugor|stuguthyrning`,
  "tourism=alpine_hut": `en !Mountain hut|mountain huts; de Berghütten|Schutzhütte|Almhütte; nl berghutten; fr !Refuge|refuges de montagne|refuge de montagne; es refugios de montaña; it !Rifugio|rifugi|rifugio alpino;
    pl schroniska górskie|schronisko; pt refúgio de montanha; cs horské chaty|chata; da bjerghytter; sv !Fjällstuga|fjällstugor`,
  "tourism=picnic_site": `en picnic area|picnic areas|picnic; de Picknick|Rastplatz zum Picknicken; nl picknicktafel; fr pique-nique; es merendero|área de picnic; it area pic nic|picnic; pl piknik; pt !Parque de merendas|piquenique; cs piknik; da picnic; sv picknick`,
  "tourism=artwork": `en !Public art|street art|sculpture|sculptures|statue; de !Kunst im öffentlichen Raum|Skulptur|Skulpturen|Streetart; nl !Kunstwerk|kunstwerken|standbeeld; fr !Œuvre d'art|sculptures; es !Obra de arte|esculturas; it !Opera d'arte|sculture; pl rzeźby; cs sochy`,
  "amenity=drinking_water": `en water fountain|drinking fountain|water refill; de Trinkbrunnen|Trinkwasserbrunnen; nl !Drinkwater|watertappunt|drinkfontein; fr point d'eau|fontaine à eau; tr içme suyu çeşmesi|çeşme; es fuente de agua|fuente de agua potable; it acqua potabile|fontanelle; pl poidełko|źródełko; pt !Água potável|bebedouro; cs pítko; da vandpost; sv vattenpost`,
  "amenity=fountain": `en fountains; de Brunnen; nl fonteinen; fr fontaines; tr fıskiye; es !Fuente|fuentes; it !Fontana|fontane; pl fontanny; pt !Fonte|chafariz; cs !Fontána|kašna; da fontæne; sv fontäner`,
  "amenity=bbq": `en !Barbecue area|bbq|barbecue; de !Grillplatz|Grillplätze|Grillstelle; nl !Barbecueplek|bbq; fr !Barbecue|bbq; tr !Mangal yeri|mangal; ar !مكان شواء; es !Barbacoa|barbacoas; it !Area barbecue|barbecue; pl !Miejsce na grilla|miejsce na ognisko; pt !Churrasqueira; cs !Ohniště|gril; da !Grillplads|grillpladser|bålplads; sv !Grillplats|grillplatser`,
  "amenity=recycling": `en recycling center|recycling bin|bottle bank|recycling centre; de !Altglascontainer|Glascontainer|Wertstoffhof|Recyclinghof|Altkleidercontainer; nl !Glasbak|milieustraat|glasbakken|recyclingcontainer; fr déchetterie|tri sélectif|conteneur à verre; tr geri dönüşüm kutusu; es punto limpio|contenedor de reciclaje; it isola ecologica|campana del vetro; pl !Recykling|pszok; pt ecoponto|ecocentro; cs !Tříděný odpad|sběrný dvůr; da genbrugsplads|genbrugsstation; sv återvinningscentral|återvinningsstation`,
  "amenity=place_of_worship": `en !Place of worship|places of worship; de !Gotteshaus|Gotteshäuser; nl gebedshuizen; fr lieux de culte; es !Lugar de culto|lugares de culto; it luoghi di culto; pl !Miejsce kultu; pt !Local de culto; cs !Bohoslužebné místo; da !Gudshus; sv !Gudstjänstlokal`,
  "amenity=monastery": `en !Monastery|monasteries|abbey; de !Kloster|Klöster; nl !Klooster|kloosters; fr !Monastère|abbaye|monastères; tr !Manastır; ar !دير; es !Monasterio|monasterios|convento; it monasteri|abbazia; pl !Klasztor|klasztory; pt mosteiros; cs !Klášter|kláštery; da !Kloster; sv !Kloster`,
  "amenity=prison": `en !Prison|jail; de !Gefängnis|Justizvollzugsanstalt; nl !Gevangenis; fr !Prison; ar !سجن; es !Prisión|cárcel; it prigione; pl !Więzienie; cs !Věznice; da !Fængsel; sv !Fängelse`,
  "amenity=fast_food": `en takeaway food|chippy|fast food restaurants; de !Imbiss|Imbissbude|Pommesbude|Schnellrestaurant; nl !Snackbar|frituur|fastfood|friet; fr fast food|snack; tr büfe|hazır yemek; es fast food; it tavola calda|fast food; pl !Fast food; pt fast food; cs fast food|občerstvení; da grillbar|pølsevogn; sv gatukök|korvkiosk`,
  "amenity=ice_cream": `en !Ice cream parlour|ice cream|gelato|ice cream shop; de !Eisdiele|Eisdielen|Eis|Eissalon; nl ijs|ijssalons|ijsje; fr !Glacier|glaces|glaciers; tr dondurma; ar !مثلجات|بوظة|آيس كريم; es helado|helados|heladerías; it gelato|gelaterie; pl lody|lodziarnie; pt gelado|gelados|gelataria|geladarias; cs zmrzlinárna; da !Isbutik|ismejeri|is; sv !Glassbar|glass|glasskiosk`,
  "amenity=nightclub": `en !Night club|nightclubs|clubs|disco; de !Diskothek|Disco|Nachtclub|Disko|Diskotheken; nl !Nachtclub|discotheek|nachtclubs; fr boîtes de nuit|discothèque|club; tr gece kulüpleri|disko; es discotecas; it discoteche; pl !Klub nocny|dyskoteka|dyskoteki; pt discotecas; cs !Noční klub|diskotéka; da natklubber|diskotek; sv nattklubbar`,
  "amenity=casino": `en casinos; de Casino|Spielbank|Spielhalle|Spielothek; fr casinos; es casinos; it casinò; cs casino; da casino; sv casino`,
  "amenity=car_wash": `en car washes; de !Autowaschanlage|Waschanlage|Waschstraße|Autowäsche; nl autowasstraten|wasstraat; fr !Lavage auto|station de lavage|lavage voiture; tr oto yıkama; ar مغسلة سيارات; es !Lavado de coches|lavadero de coches|autolavado; it autolavaggi; pl myjnia|myjnie; pt lavagem auto|lavagem de carros; cs myčka|myčka aut; da vaskehal|autovask; sv biltvättar`,
  "amenity=car_rental": `en car hire|rent a car; de Mietwagen|Autoverleih; nl auto huren|autoverhuur; fr location voiture|location de voitures; tr rent a car|oto kiralama; ar تأجير سيارات; es !Alquiler de coches|alquiler de vehículos; it autonoleggio|noleggio auto; pl wynajem samochodów; pt !Aluguer de carros|rent a car|aluguer de automóveis; cs autopůjčovna|půjčovna aut; da billeje|biludlejning; sv hyrbil|biluthyrning`,
  "amenity=car_sharing": `en !Car sharing|carsharing; de !Carsharing|Car-Sharing; nl deelauto|deelauto's; fr !Autopartage; tr araç paylaşımı; es !Carsharing|coche compartido; it !Car sharing|carsharing; pl !Carsharing; pt !Partilha de carros|carsharing; cs !Sdílení aut|carsharing; da !Delebil|delebiler; sv !Bilpool|bilpooler`,
  "amenity=bicycle_rental": `en !Bike rental|bike hire|bike share|bicycle rental; de Fahrradvermietung|Radverleih|Leihräder|Leihfahrrad; nl fiets huren|deelfiets|ov-fiets; fr location vélo|vélos en libre-service; tr bisiklet kirala; es !Alquiler de bicis|alquiler de bicicletas; it noleggio bici|bike sharing; pl rowery miejskie|wypożyczalnia rowerów; pt aluguer de bicicletas|bicicletas partilhadas; cs půjčovna kol; da cykelleje|bycykler; sv hyrcykel|lånecyklar`,
  "amenity=bicycle_parking": `en !Bike parking|bike rack|bicycle parking|bike racks; de !Fahrradständer|Fahrradparkplatz|Fahrradparkhaus|Fahrradstellplatz; nl fietsenstallingen|fietsenrek; fr !Parking vélo|parking vélos|parking à vélos; es !Aparcabicis|aparcamiento de bicicletas; it !Parcheggio bici|rastrelliera; pl stojak na rowery; pt parque de bicicletas; cs !Stojany na kola|stojan na kola; da cykelstativ|cykelparkering; sv cykelställ|cykelparkering`,
  "amenity=bicycle_repair_station": `en !Bike repair station|bike pump|bicycle pump; de Fahrradpumpe|Luftpumpe; nl !Fietspomp; fr pompe à vélo; pl !Stacja naprawy rowerów; cs !Servisní stojan na kola; da cykelpumpe; sv cykelpump; es !Estación de reparación de bicicletas; pt !Estação de reparação de bicicletas`,
  "amenity=taxi": `en taxi|taxis|cab|taxi rank; de Taxi|Taxis; nl taxi|taxi's; fr taxi|taxis; tr taksi; ar تاكسي; es taxi|taxis; it taxi; pl taxi|taksówka|taksówki; pt táxi|táxis; cs taxi; da taxa|taxi; sv taxi`,
  "amenity=bus_station": `en !Bus station|bus terminal|coach station; de !Busbahnhof|ZOB|Busterminal; nl busstations; fr gares routières; tr otogar|otobüs garajı; ar !محطة حافلات; es !Estación de autobuses|terminal de autobuses; it !Autostazione|stazione degli autobus; pl dworce autobusowe|dworzec pks; pt terminal rodoviário|central de camionagem; cs !Autobusové nádraží; da !Busterminal|busstation; sv !Bussterminal|busstation`,
  "amenity=ferry_terminal": `en ferry; de !Fähranleger|Fähre|Schiffsanleger; nl !Veerboot|veer|pont; fr !Gare maritime|ferry; tr !Feribot iskelesi|iskele|feribot; ar !محطة عبارات; es !Terminal de ferry|ferry; it !Terminal traghetti|traghetto|traghetti; pl prom|przystań promowa; pt !Terminal de ferry|ferry; cs !Přívoz|trajekt; da !Færgeterminal|færge; sv färja|färjeläge`,
  "amenity=boat_rental": `en boat hire; de Bootsvermietung|Kanuverleih; nl !Bootverhuur|boot huren; fr !Location de bateaux|location de canoë; es alquiler de barcas; it noleggio barca; pl kajaki; cs půjčovna loděk; sv kanotuthyrning`,
  "amenity=vehicle_inspection": `en mot|mot test|vehicle test; de !TÜV|Hauptuntersuchung|KFZ-Prüfstelle; nl !APK|apk keuring; fr !Contrôle technique; tr !Araç muayene; es itv; it !Revisione auto; pl przegląd techniczny; pt !Inspeção automóvel; cs !Stanice technické kontroly|stk; da !Synshal|bilsyn; sv !Bilbesiktning|bilprovning`,
  "amenity=post_box": `en !Post box|mailbox|letter box|letterbox|postbox; de Briefkästen; nl brievenbussen; fr !Boîte aux lettres|boîtes aux lettres; tr !Posta kutusu; ar !صندوق بريد; es !Buzón|buzones; it !Cassetta postale|cassetta delle lettere|buca delle lettere; pl skrzynki pocztowe; pt marcos de correio; cs poštovní schránky; da postkasser; sv brevlådor`,
  "amenity=parcel_locker": `en parcel lockers|parcel box; de !Packstation|Packstationen|Paketstation; nl pakketautomaat; fr consigne colis; es taquilla de paquetes; it !Punto di ritiro pacchi|locker; pl !Paczkomat|paczkomaty|automat paczkowy; pt locker; cs !Výdejní box|zásilkovna; da pakkebokse|pakkeshop; sv !Paketbox|paketskåp|paketautomat`,
  "amenity=bureau_de_change": `en money exchange|currency exchange; de !Wechselstube|Geldwechsel; nl geld wisselen; fr bureaux de change; tr !Döviz bürosu|döviz; ar !صرافة; es casa de cambio; it cambio valuta; pl kantory|kantor wymiany walut; pt !Casa de câmbio; cs směnárny; da vekselkontor; sv !Växlingskontor|valutaväxling`,
  "amenity=marketplace": `en !Market|markets|farmers market; de !Wochenmarkt|Markthalle|Bauernmarkt; nl !Markt|weekmarkt; fr marchés; tr !Pazar|pazar yeri|semt pazarı; ar !سوق|أسواق; es mercados|mercadillo; it mercati; pl !Targ|targowisko|hala targowa|bazar; pt mercados|feira; cs !Trh|tržnice|farmářské trhy; da !Marked|torvehal|torvehaller; sv !Marknad|saluhall|marknader`,
  "amenity=community_centre": `en !Community center|community centre; de !Gemeindezentrum|Bürgerhaus|Jugendzentrum; nl !Buurthuis|wijkcentrum|dorpshuis; fr !Centre social|salle des fêtes|maison de quartier; it centro civico; es casa de cultura; pl !Dom kultury; cs !Komunitní centrum|kulturní dům; da !Forsamlingshus|kulturhus; sv !Bygdegård|medborgarhus`,
  "amenity=arts_centre": `en !Arts center|arts centre; de !Kulturzentrum; fr !Centre culturel; es centro cultural; it centro culturale; pl centrum sztuki; pt centro cultural; cs kulturní centrum; sv kulturhus`,
  "amenity=animal_shelter": `de Tierheime; nl dierenasielen; fr !Refuge pour animaux|spa animaux; es protectora de animales; it !Canile|gattile; pt canil; cs útulek`,
  "amenity=nursing_home": `en care home|retirement home; de !Pflegeheim|Altenheim|Seniorenheim|Altersheim; nl verzorgingshuis|bejaardentehuis; fr !Maison de retraite|ehpad; tr !Huzurevi; ar !دار مسنين; es !Residencia de ancianos|residencia de mayores; it !Casa di riposo; pl !Dom opieki|dom seniora; pt !Lar de idosos; cs !Domov pro seniory|domov důchodců; sv !Äldreboende|vårdhem`,
  "amenity=public_bath": `en !Public baths|thermal bath|spa baths; de !Therme|Thermalbad|Thermen|Thermalbäder; nl !Badhuis|thermen; fr !Bains publics|bains thermaux|thermes; es !Baños públicos|baños termales|termas; it !Terme|bagni termali; pl !Termy|łaźnia; pt termas; cs !Lázně|termální lázně; sv spabad`,
  "amenity=luggage_locker": `en left luggage|luggage storage; de !Gepäckaufbewahrung|Schließfächer; nl !Bagagekluis|bagagekluizen; fr consigne; tr !Emanet dolabı|bagaj emanet; es consigna|consigna de equipajes; it !Deposito bagagli; pl !Przechowalnia bagażu; pt !Depósito de bagagem|cacifos; cs !Úschovna zavazadel; da !Bagageopbevaring; sv förvaringsskåp; ar !خزائن أمتعة`,
  "amenity=internet_cafe": `en !Internet café|cybercafé`,
  "amenity=coworking_space": `en coworking|coworking spaces; de !Coworking-Space|Coworking; nl !Coworking|flexwerken; fr !Coworking|espaces de coworking; es !Coworking; it !Coworking; pl coworking; cs !Coworking; da coworking; sv !Coworking`,
  "amenity=driving_school": `en driving schools; de Fahrschulen; nl rijscholen; fr auto-écoles; ar !مدرسة تعليم قيادة; es !Autoescuela|autoescuelas; it !Autoscuola|autoscuole; pl nauka jazdy|szkoła jazdy; pt escolas de condução; cs autoškoly; da køreskoler; sv !Körskola|trafikskolor|körskolor`,
  "amenity=courthouse": `en court; de Gerichte|Amtsgericht; nl !Rechtbank; fr palais de justice; es tribunal|juzgados; da !Domhus; sv !Tingsrätt|domstol`,
  "railway=station": `en !Train station|railway station|train stations|station; de !Bahnhof|Bahnhöfe; nl !Treinstation|station|treinstations; fr !Gare|gares|gare ferroviaire; tr !Tren istasyonu|gar|tren garı; ar !محطة قطار|محطة قطارات; es !Estación de tren|estación de trenes|estaciones de tren|estación|estaciones; it !Stazione ferroviaria|stazione|stazione dei treni|stazioni; pl !Dworzec kolejowy|stacja kolejowa|dworzec; pt !Estação de comboios|estação ferroviária|comboios; cs !Vlakové nádraží|nádraží|železniční stanice; da !Togstation|banegård|jernbanestation; sv !Tågstation|järnvägsstation|centralstation`,
  "railway=tram_stop": `en !Tram stop|tram stops|tram; de !Straßenbahnhaltestelle|Tramhaltestelle|Straßenbahn; nl !Tramhalte|tramhaltes; fr !Arrêt de tram|station de tram; tr !Tramvay durağı|tramvay; ar !محطة ترام; es !Parada de tranvía|tranvía; it !Fermata del tram|fermata tram; pl !Przystanek tramwajowy|tramwaj; pt !Paragem de elétrico; cs !Tramvajová zastávka|zastávka tramvaje; da !Letbanestation; sv !Spårvagnshållplats|spårvagn`,
  "highway=bus_stop": `en !Bus stop|bus stops; de !Bushaltestelle|Bushaltestellen|Haltestelle; nl !Bushalte|bushaltes; fr !Arrêt de bus|arrêts de bus; tr !Otobüs durağı|otobüs durakları; ar !موقف حافلات|موقف باص; es !Parada de autobús|parada de bus|paradas de autobús; it !Fermata dell'autobus|fermata autobus|fermata bus; pl !Przystanek autobusowy|przystanek|przystanki; pt !Paragem de autocarro|paragens de autocarro; cs !Autobusová zastávka|zastávka autobusu|zastávka; da !Busstoppested|stoppested; sv !Busshållplats|hållplats|busshållplatser`,
  "highway=rest_area": `en rest areas|rest stop; de !Rastplatz|Rastplätze|Autobahnparkplatz; nl !Verzorgingsplaats|rustplaats; fr aires de repos; pl !Miejsce obsługi podróżnych|mop; cs !Odpočívadlo; da rastepladser; sv rastplatser`,
  "aeroway=aerodrome": `en !Airport|airports; de !Flughafen|Flughäfen|Flugplatz; nl !Luchthaven|vliegveld|luchthavens; fr !Aéroport|aéroports; tr !Havalimanı|havaalanı; ar !مطار|مطارات; es !Aeropuerto|aeropuertos; it !Aeroporto|aeroporti; pl !Lotnisko|port lotniczy|lotniska; pt !Aeroporto|aeroportos; cs !Letiště; da !Lufthavn|lufthavne; sv !Flygplats|flygplatser`,
  "emergency=defibrillator": `en defibrillators|aed; de Defibrillatoren|Defi|aed; nl aed|aed's; fr défibrillateurs|dae; es desfibriladores|dea; it defibrillatori|dae; pl aed|defibrylatory; pt dae; cs aed; da hjertestartere|aed; sv hjärtstartare|aed`,
  "emergency=ambulance_station": `en ambulance; de Rettungsdienst; pl pogotowie; cs záchranka`,
  "natural=cave_entrance": `en !Cave|caves; de !Höhle|Höhlen|Tropfsteinhöhle; nl !Grot|grotten; fr !Grotte|grottes; tr !Mağara|mağaralar; ar !كهف|كهوف; es !Cueva|cuevas; it !Grotta|grotte; pl !Jaskinia|jaskinie; pt !Gruta|grutas; cs !Jeskyně; da !Grotte|hule; sv !Grotta|grottor`,
  "natural=spring": `en !Water spring|Spring water source|water spring|natural spring|springs; de Quellen; nl waterbron|bronnen; fr !Source d'eau|sources; es manantiales; it sorgenti; pl źródła; cs prameny|studánka; da !Kildevæld`,
  "natural=hot_spring": `en hot springs|thermal springs; de Thermalquellen; fr sources chaudes; es fuentes termales; it sorgenti termali; pl gorące źródła; sv varm källa`,
  "natural=peak": `en !Summit|mountain peak|mountain|mountains|peaks; de !Berggipfel|Gipfel|Berg|Berge; nl !Bergtop|berg|bergen; fr !Sommet|sommets|montagne; tr !Dağ zirvesi|zirve; ar !قمة جبل; es !Cima|cumbre|montaña; it !Vetta|montagna; pl !Szczyt|szczyty; pt !Cume|montanha; cs !Vrchol|vrcholy; da !Bjergtop|bjerg; sv !Bergstopp|berg|fjäll`,
  "waterway=waterfall": `en waterfalls; de Wasserfälle; nl watervallen; fr !Cascade|cascades|chute d'eau; tr şelaleler; ar شلالات; es cascadas|salto de agua; it cascate; pl wodospady; pt !Cascata|cascatas|cachoeira; cs vodopády; da vandfald; sv vattenfallen`,
  "landuse=cemetery": `en cemeteries|graveyard; de Friedhöfe; nl begraafplaatsen|kerkhof; fr cimetières; tr mezarlıklar; ar مقابر; es cementerios; it cimiteri; pl cmentarze; pt cemitérios; cs hřbitovy; da !Kirkegård|kirkegårde; sv !Kyrkogård|begravningsplats`,
  "historic=castle": `en castles|palace|fortress; de !Burg oder Schloss|Schloss|Burgen|Schlösser|Festung; nl kastelen|burcht; fr châteaux|château fort; tr !Kale|kaleler; ar !قلعة|حصن|قلاع; es castillos|alcázar|fortaleza; it castelli|fortezza|rocca; pl !Zamek|zamki|pałac|twierdza; pt castelos; cs !Hrad|hrady|zámek|zámky; da slotte|borg; sv slottet`,
  "historic=ruins": `en ruin; de Burgruine|Ruinen; nl ruïnes; fr ruine; tr ören yeri; ar !آثار; es !Ruinas; pt !Ruínas; cs !Zřícenina|zříceniny; da ruin; sv ruin`,
  "historic=monument": `en monuments; de Monumente; nl !Monument|monumenten; fr !Monument|monuments; tr anıtlar; es !Monumento|monumentos; it monumenti; pl !Pomnik|pomniki; pt !Monumento|monumentos; cs monumenty`,
  "historic=memorial": `en memorials|war memorial; de !Gedenkstätte|Denkmal|Denkmäler|Mahnmal; nl gedenktekens; fr monument aux morts; es memorial; pl !Miejsce pamięci; cs pomník; da mindesmærker; sv minnesmärken`,
  "historic=archaeological_site": `en archaeological sites|excavation; de Ausgrabung; fr sites archéologiques; es yacimientos arqueológicos; it siti archeologici|scavi; tr antik kent`,
  "man_made=lighthouse": `en lighthouses; de Leuchttürme; nl vuurtorens; fr phares; es faros; it fari; pl latarnie morskie; pt faróis; cs majáky; da !Fyrtårn; sv fyrar|fyrtorn`,
  "healthcare=physiotherapist": `en !Physiotherapist|physio|physiotherapy|physical therapist; de !Physiotherapie|Krankengymnastik|Physiotherapeut; nl !Fysiotherapeut|fysiotherapie|fysio; fr kiné|kinésithérapeutes; tr !Fizyoterapist|fizik tedavi; ar !علاج طبيعي; es fisio|fisioterapia; it fisioterapia; pl fizjoterapia|rehabilitacja; pt fisioterapia; cs fyzioterapie|rehabilitace; da fysioterapi; sv sjukgymnast|fysioterapi`,
  "healthcare=psychotherapist": `en therapist|psychologist|psychotherapy; de !Psychotherapie|Psychologe|Psychotherapeut|Psychologin; nl psycholoog; fr psychologue; tr !Psikolog|psikoterapist; es psicólogo|psicólogos; it psicologo|psicologi; pl psycholog; pt psicólogo; cs psycholog; da !Psykolog; sv !Psykolog|psykoterapeut`,
  "healthcare=laboratory": `en blood test|medical lab; de !Labor; fr !Laboratoire d'analyses|laboratoire|laboratoire médical; es análisis clínicos; it analisi del sangue|laboratorio analisi; pl badania krwi|laboratorium; pt análises clínicas; cs laboratoř`,
  "healthcare=blood_donation": `en blood donation|give blood; de Blutspende|Blutspenden; nl !Bloedbank|bloed geven; fr !Don de sang|don du sang; es !Donación de sangre|donar sangre; it !Donazione del sangue; pl !Krwiodawstwo; pt !Doação de sangue|dar sangue; cs !Transfuzní stanice; da bloddonation|blodbank; sv blodcentral|ge blod; ar !تبرع بالدم`,
  "healthcare=occupational_therapist": `de !Ergotherapie|Ergotherapeut; nl ergotherapie; da ergoterapeut; it !Terapista occupazionale`,
  "healthcare=speech_therapist": `de !Logopädie|Logopäde; nl logopedie; da !Talepædagog; sv !Logoped`,
  "healthcare=podiatrist": `de !Podologie|Fußpflege|Podologe; nl !Podotherapeut|pedicure|podoloog; fr pédicure podologue; sv !Fotvård|medicinsk fotvård`,
  "healthcare=midwife": `en midwives; de Hebammen; fr !Sage-femme|sages-femmes; ar !قابلة; it !Ostetrica|ostetriche; es matrona; sv barnmorskemottagning`,
  "office=lawyer": `en !Lawyer|lawyers|solicitor|attorney|law firm; de !Anwalt|Rechtsanwalt|Anwälte|Anwältin|Rechtsanwältin; nl !Advocaat|advocaten; fr !Avocat|avocats; tr !Avukat|avukatlar; ar !محامي|محامين; es !Abogado|abogados; it !Avvocato|avvocati; pl !Adwokat|prawnik|kancelaria prawna; pt !Advogado|advogados; cs !Advokát|právník|advokáti; da !Advokat|advokater; sv !Advokat|advokater|advokatbyrå`,
  "office=notary": `en !Notary; de !Notar|Notare|Notariat; nl !Notaris; fr notaires; ar !كاتب عدل; es !Notario|notaría; it !Notaio|notai; pl notariusze; cs !Notář; da !Notar; sv notarius publicus`,
  "office=tax_advisor": `en !Tax advisor|tax consultant; de !Steuerberater|Steuerberaterin|Steuerbüro; nl !Belastingadviseur; es !Asesor fiscal|gestoría; it caf; pt !Consultor fiscal; cs !Daňový poradce; da !Skatterådgiver; sv !Skatterådgivare`,
  "office=accountant": `en !Accountant|accountants; de !Buchhalter; tr !Muhasebeci; ar !محاسب; es !Contable; pl księgowy|księgowa; cs účetnictví; da !Revisor; sv redovisningsbyrå|revisor`,
  "office=architect": `en !Architect|architects; de !Architekt|Architekten; nl !Architect|architecten; fr architectes; tr !Mimar; ar !مهندس معماري; es !Arquitecto|arquitectos; it !Architetto|architetti; pl architekci; pt arquitetos; cs !Architekt; da !Arkitekt; sv !Arkitekt|arkitekter`,
  "office=estate_agent": `en !Estate agent|real estate agent|realtor|estate agents; de Makler|Immobilien; nl !Makelaar|makelaars; fr agences immobilières|immobilier; tr !Emlakçı|emlak; ar !عقارات; es inmobiliarias; it immobiliare|agenzie immobiliari; pl nieruchomości; pt imobiliária|imobiliárias; cs realitka; da mægler; sv !Mäklare|fastighetsmäklare`,
  "office=insurance": `en !Insurance; de !Versicherung|Versicherungen; nl !Verzekering|verzekeringen; fr !Assurance|assurances; tr !Sigorta; ar !تأمين; es !Seguros|compañía de seguros; it assicurazioni; pl !Ubezpieczenia; pt !Seguros|seguradora; da !Forsikring; sv !Försäkring`,
  "office=employment_agency": `en job center|jobcentre; de Arbeitsagentur|Arbeitsamt|Jobcenter|Zeitarbeit; nl uitzendbureaus; fr agence d'intérim; es oficina de empleo; it centro per l'impiego; pl urząd pracy; da jobcenter; tr !İş bulma kurumu`,
  "office=translator": `en !Translator|translators; es !Traductor|traductores; fr !Traducteur; it !Traduttore|traduttori; pt !Tradutor; cs !Překladatel; da !Oversætter; sv !Översättare; ar !مترجم; tr !Tercüme bürosu|çevirmen|tercüman`,
  "office=diplomatic": `en !Embassy|embassies|consulate; de !Botschaft|Konsulat|Botschaften; nl !Ambassade|consulaat; fr !Ambassade|consulat; tr !Büyükelçilik|konsolosluk; ar !سفارة|قنصلية; es !Embajada|consulado; it !Ambasciata|consolato; pl !Ambasada|konsulat; pt !Embaixada|consulado; cs !Velvyslanectví|ambasáda|konzulát; da !Ambassade|konsulat; sv !Ambassad|konsulat`,
  "craft=photographer": `en photographers|photo studio|passport photo; de Fotografen|Fotostudio|Passbilder|Fotogeschäft; nl fotografen|pasfoto; fr photographes|photo d'identité; tr foto stüdyosu; es fotógrafos|fotos de carnet; it fotografi|fototessera; pl fotografowie|zdjęcia do dokumentów; pt fotógrafos; cs fotografové|fotoateliér; da fotografer|pasfoto; sv fotografer|passfoto`,
  "craft=shoemaker": `en !Shoe repair|cobbler|shoemaker; de Schuhmacher|Schuhreparatur|Schusterei; nl schoenmakers; fr cordonnerie; es zapatería de reparación; it calzolai; pt !Sapateiro; cs !Opravna obuvi|švec; sv skomakeri`,
  "craft=electrician": `en electricians; de Elektriker|Elektrobetrieb; fr électriciens; es electricistas; it elettricisti; pl elektrycy; pt eletricistas`,
  "craft=plumber": `en plumbers; de !Klempner|Installateur|Sanitär; nl loodgieters; fr plombiers; ar !سباك; es !Fontanero|fontaneros|plomero; it idraulici; pt canalizadores; cs instalatéři; da !Blikkenslager|vvs; sv vvs`,
  "craft=carpenter": `en carpenters|joiner; de !Schreiner|Tischler|Zimmermann|Schreinerei|Tischlerei|Zimmerei; fr !Menuisier|charpentier|menuiserie; it !Falegname|falegnameria; es carpintería; pl stolarz; cs truhlář; da snedker; sv snickeri`,
  "craft=painter": `en !Painter and decorator|house painter|decorator; de !Maler|Malerbetrieb; it !Imbianchino; pl !Malarz; es pintores`,
  "craft=roofer": `en roofers; de !Dachdecker`,
  "craft=glaziery": `en !Glazier; de Glaser; es cristalería; it vetraio; cs sklenář`,
  "craft=watchmaker": `en watch repair; de !Uhrmacher; fr !Horloger; pl !Zegarmistrz; pt !Relojoeiro; sv !Urmakare`,
  "craft=winery": `en wineries|vineyard; de Weingüter|Winzer|Weinkeller; nl wijngaard|wijngoed; fr !Domaine viticole|vignoble|vigneron; es !Bodega|bodegas; it cantina|cantine|vigneto; pl winnica|winnice; pt !Adega|adegas|quinta de vinho; cs vinný sklep; sv vingård; ar !مصنع نبيذ`,
  "craft=brewery": `en !Brewery|breweries|microbrewery; de !Brauerei|Brauereien|Hausbrauerei; nl !Brouwerij|brouwerijen; fr !Brasserie artisanale|brasseries artisanales; tr !Bira fabrikası; es !Cervecería artesanal|fábrica de cerveza; it !Birrificio|birrifici; pl !Browar|browary; pt !Cervejaria artesanal; cs !Pivovar|pivovary|minipivovar; da !Bryggeri|bryggerier; sv !Bryggeri|bryggerier`,
  "craft=pottery": `en !Pottery|potter; ar !فخار; es !Alfarería|alfarero; it !Ceramista|ceramiche artigianali; cs keramika`,
  "craft=electronics_repair": `en !Electronics repair|phone repair|computer repair; de !Elektronik-Reparatur|Handyreparatur|Handy Reparatur; nl !Elektronicareparatie|telefoonreparatie; fr !Réparation électronique|réparation téléphone; es !Reparación de móviles; it !Riparazione elettronica|riparazione cellulari; pl !Naprawa elektroniki|naprawa telefonów; cs opravna mobilů; sv mobilreparation`,
  "shop=tailor": `en tailors|alterations; de Änderungsschneiderei|Schneiderei; nl kleermakers; fr couturière|retouches; es arreglos de ropa|modista; it sarto; pl poprawki krawieckie; cs švadlena|krejčí; da skrædderi; sv skrädderi`,
  "shop=locksmith": `en locksmiths|key cutting; de Schlüsseldienste|Schlüssel nachmachen; nl sleutels maken|sleutelmaker; fr serrureries|serrurerie; tr çilingir; ar !صانع مفاتيح; es cerrajero; it duplicazione chiavi; pl !Ślusarz|dorabianie kluczy; pt serralheiro; cs !Zámečník|výroba klíčů`,
  "shop=car_repair": `en !Car repair|garage|car mechanic|mechanic|auto repair|garages; de Werkstatt|KFZ-Werkstatt|Autowerkstätten|Werkstätten; nl garage|autogarages|automonteur; fr !Garage automobile|garage|garagiste|mécanicien; tr !Oto tamirci|oto servis|tamirci; ar !ورشة سيارات|ميكانيكي; es !Taller mecánico|taller|talleres|mecánico; it !Officina|meccanico|autofficine|officine; pl mechanik|warsztat|mechanik samochodowy; pt oficina|mecânico|oficinas; cs autoservis|automechanik|autoopravny; da !Autoværksted|mekaniker|værksted|bilværksted; sv verkstad|bilmekaniker|bilverkstäder`,
  "shop=car": `en !Car dealer|car dealers|car dealership; de !Autohaus|Autohändler|Autohäuser; nl !Autodealer|autodealers; fr concession auto|concessionnaire; tr !Oto galeri|araba bayisi; es concesionario|concesionarios; it !Concessionaria|concessionaria auto; pl !Salon samochodowy|dealer samochodowy; pt !Stand de automóveis|concessionário; cs !Autosalon|autobazar; da autoforhandler; sv bilhandel|bilaffär; ar !معرض سيارات`,
  "shop=car_parts": `en !Car parts|auto parts; de !Autoteile|Ersatzteile Auto; nl !Auto-onderdelen; fr !Pièces auto|pièces détachées auto; tr !Oto yedek parça|yedek parça; ar !قطع غيار سيارات; es !Recambios de coche|recambios; it !Autoricambi; pl !Części samochodowe; pt !Peças de automóvel|peças auto; cs !Autodíly|náhradní díly; da !Autodele|reservedele; sv !Bildelar|biltillbehör`,
  "shop=tyres": `en !Tyre shop|tyres|tires|tire shop; de !Reifenhändler|Reifen|Reifenservice; nl !Bandenservice|banden|autobanden; fr pneus|pneumatiques; tr !Lastikçi|lastik; ar !إطارات; es !Neumáticos|taller de neumáticos; it gommisti|pneumatici; pl !Opony|wulkanizacja; pt !Pneus; cs !Pneuservis|pneumatiky; da !Dæk|dækcenter; sv däck|däckverkstad`,
  "shop=motorcycle": `en !Motorcycle dealer|motorbike shop; de Motorräder|Motorradgeschäft; nl !Motorzaak; fr !Magasin de motos|concession moto; es tienda de motos; it concessionaria moto`,
  "shop=motorcycle_repair": `en !Motorcycle repair; de Motorradwerkstätten; fr garage moto; es taller de motos; it officina moto`,
  "shop=bicycle": `en !Bike shop|bicycle repair|bike repair|bike shops; de Fahrradgeschäft|Fahrradwerkstatt|Fahrradläden|Fahrradreparatur; nl fietsenmaker|fietsenwinkel|fietswinkels; fr réparation vélo|magasin de vélo|vélociste; tr !Bisikletçi; es tienda de bicis|taller de bicicletas; it ciclista negozio|biciclette|riparazione bici; pl serwis rowerowy|sklep z rowerami; pt oficina de bicicletas; cs !Prodejna kol|servis kol|cykloservis; da cykelbutik|cykelsmed; sv cykelverkstad|cykelbutik`,
  "shop=books": `en !Bookshop|bookstores|bookshops|bookstore; de !Buchladen|Buchhandlung|Buchläden|Buchhandlungen; nl !Boekhandel|boekenwinkels|boekwinkel; fr librairies; tr kitabevi|kitapçılar; ar !متجر كتب; es librerías; it librerie; pl księgarnie; pt livrarias; cs knihkupectví; da boghandlere; sv !Bokhandel|bokhandlar|bokaffär`,
  "shop=clothes": `en !Clothes shop|clothing|clothes|clothes store|boutique; de !Kleidung|Modegeschäft|Kleidungsgeschäft|Klamotten|Boutique; nl !Kledingwinkel|kleding|kledingwinkels; fr vêtements|magasins de vêtements|boutique de vêtements; tr giyim|butik; ar !ملابس; es tiendas de ropa|ropa; it abbigliamento|negozi di vestiti|vestiti; pl odzież|ubrania|butik; pt lojas de roupa|roupa; cs oblečení|móda; da tøj|tøjbutikker; sv kläder|klädbutik|klädbutiker`,
  "shop=shoes": `en !Shoe shop|shoes|shoe shops; de Schuhladen|Schuhe|Schuhgeschäfte; nl schoenen|schoenenwinkels|schoenwinkel; fr chaussures; tr ayakkabı; ar أحذية; es zapaterías|zapatos; it scarpe|calzature; pl buty|obuwie; pt sapatos; cs boty|obuv; da sko|skoforretning; sv skor|skobutik`,
  "shop=jewelry": `en !Jeweller|jeweler|jewellery|jewelry|jewellers; de Schmuck|Juweliere; nl !Juwelier|juweliers; fr bijoutier|bijouteries|joaillerie; tr !Kuyumcu; ar !مجوهرات; es joyerías; it gioiellerie|gioielliere; pl !Jubiler|jubilerzy; pt joalharia; cs zlatnictví; da !Guldsmed|smykker; sv !Guldsmed|smycken`,
  "shop=watches": `en !Watch shop|watches; de Uhren; it orologeria; pt relojoaria; pl zegarki; sv urmakeri`,
  "shop=department_store": `en department stores; de Kaufhäuser|Warenhaus; nl warenhuizen; fr grands magasins; tr büyük mağaza; es !Grandes almacenes; it grandi magazzini; pl domy towarowe; pt !Grandes armazéns; da stormagasiner; sv varuhuset`,
  "shop=mall": `en !Shopping center|shopping centre|shopping malls; de Einkaufszentren|Shoppingcenter|Einkaufscenter; nl winkelcentra; fr centres commerciaux; tr avm|alışveriş merkezleri; ar !مركز تسوق|مول; es centros comerciales; it centri commerciali; pl galeria handlowa|centra handlowe; pt centros comerciais|shopping; cs nákupní centrum|obchodní centra; da storcenter|indkøbscentre; sv shoppingcenter|köpcentrum|galleria`,
  "shop=convenience": `en !Convenience store|corner shop|off licence|convenience stores; de !Tante-Emma-Laden|Minimarkt|Späti|Spätkauf|Trinkhalle; nl !Buurtsuper|avondwinkel|gemakswinkel; fr !Supérette|supérettes; tr !Bakkal|bakkallar; ar !دكان|ميني ماركت; es !Tienda de conveniencia|ultramarinos; it alimentari; pl sklepik; pt !Minimercado|mercearia|loja de conveniência; cs !Večerka|smíšené zboží; da døgnkiosk; sv livsmedelsbutik|närbutik`,
  "shop=greengrocer": `en !Greengrocer|fruit and vegetables|vegetable shop; de !Obst und Gemüse|Gemüseladen|Obsthändler; nl groentewinkel|groentezaak; fr !Primeur|fruits et légumes; tr manavlar; ar !خضار وفواكه; es !Frutería|verdulería|fruterías; it frutta e verdura; pl warzywa i owoce; pt !Frutaria|frutas e legumes; cs !Ovoce a zelenina|zelenina; da !Grønthandler|frugt og grønt; sv !Grönsaksaffär|frukt och grönt`,
  "shop=farm": `en !Farm shop|farm shops; de Bauernladen|Hofläden|Direktvermarkter; nl !Boerderijwinkel|landwinkel; fr !Vente à la ferme|produits de la ferme; es !Productos de la huerta; it !Prodotti agricoli|vendita diretta; pl !Produkty od rolnika; cs !Farmářský obchod; da gårdbutikker; sv gårdsbutiker; tr !Çiftlik ürünleri; pt !Produtos da quinta`,
  "shop=beverages": `en !Drinks shop|drinks; de Getränkemarkt|Getränke|Getränkemärkte; nl drankenhandel; fr boissons; pl napoje; cs nápoje`,
  "shop=alcohol": `en off-licence|liquor|wine and spirits|liquor stores; de Spirituosen; nl slijterijen; fr spiritueux; tr !Tekel bayi|tekel; es licores; pl monopolowy|alkohole; pt garrafeira; cs alkohol; da !Vinhandel|spiritus; sv !Spritbutik|systembolaget`,
  "shop=wine": `en wine merchant|wine; de !Weinhandlung|Weinladen|Wein; nl wijnwinkel; fr cavistes|cave à vin; es vinoteca; it enoteche|vini; pl !Sklep z winem|wino; pt vinhos; cs !Vinotéka|vinárna; da vinhandler; sv vinbutik`,
  "shop=tea": `en !Tea shop; de Teeladen; nl theewinkels; pl herbaciarnia; cs !Čajovna`,
  "shop=coffee": `en !Coffee beans; de Kaffeerösterei|Kaffeeladen; nl koffiebranderij; fr torréfacteur; es tostadero de café; it torrefazione; pl palarnia kawy; pt torrefação; cs pražírna kávy; da kafferisteri; sv kafferosteri`,
  "shop=cheese": `en !Cheese shop|cheesemonger; de Käsegeschäft|Käserei; nl kaasboer|kaaswinkels; fr fromager|fromageries; es !Quesería|queserías; it formaggi|caseificio; pl sery; pt !Queijaria; cs sýry; da ostebutik; sv ostbutik`,
  "shop=deli": `en !Delicatessen|deli; de Feinkost|Delikatessen; nl delicatessenwinkel; fr traiteur; es charcutería; it !Gastronomia|salumeria; pl !Delikatesy; pt charcutaria; cs lahůdky; sv !Delikatessbutik|delikatesser`,
  "shop=pastry": `en !Patisserie|cake shop|cakes|pastry shop; de Konditoreien|Kuchen|Torten; nl !Banketbakker|banketbakkerij|taart; fr pâtisseries|gâteaux; tr pastaneler|tatlıcı; ar !حلويات; es pastelerías|tartas; it pasticcerie|dolci; pl cukiernie|ciasta; pt pastelarias; cs cukrárny; da konditorier; sv konditorier|tårtor`,
  "shop=confectionery": `en !Sweet shop|sweets|candy|candy store; de !Süßigkeiten|Süßwaren; nl snoep|snoepwinkels; fr confiseries|bonbons; tr !Şekerci; es !Tienda de golosinas|chuches; it caramelle; pl słodycze; pt !Loja de doces|guloseimas; cs !Cukrovinky|bonbony; da slik|slikbutikker; sv godis|godisbutik`,
  "shop=chocolate": `en !Chocolate shop|chocolatier; de !Schokoladengeschäft|Chocolaterie|Schokolade; nl !Chocolaterie|chocolatier; fr chocolatiers|chocolaterie; es chocolaterías; it cioccolato; pl czekoladziarnia; cs !Čokoládovna; da chokolade; sv chokladbutik`,
  "shop=seafood": `en !Fishmonger|fish shop|fish market; de Fischladen|Fischhändler|Fischmarkt; nl visboer|vishandel|viswinkels; fr !Poissonnerie|poissonneries; tr !Balıkçı; ar !سمك; es !Pescadería|pescaderías; it pescherie|pesce; pl !Sklep rybny|ryby; pt peixarias; cs !Rybárna|ryby; da fiskehandlere; sv fiskhandlare|fiskaffärer`,
  "shop=health_food": `en !Health food shop|organic shop|organic food; de !Bioladen|Reformhaus|Naturkostladen|Bio-Laden; nl !Biologische winkel|biowinkel; fr !Magasin bio; es !Tienda ecológica|herbodietética; it !Negozio biologico; pl !Zdrowa żywność|ekologiczny sklep; pt !Produtos naturais; cs !Zdravá výživa|biopotraviny; da !Helsekost|økologisk butik; sv !Hälsokost|ekobutik; tr !Organik ürünler|organik`,
  "shop=chemist": `en chemist|chemists|toiletries; de Drogerien; nl drogisterijen; es !Droguería|perfumería y droguería; pl drogerie; pt perfumaria e drogaria; sv !Kemikalieaffär; tr !Drogeri`,
  "shop=beauty": `en !Beauty salon|nail salon|nails|cosmetician|beauty salons; de !Kosmetikstudio|Nagelstudio|Kosmetikerin|Schönheitssalon; nl nagelstudio|schoonheidsspecialiste; fr institut de beauté|onglerie|manucure|esthéticienne; tr güzellik merkezi|manikür; ar !صالون تجميل; es manicura|centro de estética|uñas; it !Centro estetico|estetista|manicure; pl kosmetyczka|paznokcie|manicure; pt manicure|unhas|esteticista; cs !Kosmetika|manikúra|nehtové studio; da !Skønhedsklinik|negle|kosmetolog; sv naglar|hudvård|nagelsalong`,
  "shop=massage": `en !Massage|massages; de !Massage|Massagepraxis; nl !Massage|massages; fr massage|massages; tr masaj; ar !مساج; es masaje|masajes; it massaggi|massaggio; pl masaż; pt massagem|massagens; cs masáž; da !Massage; sv massör`,
  "shop=tattoo": `en !Tattoo studio|tattoo|tattoos|tattooist; de !Tattoostudio|Tattoo|Tattoos|Tattoo-Studio; nl !Tattooshop|tattoo|tatoeage; fr tatoueur|tatouage; tr dövme; es tatuaje|tatuajes; it tatuaggi|tatuaggio; pl tatuaż|tatuaże; pt tatuagem|tatuagens; cs tetování; da tatovering; sv !Tatuerare|tatuering`,
  "shop=optician": `en opticians|glasses|eyewear; de Optiker|Brillen|Augenoptiker; nl opticiens|brillen; fr opticiens|lunettes; tr gözlük; ar !نظارات; es ópticas|gafas; it ottici|occhiali; pl optycy|okulary; pt !Óptica|oculista|óculos; cs !Oční optika|optik|brýle; da briller; sv glasögon`,
  "shop=hearing_aids": `en !Hearing aids|audiologist; de !Hörakustiker|Hörgeräte; nl !Audicien|hoortoestellen; fr audioprothésistes|appareils auditifs; es !Audífonos|centro auditivo; it !Apparecchi acustici; pl !Aparaty słuchowe; pt !Aparelhos auditivos; cs !Naslouchátka; da !Høreapparater; sv !Hörapparat|audionom`,
  "shop=medical_supply": `de Sanitätshäuser; fr !Matériel médical; es !Ortopedia; it !Articoli sanitari|sanitaria|ortopedia; pl !Sklep medyczny; pt !Ortopedia; cs !Zdravotnické potřeby; da !Sygeplejeartikler`,
  "shop=florist": `en florists|flowers|flower shop; de !Blumenladen|Blumen|Florist|Blumengeschäft|Blumenläden; nl !Bloemist|bloemen|bloemenwinkels; fr fleuristes|fleurs; tr çiçek|çiçekçiler; ar !محل زهور|ورد|زهور; es floristerías|flores; it fioraio|fiori|fioristi; pl kwiaciarnie|kwiaty; pt floristas|flores; cs květiny|květinářství; da blomster|blomsterhandler; sv !Blomsteraffär|blommor|blomsterhandel|florist`,
  "shop=garden_centre": `en garden centre|garden centers|plant nursery|plants; de Gärtnerei|Gartencenter|Gärtnereien|Pflanzen; nl tuincentra|kwekerij; fr jardineries|pépinière; tr fidanlık; es !Centro de jardinería|vivero|viveros; it vivai|garden center; pl szkółka roślin|centra ogrodnicze; pt !Centro de jardinagem|viveiro; cs zahradní centrum; da planteskole|havecentre; sv plantskola|handelsträdgård`,
  "shop=pet": `en !Pet shop|pet shops|pet food; de !Tierbedarf|Zoohandlung|Tierfutter|Zooladen; nl dierenwinkels|dierenspeciaalzaak; fr animaleries; tr !Pet shop|petshop; ar !متجر حيوانات أليفة; es tiendas de mascotas|mascotas; it animali negozio|pet shop; pl zoologiczny|sklepy zoologiczne; pt !Loja de animais|pet shop; cs zverimex|krmivo; da dyrebutik; sv !Djuraffär|zoo-affär|djuraffärer`,
  "shop=pet_grooming": `en !Dog groomer|dog grooming|pet grooming; de !Hundesalon|Hundefriseur; nl !Hondentrimsalon|trimsalon; fr !Toilettage|toiletteur; tr !Köpek kuaförü; es !Peluquería canina; it !Toelettatura; pl !Psi fryzjer; pt !Tosquia de animais; cs !Psí salon|stříhání psů; da !Hundefrisør|hundesalon; sv !Hundtrim|hundfrisör`,
  "shop=hardware": `en !Hardware store|ironmonger|hardware shop; de !Eisenwaren|Eisenwarenladen; nl !IJzerwaren|gereedschap; fr quincailleries; tr !Hırdavatçı|nalbur; ar !أدوات بناء; es ferreterías; it ferramente; pl !Sklep metalowy|narzędzia; pt drogaria e ferragens|ferragens; cs !Železářství|železářství; da !Isenkræmmer|værktøj; sv !Järnhandel|verktyg`,
  "shop=doityourself": `en !DIY store|diy|home improvement; de !Baumarkt|Baumärkte|Baustoffe; nl !Bouwmarkt|doe-het-zelf|bouwmarkten; fr bricolage; tr !Yapı market; ar !مواد بناء; es !Bricolaje|tienda de bricolaje; it !Fai da te|bricolage; pl !Market budowlany|budowlany|sklep budowlany; pt !Bricolage|bricolagem; cs !Hobby market|stavebniny; da byggemarkeder|trælast; sv !Byggvaruhus|bygghandel|byggmarknad`,
  "shop=furniture": `en !Furniture shop|furniture|furniture stores; de Möbel|Möbelgeschäft|Möbelhäuser; nl !Meubelwinkel|meubels|meubelwinkels; fr meubles; tr !Mobilyacı|mobilya; ar !أثاث|مفروشات; es !Tienda de muebles|muebles; it mobili|arredamento|mobilificio; pl meble|sklepy meblowe; pt !Loja de móveis|móveis; cs !Nábytek; da !Møbelbutik|møbler; sv möbler|möbelbutik`,
  "shop=kitchen": `en !Kitchen shop|kitchens; de !Küchenstudio|Küchen; nl !Keukenzaak|keukens; fr cuisines; es !Tienda de cocinas|cocinas; it !Cucine; pl !Studio kuchenne|kuchnie; cs kuchyně; da !Køkkenbutik; sv kök`,
  "shop=houseware": `en !Homeware shop|homeware; de !Haushaltswaren; nl !Huishoudelijke artikelen; fr !Arts de la table; es !Menaje; pl !Artykuły gospodarstwa domowego; cs !Domácí potřeby; pt !Utilidades domésticas`,
  "shop=bed": `en !Bed shop|mattresses|mattress store|beds; de !Bettengeschäft|Matratzen|Betten; nl !Beddenwinkel|matrassen; fr !Literie|matelas; es !Colchonería|colchones; it !Materassi; pl !Materace; pt !Colchões; cs !Matrace; da !Senge; sv sängar; ar !أسرّة ومراتب; tr !Yatak mağazası|yatak`,
  "shop=lighting": `en !Lighting shop|lamps; de !Lampengeschäft|Lampen; nl !Lampenwinkel; fr !Luminaires; es !Iluminación|lámparas; it !Illuminazione|lampade; pl !Oświetlenie|lampy; pt !Iluminação; cs !Svítidla; da lamper; sv lampor`,
  "shop=appliance": `en !Appliance store|appliances|washing machines; de !Haushaltsgeräte; nl !Witgoed; fr !Électroménager; tr !Beyaz eşya; ar !أجهزة منزلية; es !Electrodomésticos; it !Elettrodomestici; pl !AGD; pt !Eletrodomésticos; cs !Domácí spotřebiče; da !Hvidevarer; sv !Vitvaror`,
  "shop=electronics": `en electronics|electronics shop; de !Elektronikmarkt|Elektronik; nl !Elektronicawinkel|elektronica; fr !Électronique; tr elektronik; ar !إلكترونيات; es !Electrónica; it !Elettronica; pl !Elektronika|rtv; pt !Eletrónica; cs !Elektro|elektronika; da elektronik; sv elektronik`,
  "shop=electrical": `en !Electrical supplies; de !Elektrofachgeschäft; it materiale elettrico; pl elektryczny; tr elektrikçi malzemesi`,
  "shop=computer": `en !Computer shop|computers; de !Computerladen|Computer|Computergeschäft; nl computers; fr informatique|ordinateurs; tr !Bilgisayarcı; ar !كمبيوتر; es ordenadores|informática; it informatica|computer; pl komputery; pt informática|computadores; cs !Počítače; da !Computerbutik|computere; sv datorer|dataaffär`,
  "shop=mobile_phone": `en !Phone shop|mobile phones|mobile shop|cell phone store; de !Handyladen|Handy|Handyshop|Handys; nl !Telefoonwinkel|gsm|telefoonwinkels; fr !Boutique de téléphonie|téléphonie|téléphone portable; tr !Cep telefoncu|cep telefonu; ar !هواتف|جوالات|محل جوالات; es !Tienda de móviles|móviles; it !Telefonia|cellulari; pl !Telefony komórkowe|salon gsm; pt !Loja de telemóveis|telemóveis; cs !Mobilní telefony|mobily; da !Mobilbutik|mobiltelefoner; sv !Mobilbutik|mobiler`,
  "shop=toys": `en !Toy shop|toys|toy shops; de !Spielzeugladen|Spielwaren|Spielzeug|Spielzeuggeschäft; nl speelgoed|speelgoedwinkels; fr jouets|magasins de jouets; tr !Oyuncakçı|oyuncak; ar !ألعاب أطفال; es jugueterías|juguetes; it giocattoli; pl zabawki; pt brinquedos; cs hračky; da legetøj; sv leksaker|leksaksbutik`,
  "shop=games": `en !Board game shop|board games; de Brettspiele|Spieleladen; nl bordspellen; fr jeux de société; es juegos de mesa; it giochi da tavolo; pl gry planszowe; pt jogos de tabuleiro; da brætspil; sv brädspel`,
  "shop=video_games": `en !Video game shop|video games; de Videospiele; fr !Jeux vidéo; es videojuegos; it videogiochi; pl !Gry wideo; pt videojogos; cs !Videohry; sv !TV-spelsbutik|tv-spel`,
  "shop=baby_goods": `en !Baby shop|baby clothes; de !Babyausstatter|Babygeschäft|Babyausstattung; nl !Babywinkel|babywinkels; fr !Puériculture|magasin bébé; tr bebek mağazası; es !Artículos para bebés; it !Articoli per bambini; pl !Artykuły dla niemowląt; pt !Artigos para bebés; cs !Kojenecké potřeby; da !Babyudstyr; sv !Babybutik`,
  "shop=music": `en !Record shop|record store|vinyl|music shop; de !Plattenladen|Schallplatten|Musikladen; nl !Platenzaak|platenwinkel; fr disquaires|vinyles; tr plakçı; es !Tienda de discos|discos; it !Negozio di dischi|dischi; pl !Sklep z płytami|płyty winylowe; pt !Loja de discos; cs !Hudebniny|gramofonové desky; da !Pladebutik; sv !Skivaffär|skivbutik`,
  "shop=musical_instrument": `en !Music instruments|musical instruments|guitar shop; de !Musikhaus|Musikinstrumente|Gitarrenladen; nl !Muziekinstrumenten; fr !Instruments de musique|luthier; tr !Müzik aletleri; es !Instrumentos musicales; it !Strumenti musicali; pl !Instrumenty muzyczne; pt !Instrumentos musicais; cs !Hudební nástroje; da !Musikinstrumenter`,
  "shop=sports": `en !Sports shop|sporting goods|sportswear|sports shops; de Sportartikel|Sportladen|Sportgeschäfte; nl !Sportwinkel|sportwinkels; fr !Magasin de sport|articles de sport; tr !Spor mağazası|spor malzemeleri; es !Tienda de deportes|deportes; it !Articoli sportivi; pl artykuły sportowe; pt !Loja de desporto|artigos desportivos; cs !Sportovní potřeby; da !Sportsbutik; sv !Sportbutik|sportaffärer`,
  "shop=outdoor": `en !Outdoor shop|camping gear|hiking gear; de !Outdoorladen|Outdoor; nl !Outdoorwinkel; fr !Matériel de randonnée; es !Material de montaña; it !Articoli da montagna; pl sprzęt turystyczny; pt !Artigos de montanha; cs !Outdoorové potřeby; da !Friluftsbutik; sv !Friluftsbutik`,
  "shop=fishing": `en !Fishing tackle|fishing shop|bait shop; de !Angelladen|Angelbedarf|Angelshop; nl hengelsport; fr !Articles de pêche; es !Artículos de pesca; it !Articoli da pesca; pl wędkarski; pt !Artigos de pesca; cs rybářství; da !Lystfiskerbutik|fiskegrej; sv !Fiskeredskap|sportfiskebutik`,
  "shop=stationery": `en !Stationery shop|stationery|stationer|stationers|office supplies; de Schreibwaren|Schreibwarenladen|Bürobedarf; nl !Kantoorartikelen; fr papeteries; tr !Kırtasiye|kırtasiyeci; ar !قرطاسية; es !Papelería|papelerías; it !Cartoleria|cartolerie; pl papierniczy|artykuły papiernicze; pt papelarias; cs !Papírnictví; da !Papirhandel; sv !Pappershandel|kontorsmaterial`,
  "shop=newsagent": `en !Newsagent|newspapers|magazines|newsstand; de !Zeitungsladen|Zeitschriften|Zeitungen; nl !Tijdschriftenwinkel|krantenwinkel; fr !Presse|maison de la presse|journaux; tr gazeteci; ar !جرائد ومجلات; es !Prensa|quiosco de prensa; it giornalaio|edicole; pl prasa; pt !Papelaria e jornais; cs !Trafika|noviny; da !Bladkiosk|aviser; sv !Tidningskiosk|tidningar`,
  "shop=kiosk": `en kiosks; de Kioske|Büdchen; nl !Kiosk|kiosken; fr kiosques; es quioscos|kiosco; it chioschi; pl kioski; pt quiosques; cs !Stánek; da kiosker; sv kiosker`,
  "shop=tobacco": `en !Tobacconist|tobacco|cigarettes; de !Tabakladen|Tabakwaren|Zigaretten|Tabak; nl !Tabakswinkel|tabak; fr tabac|tabacs|bureaux de tabac; tr tütün|sigara; ar !تبغ; es !Estanco|estancos|tabaco; it tabaccaio|tabacchi|tabaccherie; pl !Sklep tytoniowy|tytoń|papierosy; pt tabaco; cs !Tabák; da !Tobakshandel|tobak; sv !Tobaksaffär|tobak`,
  "shop=e-cigarette": `en !Vape shop|vape|e-cigarettes; de !Vape-Shop|E-Zigaretten; nl !E-sigaretten|vape; fr !Cigarettes électroniques|vapoteur; es !Cigarrillos electrónicos|vapeo; it !Sigarette elettroniche|svapo; pl !E-papierosy; pt !Cigarros eletrónicos; cs !E-cigarety; da !E-cigaretter; sv !E-cigaretter`,
  "shop=lottery": `en !Lottery; de !Lotto|Lottoladen|Toto-Lotto; nl !Loterij|staatsloterij; fr loto; tr !Loto bayi|milli piyango; ar !يانصيب; es loterías|administración de lotería; it !Lotto|ricevitoria|superenalotto; pl !Lotto; pt !Lotaria|jogos santa casa; cs !Sazka|loterie; da !Lotto; sv lotto`,
  "shop=copyshop": `en !Copy shop|print shop|printing|photocopies; de !Copyshop|Kopierladen|Druckerei; nl !Copyshop|drukkerij|kopieën; fr !Photocopies|imprimerie|reprographie; tr !Fotokopici|fotokopi; ar !نسخ وطباعة; es !Copistería|copisterías|imprenta; it copisterie|fotocopie|stampa; pl !Ksero|drukarnia; pt !Centro de cópias|fotocópias; cs !Copycentrum|tisk; da !Kopicenter|trykkeri; sv !Kopieringsbutik|tryckeri`,
  "shop=gift": `en gifts|souvenirs|gift shops; de !Geschenkeladen|Geschenke|Souvenirs|Andenken; nl cadeauwinkels|souvenirs|cadeaus; fr cadeaux|souvenirs; tr !Hediyelik eşya|hediyelik; ar !هدايا; es regalos|souvenirs|recuerdos; it !Negozio di souvenir|souvenir|regali; pl pamiątki|upominki; pt lembranças|souvenirs|presentes; cs !Dárky|suvenýry; da gaver|souvenirs; sv presenter|souvenirer`,
  "shop=antiques": `en !Antiques shop|antiques|antique dealer; de Antiquitäten; nl !Antiek|antiquair; fr antiquités|antiquaires|brocante; tr !Antikacı; es !Antigüedades|anticuario; it !Antiquariato|antiquario; pl antyki|antykwariat; pt !Antiguidades|antiquário; cs !Starožitnosti; da !Antikviteter; sv antikviteter|antikhandel`,
  "shop=second_hand": `en !Second-hand shop|charity shop|thrift stores|second hand; de !Second-Hand-Laden|Secondhand|Gebrauchtwaren|Second Hand; nl !Kringloopwinkel|kringloop|tweedehands; fr !Friperie|dépôt-vente|ressourcerie|occasion; tr !İkinci el|ikinci el eşya; ar !مستعمل; es !Segunda mano; it !Usato|mercatino dell'usato; pl !Lumpeks|second hand|sklep z odzieżą używaną; pt !Segunda mão; cs sekáč|bazar; da !Genbrugsbutik|genbrugsbutikker|second hand; sv loppis|secondhand`,
  "shop=art": `en !Art dealer|art shop; de !Kunsthandel; nl !Kunsthandel; es !Marchante de arte; it !Mercante d'arte; pl !Dzieła sztuki; pt !Loja de arte; cs !Obchod s uměním; da !Kunsthandel; sv !Konsthandel`,
  "shop=craft": `en !Craft supplies|art supplies|craft shop; de !Künstlerbedarf|Bastelladen|Bastelbedarf; nl !Hobbywinkel|knutselspullen; fr !Loisirs créatifs|beaux-arts; es !Manualidades|material de bellas artes; it !Belle arti|hobbistica; pl !Artykuły plastyczne; pt !Artigos de arte; cs !Výtvarné potřeby; da !Hobbybutik|kunstnerartikler; sv !Hobbybutik|konstnärsmaterial`,
  "shop=fabric": `en !Fabric shop|fabrics; de !Stoffladen|Stoffe; nl !Stoffenwinkel|stoffen; fr tissus; es !Tienda de telas|telas; it !Tessuti|stoffe; pl !Tkaniny; pt !Tecidos; cs !Látky; da !Stofbutik|metervarer; sv !Tygaffär|tyger`,
  "shop=sewing": `en !Haberdashery|sewing supplies|wool shop|yarn; de !Kurzwaren|Nähzubehör|Wolle|Wollladen; nl !Fournituren|wolwinkel; fr merceries|laine; tr !Tuhafiye; es !Mercería|mercerías|lanas; it mercerie; pl pasmanterie|włóczka; cs !Galanterie|vlna; da garnbutik|garn; sv garnaffär|garn`,
  "shop=leather": `en !Leather goods|handbags; de !Lederwaren|Taschen; fr !Maroquinerie|sacs à main; es !Artículos de cuero|marroquinería|bolsos; it borse; pl !Galanteria skórzana|kaletnik; pt !Artigos de couro|malas; cs !Kožená galanterie`,
  "shop=laundry": `en !Launderette|laundry|laundromat|laundrette; de !Waschsalon|Wäscherei|Waschsalons; nl !Wasserette|wassalon; fr !Laverie automatique|laveries|laverie; tr !Çamaşırhane; ar !مغسلة|مغسلة ملابس; es lavanderías|lavandería autoservicio; it !Lavanderia|lavanderia a gettoni; pl pralnie|pralnia samoobsługowa; pt lavandarias|lavandaria self-service; cs prádelny; da !Vaskeri|møntvask; sv !Tvätteri|tvättomat|tvättstuga`,
  "shop=dry_cleaning": `en !Dry cleaner|dry cleaning|dry cleaners; de !Reinigung|Textilreinigung|Reinigungen; nl !Stomerij|stomerijen; fr pressings|nettoyage à sec; tr !Kuru temizleme; ar !تنظيف جاف; es tintorerías|limpieza en seco; it !Lavanderia a secco|tintoria; pl !Pralnia chemiczna|pralnie chemiczne; pt !Limpeza a seco|tinturaria; cs čistírny|čistírna oděvů; da rens|tøjrens; sv kemtvättar`,
  "shop=travel_agency": `en travel agent|travel agents|travel agencies; de Reisebüros; nl reisbureaus; fr agences de voyages|agence de voyage; tr !Seyahat acentesi|turizm acentesi; ar وكالات سفر|سفريات; es agencias de viajes; it agenzie di viaggio|agenzia viaggi; pl biura podróży; pt agências de viagens; cs cestovka|cestovní kanceláře; da rejsebureauer; sv resebyråer`,
  "shop=ticket": `en !Ticket office|tickets|ticket shop; de !Ticketverkauf|Tickets|Fahrkarten|Vorverkaufsstelle; nl !Kaartverkoop|tickets; fr !Billetterie|billets; tr !Bilet gişesi|bilet; ar !تذاكر; es !Venta de entradas|taquilla|billetes; it !Biglietteria|biglietti; pl bilety; pt bilhetes; cs !Prodej vstupenek|vstupenky|jízdenky; da !Billetsalg|billetter; sv !Biljettkontor|biljetter`,
  "shop=funeral_directors": `en !Funeral director|undertaker|funeral directors|funeral home; de !Bestatter|Bestattung|Bestattungen|Bestattungsinstitut; nl uitvaart|uitvaartcentrum; fr funérarium; tr !Cenaze hizmetleri; ar !خدمات جنائزية; es !Funeraria|tanatorio; it !Onoranze funebri|pompe funebri; pl pogrzeby|usługi pogrzebowe; pt !Funerária|funerárias; cs !Pohřebnictví|pohřební ústav; da !Bedemand; sv begravningsbyråer`,
  "shop=pawnbroker": `en !Pawn shop|pawnbrokers; de !Pfandhaus|Leihhaus|Pfandleiher; nl !Pandjeshuis|lommerd; fr !Mont-de-piété|prêt sur gages; tr !Rehinci; es !Casa de empeños|empeños; it !Banco dei pegni|monte dei pegni; pt !Casa de penhores|penhores; sv pantbanken`,
  "shop=variety_store": `en !Discount shop|pound shop|dollar store|bargain shop; de !Sonderposten|Ein-Euro-Laden|Billigladen; nl !Budgetwinkel|euroshop; fr !Bazar|tout à un euro; tr !Ucuzcu|bir milyoncu; ar !كل شيء بريال; es !Bazar|todo a cien|bazar chino; it !Tutto a un euro|casalinghi economici; pl !Wszystko po 5 zł; pt !Loja dos trezentos|loja chinesa; cs levné zboží; da !Lavprisbutik; sv !Lågprisbutik`,
  "shop=cannabis": `en !Cannabis shop|cbd|cbd shop|head shop; de !Cannabis-Shop|CBD|Headshop; nl growshop|headshop|cbd; fr cbd|magasin cbd; es cbd|growshop; it !Cannabis light|cbd; pl !Sklep konopny|cbd|konopie; pt cbd; cs !Konopný obchod|cbd; da cbd; sv cbd`,
  "shop=herbalist": `it erboristerie; es !Herbolario|herboristería; pl zielarnia; da !Urtehandel; sv !Örtbutik`,
  "shop=perfumery": `en !Perfume shop|perfume|perfumery; de Parfüm; fr parfumeries|parfum; tr parfüm; ar !عطور; es perfumerías; it profumerie|profumi; pl perfumerie|perfumy; pt perfumarias; cs parfémy; da !Parfumeri; sv !Parfymeri`,
  "shop=cosmetics": `en !Cosmetics|make-up|makeup; de !Kosmetik|Make-up; nl !Cosmetica; fr !Cosmétiques|maquillage; tr !Kozmetik; ar !مستحضرات تجميل; es !Cosmética|maquillaje; it !Cosmetici|trucco; pl !Kosmetyki; pt !Cosméticos|maquilhagem; cs !Kosmetické potřeby; da !Kosmetik; sv !Smink|kosmetika`,
  "shop=carpet": `en !Carpet shop|carpets|rugs; de Teppiche; nl !Tapijt|vloerkleden; fr !Tapis; tr halıcı|halı; ar !سجاد; es !Alfombras; it !Tappeti; pl !Dywany; pt !Tapetes; cs !Koberce; da !Tæpper; sv !Mattor`,
  "shop=curtain": `en !Curtain shop|curtains|blinds; de !Gardinen|Vorhänge; nl gordijnen; fr !Rideaux; tr !Perdeci|perde; ar !ستائر; es !Cortinas; it !Tende; pl !Firany i zasłony|zasłony; pt !Cortinas; cs !Záclony|závěsy; da !Gardiner; sv !Gardiner`,
  "shop=frozen_food": `en !Frozen food; de !Tiefkühlkost|Tiefkühlprodukte; nl !Diepvriesproducten; fr !Surgelés; es !Congelados; it !Surgelati; pl !Mrożonki; pt !Congelados; cs !Mražené potraviny; da !Frostvarer; sv !Fryst mat`,
  "shop=dairy": `en !Dairy shop|dairy; de !Milchladen|Molkerei; fr crémerie; tr !Sütçü; ar !ألبان; es !Lechería; it !Latteria; pl !Nabiał; pt !Leitaria; cs !Mlékárna; sv !Mejeri`,
  "shop=spices": `en !Spices; de !Gewürze; nl !Kruiden en specerijen; fr !Épices; tr !Baharatçı|aktar; ar !بهارات; es !Especias; it !Spezie; pl !Przyprawy; pt !Especiarias; cs !Koření; da !Krydderier; sv !Kryddor`,
  "shop=hifi": `en !Hi-fi shop|hifi; fr !Hi-fi; es !Equipos de sonido; it !Hi-fi; pl !Sprzęt hi-fi; cs !Hi-fi; da !Hi-fi-butik; nl !Hifiwinkel`,
  "leisure=bird_hide": `nl !Vogelkijkhut; sv !Fågeltorn|fågelskådning; pt !Observatório de aves; en bird watching; de Vogelbeobachtung`,
  "leisure=golf_course": `ar !ملعب جولف; en golf; de Golf|Golfplätze; nl golfen; fr golf; es golf; it golf; cs golf; da golf; sv golf; pl golf; pt golfe; tr golf`,
  "leisure=amusement_arcade": `ar !صالة ألعاب; de !Spielhalle|Spielothek; pl !Salon gier; sv !Arkadhall`,
  "amenity=music_school": `ar !مدرسة موسيقى`,
  "amenity=language_school": `ar !مدرسة لغات`,
  "amenity=crematorium": `tr !Krematoryum`,
  "leisure=fitness_station": `fr !Fitness en plein air; es !Gimnasio al aire libre|calistenia; en !Outdoor gym|calisthenics; de !Outdoor-Fitness|Trimm-Dich-Pfad|Calisthenics; nl !Buitenfitness`,
  "leisure=disc_golf_course": `it !Disc golf; pl !Disc golf; pt !Disc golf; de Discgolf|Frisbeegolf; da frisbeegolf; en disc golf; fr disc golf`,
  "amenity=public_bookcase": `de Bücherschrank|Bücherschränke; en little free library|book exchange; nl minibieb|minibibliotheek; fr boîtes à livres`,
  "tourism=aquarium": `en aquariums; de Aquarien`,
  "tourism=motel": `en motels; de Motels`,
  "leisure=trampoline_park": `de Trampolinhalle; en trampoline; fr trampoline`,
  "leisure=beach_resort": `it lido|bagni|spiaggia attrezzata`,
  "healthcare=alternative": `de Heilpraktiker|Homöopath|Akupunktur|Osteopathie; en acupuncture|homeopath|osteopath; fr ostéopathe|acupuncture|homéopathe; nl acupunctuur|osteopaat; es acupuntura|osteópata; it agopuntura|osteopata`,
  "craft=upholsterer": `de Polsterei|Polsterer`,
  "historic=city_gate": `de Stadttore; en city gates`,
};

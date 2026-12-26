import type { AskPrice, TraitId } from "@openwebmap/shared/ask";

/**
 * The words our rules know, in German, English, Dutch and French; `|` between phrases, written
 * as people type them (umlauts and accents are folded away, and so are most endings: see
 * rules.ts). What isn't here is for the language model, or not understood.
 */

/** Where one eats. */
export const EATING = [
  "amenity=restaurant",
  "amenity=fast_food",
  "amenity=cafe",
  "amenity=bar",
  "amenity=pub",
  "amenity=biergarten",
  "amenity=food_court",
];

export const KINDS: Array<[find: string, phrases: string]> = [
  [
    "amenity=restaurant",
    "restaurant|restaurants|gaststätte|gasthaus|gasthof|wirtshaus|wirtschaft|lokal|lokale|resto|eetcafe|brasserie|brasseries|bistro|bistros|bistrot",
  ],
  [
    EATING.join(),
    "essen|essen gehen|was essen|was zu essen|etwas zu essen|something to eat|place to eat|places to eat|to eat|eat|food|dinner|abendessen|avondeten|uit eten|mittagessen|lunch|zu abend essen|zu mittag essen|eten|uit eten|iets eten|diner|manger|déjeuner|dîner|wo kann ich essen",
  ],
  [
    "amenity=cafe",
    "café|cafe|cafés|cafes|coffee shop|coffee shops|kaffeehaus|coffeeshop|koffietent|koffiezaak|salon de thé|coffee place",
  ],
  [
    "amenity=cafe,amenity=fast_food,shop=bakery",
    "kaffee|coffee|koffie|kaffee trinken|koffie drinken|drink coffee|drink a coffee|boire un café",
  ],
  [
    "amenity=ice_cream",
    "eisdiele|eisdielen|eiscafé|eis essen|eis|ice cream|ice cream shop|ice cream parlour|ijssalon|ijsje|ijs|glacier|glace",
  ],
  [
    "amenity=bar,amenity=pub",
    "bar|bars|kneipe|kneipen|pub|pubs|cocktailbar|cocktails|kroeg|kroegen|bier trinken|a drink|drinks|etwas trinken|was trinken|boire un verre",
  ],
  ["amenity=biergarten", "biergarten|biergärten|beer garden|beer gardens|biertuin"],
  ["amenity=fast_food", "imbiss|imbisse|fast food|schnellimbiss|snackbar|cafetaria"],
  ["amenity=nightclub", "club|clubs|disco|diskothek|nightclub|tanzen|dancing"],
  [
    "shop=bakery",
    "bäcker|bäckerei|bäckereien|brötchen|brot|bakery|bakeries|bread|bakker|bakkerij|brood|broodjes|boulangerie|boulangeries|pain",
  ],
  ["shop=butcher", "metzger|metzgerei|fleischer|fleischerei|butcher|slager|slagerij|boucherie"],
  [
    "shop=supermarket",
    "supermarkt|supermärkte|supermarket|supermarkets|einkaufen|lebensmittel|groceries|grocery store|boodschappen|supermarché|supermarchés|courses",
  ],
  ["shop=convenience,shop=kiosk", "kiosk|späti|convenience store|corner shop|avondwinkel|épicerie"],
  ["shop=beverages", "getränkemarkt|drankenhandel|slijterij"],
  ["shop=chemist", "drogerie|drogeriemarkt|drugstore|drogist|drogisterij"],
  [
    "amenity=pharmacy",
    "apotheke|apotheken|pharmacy|pharmacies|chemist|apotheek|apotheken|pharmacie|pharmacies",
  ],
  [
    "shop=florist",
    "blumen|blumenladen|blumenstrauß|florist|florists|flowers|flower shop|bloemen|bloemist|bloemenwinkel|fleuriste|fleurs",
  ],
  [
    "shop=books",
    "buchhandlung|buchladen|bücher|bookshop|bookstore|books|boekhandel|boekwinkel|librairie",
  ],
  [
    "shop=clothes",
    "kleidung|klamotten|modegeschäft|clothes|clothes shop|clothing|kleding|kledingwinkel|vêtements",
  ],
  ["shop=shoes", "schuhe|schuhgeschäft|shoes|shoe shop|schoenen|schoenenwinkel|chaussures"],
  [
    "shop=bicycle",
    "fahrradladen|fahrradgeschäft|fahrradwerkstatt|fahrradreparatur|bike shop|bicycle shop|bike repair|fietsenmaker|fietsenwinkel|magasin de vélos|réparateur de vélos",
  ],
  ["shop=hairdresser", "friseur|frisör|haare schneiden|hairdresser|barber|haircut|kapper|coiffeur"],
  ["shop=doityourself,shop=hardware", "baumarkt|hardware store|diy store|bouwmarkt|quincaillerie"],
  [
    "shop=toys",
    "spielzeug|spielzeugladen|spielwaren|toys|toy shop|speelgoed|speelgoedwinkel|jouets",
  ],
  [
    "leisure=playground",
    "spielplatz|spielplätze|kinderspielplatz|kinderspielplätze|playground|playgrounds|speeltuin|speeltuinen|aire de jeux|aires de jeux",
  ],
  ["leisure=park", "park|parks|stadtpark|parc|parcs"],
  [
    "leisure=swimming_pool,leisure=water_park,sport=swimming",
    "schwimmbad|schwimmbäder|hallenbad|hallenbäder|freibad|freibäder|schwimmen|swimming pool|outdoor pool|outdoor swimming pool|indoor pool|indoor swimming pool|buitenbad|binnenbad|piscine en plein air|piscine couverte|swimming|pool|zwembad|zwemmen|piscine|nager",
  ],
  ["leisure=fitness_centre", "fitnessstudio|gym|gyms|sportschool|salle de sport"],
  ["leisure=pitch", "sportplatz|bolzplatz|sports field|terrain de sport|sportveld"],
  [
    "sport=climbing,leisure=climbing",
    "kletterhalle|klettern|boulderhalle|bouldern|climbing|climbing gym|bouldering|klimhal|klimmen|boulderen|escalade",
  ],
  [
    "sport=table_tennis",
    "tischtennisplatte|tischtennisplatten|tischtennis|table tennis|ping pong|pingpong|tafeltennis|tafeltennistafel|tennis de table",
  ],
  ["sport=tennis", "tennisplatz|tennis|tennis court|tennisbaan|court de tennis"],
  [
    "sport=basketball",
    "basketballplatz|basketball|basketball court|basketbalveld|terrain de basket",
  ],
  ["sport=soccer", "fußballplatz|football pitch|soccer field|voetbalveld|terrain de foot"],
  ["sport=skateboard,leisure=skatepark", "skatepark|skateplatz|skaten|skatebaan"],
  ["leisure=miniature_golf", "minigolf|mini golf|minigolfplatz|midgetgolf"],
  ["leisure=bowling_alley", "bowling|bowlingbahn|kegeln|kegelbahn"],
  [
    "leisure=dog_park",
    "hundewiese|hundeauslauf|dog park|hondenspeelplaats|hondenuitlaatplaats|parc à chiens",
  ],
  [
    "amenity=bbq",
    "grillplatz|grillplätze|grillstelle|grillstellen|grillen|barbecue|bbq|bbq spot|barbecueplek",
  ],
  [
    "leisure=picnic_table,tourism=picnic_site",
    "picknicktisch|picknicktische|picknickplatz|picknick|picnic|picnic table|picnic tables|picnic spot|picknicktafel|picknickplek|table de pique nique|pique nique",
  ],
  [
    "amenity=bench",
    "bank zum sitzen|sitzbank|sitzbänke|sitzbänken|parkbank|parkbänke|bench|benches|bankje|bankjes|banc|bancs",
  ],
  ["historic=castle", "schloss|schlösser|château|châteaux|kasteel|kastelen"],
  ["tourism=museum", "museum|museen|museums|musea|musée|musées"],
  ["tourism=gallery", "galerie|galerien|kunstgalerie|art gallery|gallery|galleries"],
  [
    "tourism=attraction,tourism=museum,tourism=viewpoint,historic=castle,historic=monument",
    "sehenswürdigkeit|sehenswürdigkeiten|sights|sightseeing|attraction|attractions|things to see|bezienswaardigheden|curiosités|à voir",
  ],
  [
    "tourism=viewpoint",
    "aussichtspunkt|aussichtspunkte|viewpoint|viewpoints|uitkijkpunt|point de vue|belvédère",
  ],
  ["tourism=zoo", "zoo|tierpark|tiergarten|dierentuin"],
  ["amenity=cinema", "kino|kinos|cinema|movies|movie theater|bioscoop|cinéma"],
  ["amenity=theatre", "theater|theatre|théâtre"],
  ["amenity=library", "bücherei|bibliothek|stadtbücherei|library|bibliotheek|bibliothèque"],
  ["tourism=hotel", "hotel|hotels|hôtel|hôtels"],
  ["tourism=hostel", "hostel|hostels|jugendherberge|auberge de jeunesse"],
  ["tourism=camp_site", "campingplatz|campingplätze|campsite|camping"],
  [
    "amenity=toilets",
    "toilette|toiletten|klo|klos|wc|wcs|öffentliche toilette|toilet|toilets|public toilet|public toilets|restroom|restrooms|bathroom|openbaar toilet|openbare toiletten|toilettes|toilettes publiques",
  ],
  [
    "amenity=drinking_water",
    "trinkwasser|trinkbrunnen|trinkwasserbrunnen|drinking water|water fountain|drinking fountain|drinkwater|drinkwaterpunt|eau potable",
  ],
  [
    "amenity=atm",
    "geldautomat|geldautomaten|bankomat|geld abheben|bankautomat|bankautomaten|atm|atms|cash machine|cashpoint|pinautomaat|geldautomaat|distributeur|distributeur de billets",
  ],
  ["amenity=bank", "banken|bankfiliale|banque"],
  ["amenity=post_office", "post|postfiliale|post office|postkantoor|bureau de poste|la poste"],
  ["amenity=post_box", "briefkasten|post box|mailbox|brievenbus|boîte aux lettres"],
  [
    "amenity=fuel",
    "tankstelle|tankstellen|tanken|gas station|petrol station|tankstation|station service",
  ],
  [
    "amenity=charging_station",
    "ladestation für mein auto|ladestation für mein e auto|laadpaal voor mijn auto|charging station for my car|mein e auto laden|mein auto laden|mein auto aufladen|mijn auto opladen|auto laden|auto aufladen|e auto laden|elektroauto laden|auto opladen|elektrische auto opladen|charge my car|charge my electric car|charge an electric car|recharger ma voiture électrique|recharger une voiture électrique|charge the car|charge my ev|car charging|recharger ma voiture|recharger la voiture|ladesäule|ladesäulen|ladestation|ladestationen|charging station|ev charger|ev charging|laadpaal|laadpalen|laadstation|borne de recharge|bornes de recharge",
  ],
  [
    "amenity=parking",
    "wo kann ich parken|kann ich parken|kann man parken|wo parken|auto parken|auto abstellen|can i park|where to park|park my car|park the car|kan ik parkeren|parkeren|se garer|me garer|nous garer|garer ma voiture|garer la voiture|parkplatz|parkplätze|parkhaus|tiefgarage|parking|parking lot|car park|parkeerplaats|parkeergarage",
  ],
  ["amenity=bicycle_parking", "fahrradständer|fahrradparkplatz|bike parking|fietsenstalling"],
  [
    "amenity=bicycle_repair_station",
    "reparaturstation|fahrradreparaturstation|bike repair station",
  ],
  ["amenity=compressed_air", "fahrradpumpe|luftpumpe|bike pump|bicycle pump|fietspomp"],
  ["amenity=doctors", "arzt|ärzte|hausarzt|doctor|doctors|huisarts|dokter|médecin|généraliste"],
  [
    "amenity=veterinary",
    "tierarzt|tierärzte|tierärztin|tierklinik|vet|vets|dierenarts|vétérinaire",
  ],
  [
    "shop=laundry",
    "waschsalon|waschsalons|laundromat|laundromats|laundrette|launderette|wasserette|laverie|laverie automatique",
  ],
  [
    "amenity=bicycle_rental",
    "fahrradverleih|radverleih|fahrrad leihen|fahrräder leihen|bike hire|bike rental|bicycle hire|rent a bike|fietsverhuur|fiets huren|fietsen huren|location de vélos|louer des vélos|louer un vélo",
  ],
  [
    "shop=shoe_repair,craft=shoemaker",
    "schuster|schuhmacher|schuhreparatur|shoe repair|cobbler|schoenmaker|cordonnier",
  ],
  [
    "natural=beach,leisure=bathing_place,leisure=swimming_area",
    "strand|strände|badestrand|badesee|badeseen|badestelle|badestellen|baggersee|beach|beaches|bathing spot|swimming spot|swimming lake|stranden|zwemplek|zwemplas|plage|plages|lieu de baignade",
  ],
  ["water=lake", "lake|lakes|lac|lacs"],
  ["shop=fabric", "stoffladen|stoffgeschäft|fabric shop|stoffenwinkel|magasin de tissus"],
  ["tower:type=observation", "aussichtsturm|aussichtstürme|uitkijktoren|observation tower"],
  [
    "waterway=waterfall",
    "wasserfall|wasserfälle|waterfall|waterfalls|waterval|watervallen|cascade",
  ],
  [
    "landuse=cemetery,amenity=grave_yard",
    "friedhof|friedhöfe|cemetery|cemeteries|graveyard|begraafplaats|kerkhof|cimetière",
  ],
  [
    "highway=services,highway=rest_area",
    "raststätte|raststätten|rastplatz|autobahnraststätte|rest area|motorway services|wegrestaurant|aire d autoroute|aire de repos",
  ],
  [
    "aerialway=cable_car,aerialway=gondola,aerialway=station",
    "seilbahn|seilbahnen|gondelbahn|cable car|gondola|kabelbaan|téléphérique|télécabine",
  ],
  ["rental=ski", "skiverleih|ski rental|ski hire|skiverhuur|location de skis|location de ski"],
  [
    "rental=boat,amenity=boat_rental",
    "bootsverleih|boot mieten|boat rental|boat hire|rent a boat|bootverhuur|location de bateaux",
  ],
  ["amenity=dentist", "zahnarzt|zahnärzte|dentist|dentists|tandarts|dentiste"],
  ["amenity=hospital", "krankenhaus|klinik|hospital|ziekenhuis|hôpital"],
  ["amenity=kindergarten", "kindergarten|kita|kinderdagverblijf|crèche"],
  ["religion=christian", "kirche|kirchen|church|churches|kerk|kerken|église|églises"],
  ["religion=muslim", "moschee|moscheen|mosque|mosques|moskee|moskeeën|mosquée"],
  ["religion=jewish", "synagoge|synagogen|synagogue|synagogues"],
  [
    "leisure=indoor_play",
    "indoorspielplatz|indoor spielplatz|indoor playground|soft play|binnenspeeltuin",
  ],
  [
    "shop=second_hand,shop=charity",
    "second hand|secondhand|second hand laden|secondhandladen|gebrauchtwarenladen|thrift store|charity shop|kringloopwinkel|friperie",
  ],
];

/** OSM `cuisine` values; on their own they mean a place to eat. */
export const CUISINES: Array<[values: string, phrases: string]> = [
  ["pizza", "pizzeria|pizzerien|pizzerias"],
  ["italian,pizza", "italiener|italienisch|italian|italiaans|italiaan|italien|italienne"],
  ["chinese", "chinese|chinesisch|chinees|chinois"],
  ["japanese,sushi", "japaner|japanisch|japanese|japans|japonais"],
  ["indonesian", "indonesier|indonesisch|indonesian|indonésien|indonésienne|rijsttafel"],
  ["indian", "inder|indisch|indian|indiaas|indien"],
  ["thai", "thailänder|thai|thaï|thailändisch|thais|thaïlandais"],
  ["vietnamese", "vietnamese|vietnamesisch|vietnamees|vietnamien"],
  ["turkish,kebab", "türke|türkisch|turkish|turks|turc"],
  ["greek", "grieche|griechisch|greek|grieks|grec"],
  ["mexican", "mexikaner|mexikanisch|mexican|mexicaans|mexicain"],
  ["asian,chinese,japanese,thai,vietnamese", "asiate|asiatisch|asian|aziatisch|asiatique"],
  ["french", "franzose|französisch|french|frans|français"],
  ["spanish,tapas", "spanier|spanisch|spanish|spaans|espagnol"],
  ["regional,german,swabian,bavarian", "deutsche küche|gutbürgerlich|german food|german"],
  ["swabian", "schwäbisch|schwäbische küche|swabian"],
  ["bavarian", "bayrisch|bayerisch|bavarian"],
  ["steak_house", "steakhaus|steakhouse"],
  ["burger", "burgerladen|burger restaurant"],
  ["kebab,doner", "dönerladen|dönerbude|dönerimbiss|kebab shop|kebab house|kebabzaak|dönerzaak"],
  ["crepe", "crêperie|creperie|crêperies"],
  ["pancake", "pannenkoekenhuis|pannenkoekenrestaurant"],
  ["friture", "patatzaak|patatkraam|snackbar met friet|frituur|frietkot|frietkraam|friterie"],
  ["fish,seafood", "fischrestaurant|fish restaurant|visrestaurant|restaurant de poisson"],
  ["lebanese", "libanese|libanesisch|lebanese|libanais"],
  ["korean", "koreaner|koreanisch|korean|koreaans|coréen"],
];

/**
 * Food people ask for by name everywhere: `also` are the words of OSM's `cuisine` for it. That a
 * place has it still needs a proof.
 */
export const DISHES: Array<[also: string, phrases: string]> = [
  ["burger", "burger|burgers|hamburger"],
  ["milchkaffee", "café au lait"],
  ["sushi", "sushi"],
  ["ramen", "ramen"],
  ["pho", "pho|phở"],
  ["noodle", "nudeln|noodles|noedels"],
  ["pasta", "pasta|pâtes"],
  ["pizza", "pizza|pizzas|pizze"],
  ["doner", "döner|döner kebab|döner kebap|dürüm|doner kebab|broodje döner|kapsalon"],
  ["kebab|doner", "kebab|kebabs|kebap"],
  ["falafel", "falafel"],
  ["tapas", "tapas"],
  ["fondue", "fondue|käsefondue"],
  ["raclette", "raclette"],
  ["curry", "curry|currys|curries"],
  ["couscous", "couscous"],
  ["steak", "steak|steaks"],
  ["schnitzel", "schnitzel"],
  ["fish and chips", "fish and chips"],
  ["fish", "fisch|vis eten|poisson"],
  ["friture|fries|frites", "pommes|pommes frites|friet|frites|patat|french fries"],
  ["pancake|crepe", "pfannkuchen|pannenkoek|pannenkoeken|pancake|pancakes"],
  ["crepe", "crêpe|crêpes"],
  ["waffle", "waffel|waffeln|waffle|waffles|wafel|wafels|gaufre|gaufres"],
  ["soup", "suppe|suppen|soup|soups|soep"],
  ["salad|insalat", "salat|salate|salad|salads|salade|salades"],
  ["sandwich", "sandwich|sandwiches"],
  ["bagel", "bagel|bagels"],
  ["dumpling|dumplings", "dumplings|teigtaschen"],
  ["poke", "poke bowl"],
  ["seafood", "meeresfrüchte|seafood|fruits de mer"],
  ["bubble tea", "bubble tea"],
];

/**
 * Where food comes from (values of OSM's `cuisine`; the food as it is folded). A dish that isn't here is no kitchen's
 * for sure, and none can be said to lack it.
 */
export const HOMES: Array<[cuisines: string[], food: RegExp]> = [
  [
    ["italian", "pizza", "pasta"],
    /pizz|\bpasta|lasagn|spag(h)?et|tagliatel|tortellin|ravioli|gnocchi|risott|carbonara|bolognes|calzone|tiramisu|bruschett|antipast|panna ?cotta|focaccia|cannellon|saltimbocca|vitello|\bpenne|rigaton|linguin/,
  ],
  [["japanese", "sushi", "asian"], /sushi|sashimi|\bmaki|ramen|\budon|tempura|onigiri|yakitori/],
  [["japanese", "sushi", "asian", "korean", "vietnamese", "chinese"], /gyoza|teriyaki|edamame/],
  [["chinese", "asian"], /dim ?sum|peking|chop ?suey|wan ?tan|won ?ton|\bmapo/],
  [["vietnamese", "asian"], /\bpho\b|banh|\bbun (bo|cha)|\bbo bun|sommerrolle|summer roll/],
  [["asian", "chinese", "vietnamese", "thai"], /fruhlingsrolle|spring ?roll/],
  [["thai", "asian"], /pad ?thai|\btom (yam|yum|kha)/],
  [["korean", "asian"], /bibimbap|kimchi|bulgogi/],
  [["indonesian", "asian"], /\bnasi|\bbami|rijsttafel|gado/],
  [
    ["asian", "indian", "thai", "vietnamese", "japanese", "indonesian", "chinese", "korean"],
    /curry(?!wurst)|curries/,
  ],
  [["indian"], /tandoori|masala|\bnaan|biryani|samosa|paneer|tikka|\bpalak|pakora|korma|vindaloo/],
  [
    ["kebab", "doner", "turkish"],
    /doner|durum|lahmacun|kebab|kebap|\bpide\b|kapsalon|borek|baklava|halloumi/,
  ],
  [["lebanese", "turkish", "kebab", "doner"], /falafel|hummus|halloumi|schawarma|shawarma/],
  [["greek"], /gyros|souvlaki|moussaka|tzatziki|zaziki|halloumi|baklava|bifteki/],
  [["spanish", "tapas"], /tapas|paella|churros/],
  [["mexican"], /\btacos?\b|burrito|enchilada|quesadilla|nachos?\b|fajita/],
  [["burger", "steak_house"], /burger/],
  [
    ["regional", "german", "swabian", "bavarian"],
    // (not "gebratene Nudeln" or an Indian "Lammhaxe")
    /schnitzel|spatzle|maultasch|(?<!ge)braten(?!e)|(?<!lamm)haxe|knodel|(brat|curry|weiss|rost)wurst|roulade|flammkuchen|leberkas|eisbein|schupfnudel|kaiserschmarrn/,
  ],
  [["french", "crepe", "pancake"], /crepe|galette/],
  [["french"], /quiche|croque|bourguignon|coq au vin|flammkuchen|tarte flambee/],
  [["swiss", "french"], /raclette|fondue/],
  [["moroccan", "arab", "tunisian"], /couscous|tajine/],
  [["croatian", "balkan", "serbian"], /cevap|raznici|pljeskavica/],
  [["british", "fish_and_chips"], /fish ?(and|&|n) ?chips/],
];

/** What any kitchen may have. */
export const ANYWHERE =
  /^(salat|salad|salade|insalata|sla|suppe|soup|soupe|soep|fisch|fish|poisson|vis|meeresfruchte|seafood|fruits de mer|nudel|noodle|noedel|pate|steak|pommes( frites)?|fries|french fries|frite|friet|patat|reis|rice|riz|rijst|fleisch|meat|viande|vlees|gemuse|vegetable|legume|groente|huhn|hahnchen|chicken|poulet|kip|lamm|lamb|agneau|garnele|shrimp|prawn|lachs|salmon|nachtisch|dessert|vorspeise|starter)(e[ns]?|n|s)?$/;

/** "a day out by train": somewhere worth the way. */
export const TRIP: [find: string, phrases: string] = [
  "tourism=attraction,tourism=museum,tourism=zoo,tourism=theme_park,tourism=viewpoint,tourism=aquarium,historic=castle,leisure=nature_reserve,leisure=water_park",
  "ausflug|ausflüge|ausflugsziel|ausflugsziele|tagesausflug|tagesausflüge|halbtagesausflug|day trip|day trips|day out|outing|dagje uit|uitje|uitstapje|dagtocht|excursion|excursions|sortie|escapade",
];

export const TRAITS: Array<[TraitId, string]> = [
  [
    "quiet",
    "ruhig|ruhiges plätzchen|leise|ohne lärm|nicht so laut|nicht laut|nicht zu laut|not loud|isn t too loud|isn t loud|niet te luid|niet zo luid|pas trop bruyant|abseits vom verkehr|weg vom verkehr|ohne verkehrslärm|abseits der hauptstraße|nicht an der hauptstraße|nicht an einer hauptstraße|nicht an einer großen straße|quiet|calm|peaceful|not too loud|away from traffic|away from the traffic|not near a main road|not near a busy road|not on a main road|not on a busy road|away from main roads|away from busy roads|without traffic noise|rustig|weg van het verkeer|niet aan een drukke weg|calme|tranquille|loin de la circulation|loin du bruit",
  ],
  ["cozy", "gemütlich|urig|cozy|cosy|gezellig|chaleureux"],
  ["lively", "lebhaft|lively|levendig|animé"],
  [
    "vegan",
    "vegan|végan|végans|véganes|veganes essen|vegan food|vegan options|veganistisch|végétalien|végane",
  ],
  [
    "vegetarian",
    "vegetarisch|vegetarier|vegetarian|veggie|végétarien|ohne fleisch|without meat|zonder vlees|sans viande",
  ],
  ["glutenFree", "glutenfrei|gluten free|glutenvrij|sans gluten|zöliakie|coeliac|celiac"],
  ["halal", "halal"],
  ["organic", "bio|organic|biologisch"],
  ["regional", "regionale küche|regionale produkte|regional"],
  ["breakfast", "frühstück|frühstücken|breakfast|ontbijt|ontbijten|petit déjeuner|petit dej"],
  ["brunch", "brunch|brunchen|bruncher"],
  [
    "lunchMenu",
    "mittagstisch|mittagsmenü|mittagskarte|lunch menu|lunch special|lunchkaart|menu du midi|plat du jour",
  ],
  ["cake", "kuchen|torte|kaffee und kuchen|cake|cakes|taart|gebak|gâteau|gâteaux"],
  [
    "outdoorSeating",
    "terrasse|mit terrasse|draußen sitzen|draußen|im freien|außenplätze|außenbereich|outdoor seating|outside seating|sit outside|terrace|outside|patio|terras|terrasje|buiten zitten|buiten|en terrasse|dehors",
  ],
  [
    "beerGarden",
    "mit biergarten|mit einem biergarten|mit nem biergarten|with a beer garden|with beer garden|with a nice beer garden|met biertuin|met een biertuin|avec un biergarten",
  ],
  [
    "playArea",
    "spielecke|kinderecke|spielbereich|play area|kids corner|kids area|speelhoek|coin enfants|coin jeux",
  ],
  [
    "kidsMenu",
    "kinderkarte|kindermenü|kinderteller|kids menu|children s menu|kindermenu|menu enfant",
  ],
  ["highchair", "hochstuhl|kinderstuhl|high chair|highchair|kinderstoel|chaise haute"],
  [
    "changingTable",
    "wickeltisch|wickelraum|wickelmöglichkeit|wickeln|changing table|baby changing|changing room|verschoontafel|verschonen|table à langer",
  ],
  [
    "wheelchair",
    "rollstuhl|rollstuhlgerecht|barrierefrei|mit rollstuhl|mit dem rollstuhl|stufenlos|wheelchair|wheelchair accessible|wheelchair access|wheelchair friendly|step free|accessible|rolstoel|rolstoeltoegankelijk|rolstoelvriendelijk|rollstuhlfreundlich|rollstuhltauglich|rolstoeltoegang|accès handicapé|accès fauteuil roulant|fauteuil roulant|accessible en fauteuil roulant|pmr",
  ],
  [
    "wheelchairToilet",
    "behindertentoilette|behindertentoiletten|behinderten wc|behinderten toilette|rollstuhlgerechte toilette|rollstuhlgerechter toilette|rollstuhlgerechten toilette|rollstuhlgerechte toiletten|rollstuhlgerechten toiletten|rollstuhlgerechtes wc|rollstuhlgerechtem wc|rollstuhlgerechten wc|rollstuhlgerechtes klo|barrierefreie toilette|barrierefreier toilette|barrierefreien toilette|barrierefreie toiletten|barrierefreien toiletten|barrierefreies wc|barrierefreiem wc|barrierefreien wc|barrierefreies klo|accessible toilet|accessible toilets|accessible restroom|accessible bathroom|wheelchair accessible toilet|wheelchair accessible toilets|wheelchair accessible restroom|disabled toilet|disabled toilets|invalidentoilet|mindervalidentoilet|rolstoeltoilet|rolstoeltoegankelijk toilet|rolstoeltoegankelijke toilet|rolstoeltoegankelijke toiletten|aangepast toilet|toilettes pmr|wc pmr|toilettes handicapés|toilettes handicapées|toilettes accessibles",
  ],
  [
    "toilets",
    "mit toilette|mit wc|mit klo|with toilet|with toilets|with a toilet|met toilet|avec toilettes",
  ],
  [
    "dogs",
    "hund|hunde|mit hund|mit meinem hund|hunde erlaubt|hundefreundlich|dog|dogs|dog friendly|with my dog|with a dog|dogs allowed|hond|honden|met hond|met mijn hond|chien|chiens|avec chien",
  ],
  [
    "wifi",
    "wlan|w lan|wifi|wi fi|internet|kostenloses wlan|kostenlosem wlan|kostenlosen wlan|kostenlos wlan|wlan kostenlos|freies wlan|freiem wlan|gratis wlan|gratis wifi|wifi gratis|wifi gratuit|free wifi|free wi fi|free internet|kostenloses internet|kostenlosem internet",
  ],
  [
    "laptop",
    "laptop|mit laptop|arbeiten|zum arbeiten|to work|work from|working|laptop friendly|werken|om te werken|travailler",
  ],
  [
    "cards",
    "kartenzahlung|mit karte zahlen|mit karte|ec karte|kreditkarte|karte zahlen|card payment|cards accepted|takes cards|take cards|takes card|accepts cards|accept cards|takes card payments|takes credit cards|accepts credit cards|credit card|pay by card|pinnen|carte bancaire",
  ],
  [
    "reservation",
    "reservieren|reservierung|mit reservierung|book a table|reservation|reserveren|réserver",
  ],
  [
    "takeaway",
    "zum mitnehmen|mitnehmen|to go|takeaway|take away|takeout|afhalen|afhaal|afhaalt|om mee te nemen|meenemen|à emporter",
  ],
  [
    "delivery",
    "lieferservice|lieferdienst|liefern|lieferung|delivery|delivers|bezorgen|bezorgt|bezorging|livraison",
  ],
  ["groups", "für gruppen|große gruppe|gruppe|for groups|large group|group|groep|groupe"],
  [
    "liveMusic",
    "live musik|livemusik|live music|livemuziek|live muziek|de la musique live|musique live|concert",
  ],
  [
    "sportsTv",
    "fußball schauen|fußball gucken|bundesliga|champions league|watch football|watch the football|watch the game|watch the match|showing football|shows football|show football|showing the match|fußball läuft|live sport|voetbal kijken|voetbal op tv|regarder le foot|regarder le match|regarder un match",
  ],
  [
    "view",
    "aussicht|mit aussicht|blick|ausblick|schöner blick|with a view|view|uitzicht|met uitzicht|vue|avec vue",
  ],
  ["parking", "mit parkplatz|mit parkplätzen|with parking|met parkeerplaats|avec parking"],
  [
    "free",
    "kostenlos|kostenlose|gratis|umsonst|freier eintritt|freiem eintritt|freien eintritt|eintritt frei|for free|free|free entry|free admission|gratuit|gratuitement|gratuite|entrée gratuite",
  ],
  [
    "indoor",
    "drinnen|indoor|bei regen|regen|wenn es regnet|es regnet|it s raining|regenwetter|schlechtes wetter|rainy day|when it rains|regenachtige dag|jour de pluie|rain|binnen|bij regen|quand il pleut|par temps de pluie",
  ],
  [
    "fenced",
    "eingezäunt|umzäunt|mit zaun|zaun|fenced|with a fence|fence|omheind|met hek|clôturé|clôturée",
  ],
  [
    "independent",
    "keine kette|kein kettenrestaurant|keine ketten|keine ladenkette|inhabergeführt|unabhängig|no chain|no chains|not a chain|isn t a chain|aren t chains|not part of a chain|not chains|independent|family run|locally owned|geen keten|zelfstandig|pas une chaîne|pas de chaîne|indépendant",
  ],
  ["shade", "schatten|schattig|im schatten|shade|shady|in the shade|schaduw|ombre|ombragé"],
  [
    "lit",
    "beleuchtet|flutlicht|beleuchtung|with lights|lights|after dark|im dunkeln|lit|floodlit|lighted|verlicht|éclairé",
  ],
];

/** "Something warm": the kitchen has to be open, not only the door. */
export const WARM =
  "etwas warmes|was warmes|warmes|warm|warm essen|warmes essen|warme küche|warme speisen|etwas warmes zu essen|something warm|something hot|hot food|hot meal|warm food|warm meal|iets warms|warm eten|warme keuken|quelque chose de chaud|manger chaud|repas chaud|plat chaud";

export const NEAR_ME =
  "within walking distance|in walking distance|walking distance|in fußnähe|fußläufig|fußläufig erreichbar|op loopafstand|à deux pas|näher bei mir|näher an mir|closer to me|dichter bij mij|plus près de moi|in der nähe|in meiner nähe|hier in der nähe|ganz in der nähe|in der umgebung|hier|um mich herum|bei mir|near me|nearby|near here|around here|around me|close by|close to me|here|in the area|in de buurt|bij mij in de buurt|hier in de buurt|dichtbij|bei uns in der nähe|bei uns um die ecke|bij ons om de hoek|in der nähe von uns|in der nähe von mir|près d ici|près de moi|autour de moi|ici|dans le coin|à proximité|near us|close to us|around us|in unserer nähe|bij ons in de buurt|près de nous|autour de nous|près de chez nous|près de chez moi";
export const NEAREST =
  "nächste|nächster|nächstes|nächsten|nächstgelegene|am nächsten|nearest|closest|dichtstbijzijnde|le plus proche|la plus proche|plus proche";
/** "something closer?", after an answer. */
export const CLOSER =
  "näher|näheres|etwas näheres|was näheres|näher dran|weniger weit|nicht so weit|nicht so weit weg|closer|something closer|nearer|not so far|not as far|dichterbij|iets dichterbij|plus près|moins loin";
export const CHEAPER =
  "billiger|billigeres|etwas billigeres|günstiger|günstigeres|etwas günstigeres|was günstigeres|cheaper|something cheaper|less expensive|nicht so teuer|goedkoper|iets goedkopers|moins cher|moins chère";
export const CHEAP_FIRST =
  "günstigste|billigste|am günstigsten|am billigsten|cheapest|goedkoopste|le moins cher|la moins chère|moins cher";

export const OPEN =
  "offen|geöffnet|auf|aufhat|auf hat|offen haben|open|opened|geopend|ouvert|ouverte|ouverts|ouvertes|hat offen|haben offen|hat geöffnet|haben geöffnet|noch offen|noch geöffnet|noch auf|still open|schon offen|schon geöffnet|already open|al open|déjà ouvert|déjà ouverte";
export const NOW =
  "jetzt|gerade|jetzt gerade|im moment|aktuell|now|right now|at the moment|currently|nu|op dit moment|maintenant|en ce moment|jetzt offen|jetzt geöffnet|open now|nu open|ouvert maintenant";

export const DAYS: Array<
  ["today" | "tomorrow" | "weekend" | "mo" | "tu" | "we" | "th" | "fr" | "sa" | "su", string]
> = [
  ["today", "heute|heut|today|vandaag|aujourd hui"],
  ["tomorrow", "morgen|tomorrow|demain"],
  [
    "weekend",
    "wochenende|am wochenende|weekend|at the weekend|on the weekend|in het weekend|le week end|ce week end|week end",
  ],
  ["mo", "montag|montags|monday|mondays|maandag|lundi"],
  ["tu", "dienstag|dienstags|tuesday|tuesdays|dinsdag|mardi"],
  ["we", "mittwoch|mittwochs|wednesday|wednesdays|woensdag|mercredi"],
  ["th", "donnerstag|donnerstags|thursday|thursdays|donderdag|jeudi"],
  ["fr", "freitag|freitags|friday|fridays|vrijdag|vendredi"],
  ["sa", "samstag|samstags|sonnabend|saturday|saturdays|zaterdag|samedi"],
  ["su", "sonntag|sonntags|sunday|sundays|zondag|dimanche"],
];
/** Parts of a day, as the clock time that stands for them. */
export const DAY_PARTS: Array<[string, string]> = [
  [
    "09:00",
    "früh|morgens|am morgen|am frühen morgen|früh am morgen|frühmorgens|jeden morgen|vormittag|vormittags|morning|in the morning|this morning|ochtend|s ochtends|vanochtend|vanmorgen|matin|le matin|ce matin",
  ],
  ["12:30", "mittag|mittags|noon|at noon|tussen de middag|midi|à midi|ce midi"],
  [
    "15:00",
    "nachmittag|nachmittags|afternoon|in the afternoon|this afternoon|namiddag|middag|middags|s middags|vanmiddag|après midi|cet après midi",
  ],
  [
    "19:00",
    "abend|abends|evening|in the evening|this evening|tonight|avond|s avonds|vanavond|soir|le soir|ce soir",
  ],
  [
    "23:00",
    "nacht|nachts|spät am abend|late in the evening|laat op de avond|s avonds laat|tard le soir|bis spät|bis spät abends|bis spät in die nacht|bis in die nacht|until late|till late|open late|tot laat|jusque tard|jusqu à tard|spät|spätabends|spät abends|late|late at night|at night|night|laat|s nachts|vannacht|tard|la nuit|cette nuit",
  ],
];
/** These say "today" as well. */
export const TODAY_PARTS = new Set(
  "this morning|this afternoon|this evening|tonight|vanochtend|vanmorgen|vanmiddag|vanavond|vannacht|ce matin|ce midi|cet après midi|ce soir|cette nuit".split(
    "|",
  ),
);

export const PRICED: Array<[AskPrice["of"], string]> = [
  [
    "coffee",
    "kaffee|coffee|koffie|café|cappuccino|espresso|milchkaffee|latte macchiato|latte|café au lait|koffie verkeerd|flat white",
  ],
  ["entry", "eintritt|entry|admission|entree|entrée|museum|schwimmbad|zoo"],
];

/** Before a place's name; the longest first in rules.ts. */
export const LOC =
  "näher am|näher an|näher an der|näher beim|closer to|closer to the|dichter bij|dichter bij het|dichter bij de|plus près de|plus près du|plus près de la|in|bei|beim|am|an der|an dem|im|rund um|nahe|in der nähe von|in der nähe vom|in der nähe der|in der nähe des|near|near the|within walking distance of|within walking distance of the|in walking distance of|walking distance from|op loopafstand van|op loopafstand van het|op loopafstand van de|around|around the|close to|close to the|next to|by the|at the|at|bij|bij het|bij de|rond|vlakbij|in de buurt van|in de buurt van het|in de buurt van de|à|au|près de|près du|près de la|autour de|autour du|dans|vers";
/** Two things close to each other. */
export const BESIDE =
  "neben|direkt neben|gleich neben|in der nähe von|in der nähe vom|in der nähe der|in der nähe des|close to the|in de buurt van het|in de buurt van de|bij het|bij de|in der nähe|nahe|bei|beim|nebenan|daneben|ernaast|erbij|near|near a|near the|next to|close to|beside|with|mit|bij|naast|vlakbij|in de buurt van|met|près de|près de la|près du|près des|près d un|près d une|à côté de|à côté d un|à côté d une|avec";
export const ROUTE_TO =
  "on the way|on my way|auf dem weg zu|auf dem weg zum|auf dem weg zur|auf dem weg nach|auf dem weg in|unterwegs nach|unterwegs zu|on the way to|on my way to|en route to|along the way to|onderweg naar|op weg naar|sur le chemin de|sur la route de|sur le trajet vers|en allant à|en allant chez";
export const BETWEEN = "zwischen|between|tussen|entre";

/** One stop after the other. */
export const THEN =
  "dann|und dann|danach|und danach|anschließend|und anschließend|then|and then|after that|afterwards|and afterwards|en dan|daarna|en daarna|vervolgens|puis|et puis|finir par|et finir par|ensuite|et ensuite|et après|après ça|après cela";

/** Turns the wish behind it around. */
export const NOT =
  "nicht|kein|ohne|außer|nie|weder|no|not|without|except|never|anything but|anywhere but|everything but|all but|neither|nor|ni|don t|geen|niet|zonder|behalve|pas|sans|sauf|aucun|aucune|isn t|isnt|aren t|anstatt|statt|instead of|in plaats van|au lieu de|au lieu d|free of";
/** They ask, they don't say what for. Words of taste are here too: no fact makes food "good". */
export const STOP =
  "für zwei personen|for two people|voor twee personen|pour deux personnes|quelque chose|quelque chose de|iets|ont|lequel|laquelle|lesquels|lesquelles|as well|for two|für zwei|voor twee|pour deux|à deux|met z n tweeën|aber|but|sondern|maar|mais|wo|was|wer|welche|welcher|welches|wie|gibt|gibts|gibt s|suchen|sucht|es|ist|sind|kann|können|könnte|man|ich|wir|uns|mir|mich|mein|meine|meinem|meinen|meiner|ein|eine|einen|einem|einer|der|die|das|den|dem|des|zu|zum|zur|mit|und|oder|für|von|vom|auch|noch|nur|bitte|suche|such|finde|find|zeig|zeige|will|möchte|brauche|hätte|gern|gerne|haben|hat|habe|bekommt|bekomme|kriege|kriegt|gute|guter|gutes|guten|gut|schön|schöne|schönes|schöner|nett|nettes|nette|lecker|leckeres|leckere|tolle|tolles|beste|bester|bestes|besten|richtig|irgendwo|irgendein|etwas|was|wo man|gehen|geht|hin|dabei|sein|sollte|soll|muss|uhr|euro|kinder|kind|kids|children|kinderen|enfants|familie|family|um|ab|gegen|nach|am|an|im|in|so|ganz|wenn|dass|da|dort|den|mal|hier" +
  "|guten tag|vielen dank|moin|servus|grüß gott|gibts hier|leute|leuten|pls|plz|brauch|brauchen|n|rein|kriegen|super|dringend" +
  "|gerichte|gerichten|speisen|dish|dishes|gerecht|gerechten|plats|accepte|acceptent|acceptant|toegestaan|toegelaten|welkom|welcome|willkommen|bienvenu|bienvenus|acceptés|autorisés|d abord|en ville" +
  "|naar het|naar de|naar een|goedemiddag|goedemorgen|goedenavond|aub|alsjeblieft|graag een|svp|s il vous plaît|bonsoir|good morning|good afternoon|urgently" +
  "|krieg|krieg ich|bekommen|bekomm|wär|wäre|wären|darf|dürfen|machen|mach|kannst|ins|erst|erstmal|zuerst|gutem|schönem|schönen|sich|sie|er|ihr|unser|unsere|unserem|unseren|zusammen|zu zweit|sitzen|frisch|kaufen|holen|besuchen|hallo|hi|danke|nem|ner|nen|ne|n|s|gut unterhalten|unterhalten" +
  "|thats|whats|wheres|theres|wollen|wenns|m|re|ve|t|too|one|ones|anywhere|anything|something|this|these|if|when|grab|sit|take|visit|our|your|first|so|just a cup of|cup of|or less|see|hello|thanks|fresh" +
  "|hauptgericht|hauptgerichte|hauptspeise|main course|main courses|main dish|hoofdgerecht|hoofdgerechten|plat principal" +
  "|één|ergens|iemand|mag|mogen|kunnen|onze|vers|verse|eerst|bezoeken|hallo" +
  "|voudrait|voudrions|voir|par|aller|visiter|quelque part|frais|fraîche|notre|nos|bonjour|merci" +
  "|where|what|which|who|how|is|are|there|can|could|i|we|me|us|my|a|an|the|to|for|of|and|or|with|some|any|that|has|have|having|please|find|show|looking|look|want|need|would|like|get|good|great|nice|best|decent|place|places|spot|spots|somewhere|somebody|on|do|does|takes|allows|offer|prendre|you|it|its|be|go|serves|sells|sell|serve|serving|offers|also|still|just|from|by|at|allowed|friendly|shop|store|option|options|buy" +
  "|waar|wat|welke|kan|kun|ik|we|wij|er|een|het|de|met|en|of|voor|van|ook|nog|mijn|zoek|zoeken|vind|goede|goed|leuke|leuk|lekker|lekkere|beste|plek|is|zijn|die|dat|te|om|aan|op|wil|graag|heeft|hebben|kopen|winkel" +
  "|où|là|ou|quel|quelle|quels|quelles|est|sont|il|y|a|je|on|nous|un|une|le|la|les|l|d|du|de|des|et|avec|pour|peut|peux|puis|trouver|trouve|cherche|bon|bonne|bons|bonnes|beau|belle|meilleur|meilleure|endroit|qui|que|à|au|aux|en|mon|ma|mes|veux|voudrais|encore|aussi|ouvre|magasin|acheter";

/** "and with a terrace?": the start of a question that goes on from the one before. */
export const GO_ON =
  "und|aber|nur|lieber|oder|doch lieber|und was|was ist mit|and|but|only|rather|or|what about|how about|en|maar|liever|alleen|et|mais|plutôt|seulement";
/** "gerne mit Terrasse": a wish that isn't a must. */
export const IDEALLY =
  "wenn s geht|falls möglich|wäre schön|wäre nett|would be nice|would be great|if you can|als het kan|als het kan graag|het liefst|si c est possible|gerne mit|am liebsten|am besten|wenn möglich|möglichst|idealerweise|ideally|if possible|preferably|liefst|bij voorkeur|zo mogelijk|si possible|de préférence|idéalement";

package org.openwebmap.app.core.text

/*
 * Human labels for OSM tag values (place types, cuisines) and place attributes, a port of the
 * web app's place/osmLabels.ts (the tables are copied from there: keep both in step). Unknown values fall back to a humanised form of the raw
 * value in English and are left out in the other languages (an English word in a German list
 * looks broken).
 */

private val KINDS: Map<String, Map<String, String>> = mapOf(
    "restaurant" to mapOf("en" to "Restaurant", "de" to "Restaurant", "nl" to "Restaurant", "fr" to "Restaurant"),
    "fast_food" to mapOf("en" to "Fast food", "de" to "Imbiss", "nl" to "Snackbar", "fr" to "Restauration rapide"),
    "cafe" to mapOf("en" to "Café", "de" to "Café", "nl" to "Café", "fr" to "Café"),
    "bar" to mapOf("en" to "Bar", "de" to "Bar", "nl" to "Bar", "fr" to "Bar"),
    "pub" to mapOf("en" to "Pub", "de" to "Kneipe", "nl" to "Kroeg", "fr" to "Pub"),
    "biergarten" to mapOf("en" to "Beer garden", "de" to "Biergarten", "nl" to "Biertuin", "fr" to "Brasserie en plein air"),
    "ice_cream" to mapOf("en" to "Ice cream", "de" to "Eisdiele", "nl" to "IJssalon", "fr" to "Glacier"),
    "food_court" to mapOf("en" to "Food court", "de" to "Food Court", "nl" to "Foodcourt", "fr" to "Aire de restauration"),
    "bakery" to mapOf("en" to "Bakery", "de" to "Bäckerei", "nl" to "Bakkerij", "fr" to "Boulangerie"),
    "supermarket" to mapOf("en" to "Supermarket", "de" to "Supermarkt", "nl" to "Supermarkt", "fr" to "Supermarché"),
    "convenience" to mapOf("en" to "Convenience store", "de" to "Lebensmittelgeschäft", "nl" to "Buurtwinkel", "fr" to "Supérette"),
    "pharmacy" to mapOf("en" to "Pharmacy", "de" to "Apotheke", "nl" to "Apotheek", "fr" to "Pharmacie"),
    "chemist" to mapOf("en" to "Drugstore", "de" to "Drogerie", "nl" to "Drogisterij", "fr" to "Droguerie"),
    "fuel" to mapOf("en" to "Gas station", "de" to "Tankstelle", "nl" to "Tankstation", "fr" to "Station-service"),
    "charging_station" to mapOf("en" to "Charging station", "de" to "Ladestation", "nl" to "Laadstation", "fr" to "Borne de recharge"),
    "parking" to mapOf("en" to "Parking", "de" to "Parkplatz", "nl" to "Parkeerplaats", "fr" to "Parking"),
    "hotel" to mapOf("en" to "Hotel", "de" to "Hotel", "nl" to "Hotel", "fr" to "Hôtel"),
    "hostel" to mapOf("en" to "Hostel", "de" to "Hostel", "nl" to "Hostel", "fr" to "Auberge de jeunesse"),
    "guest_house" to mapOf("en" to "Guest house", "de" to "Pension", "nl" to "Pension", "fr" to "Maison d'hôtes"),
    "museum" to mapOf("en" to "Museum", "de" to "Museum", "nl" to "Museum", "fr" to "Musée"),
    "place_of_worship" to mapOf("en" to "Place of worship", "de" to "Gotteshaus", "nl" to "Gebedshuis", "fr" to "Lieu de culte"),
    "attraction" to mapOf("en" to "Attraction", "de" to "Sehenswürdigkeit", "nl" to "Bezienswaardigheid", "fr" to "Attraction"),
    "hospital" to mapOf("en" to "Hospital", "de" to "Krankenhaus", "nl" to "Ziekenhuis", "fr" to "Hôpital"),
    "station" to mapOf("en" to "Station", "de" to "Bahnhof", "nl" to "Station", "fr" to "Gare"),
    "railway_station" to mapOf("en" to "Railway station", "de" to "Bahnhof", "nl" to "Station", "fr" to "Gare"),
    "train_station" to mapOf("en" to "Railway station", "de" to "Bahnhof", "nl" to "Station", "fr" to "Gare"),
    "bus_station" to mapOf("en" to "Bus station", "de" to "Busbahnhof", "nl" to "Busstation", "fr" to "Gare routière"),
    "pier" to mapOf("en" to "Pier", "de" to "Seebrücke", "nl" to "Pier", "fr" to "Jetée"),
    "board" to mapOf("en" to "Information board", "de" to "Infotafel", "nl" to "Informatiebord", "fr" to "Panneau d'information"),
    "house" to mapOf("en" to "House", "de" to "Haus", "nl" to "Huis", "fr" to "Maison"),
    "residential" to mapOf("en" to "Street", "de" to "Straße", "nl" to "Straat", "fr" to "Rue"),
    "living_street" to mapOf("en" to "Street", "de" to "Spielstraße", "nl" to "Woonerf", "fr" to "Zone de rencontre"),
    "pedestrian" to mapOf("en" to "Pedestrian street", "de" to "Fußgängerzone", "nl" to "Voetgangersgebied", "fr" to "Rue piétonne"),
    "primary" to mapOf("en" to "Main road", "de" to "Hauptstraße", "nl" to "Hoofdweg", "fr" to "Route principale"),
    "secondary" to mapOf("en" to "Road", "de" to "Straße", "nl" to "Weg", "fr" to "Route"),
    "tertiary" to mapOf("en" to "Road", "de" to "Straße", "nl" to "Weg", "fr" to "Route"),
    "unclassified" to mapOf("en" to "Road", "de" to "Straße", "nl" to "Weg", "fr" to "Route"),
    "motorway" to mapOf("en" to "Motorway", "de" to "Autobahn", "nl" to "Snelweg", "fr" to "Autoroute"),
    "city" to mapOf("en" to "City", "de" to "Stadt", "nl" to "Stad", "fr" to "Ville"),
    "town" to mapOf("en" to "Town", "de" to "Stadt", "nl" to "Stad", "fr" to "Ville"),
    "village" to mapOf("en" to "Village", "de" to "Dorf", "nl" to "Dorp", "fr" to "Village"),
    "tram_stop" to mapOf("en" to "Tram stop", "de" to "Straßenbahnhaltestelle", "nl" to "Tramhalte", "fr" to "Arrêt de tram"),
    "bus_stop" to mapOf("en" to "Bus stop", "de" to "Bushaltestelle", "nl" to "Bushalte", "fr" to "Arrêt de bus"),
    "platform" to mapOf("en" to "Platform", "de" to "Bahnsteig", "nl" to "Perron", "fr" to "Quai"),
    "stop_position" to mapOf("en" to "Stop", "de" to "Haltestelle", "nl" to "Halte", "fr" to "Arrêt"),
    "halt" to mapOf("en" to "Railway halt", "de" to "Haltepunkt", "nl" to "Stopplaats", "fr" to "Halte ferroviaire"),
    "subway_entrance" to mapOf("en" to "Metro entrance", "de" to "U-Bahn-Eingang", "nl" to "Metro-ingang", "fr" to "Entrée de métro"),
    "atm" to mapOf("en" to "Cash machine", "de" to "Geldautomat", "nl" to "Pinautomaat", "fr" to "Distributeur"),
    "toilets" to mapOf("en" to "Toilets", "de" to "Toiletten", "nl" to "Toiletten", "fr" to "Toilettes"),
    "post_office" to mapOf("en" to "Post office", "de" to "Postfiliale", "nl" to "Postkantoor", "fr" to "Bureau de poste"),
    "post_box" to mapOf("en" to "Post box", "de" to "Briefkasten", "nl" to "Brievenbus", "fr" to "Boîte aux lettres"),
    "bank" to mapOf("en" to "Bank", "de" to "Bank", "nl" to "Bank", "fr" to "Banque"),
    "viewpoint" to mapOf("en" to "Viewpoint", "de" to "Aussichtspunkt", "nl" to "Uitzichtpunt", "fr" to "Point de vue"),
    "artwork" to mapOf("en" to "Artwork", "de" to "Kunstwerk", "nl" to "Kunstwerk", "fr" to "Œuvre d'art"),
    "monument" to mapOf("en" to "Monument", "de" to "Denkmal", "nl" to "Monument", "fr" to "Monument"),
    "memorial" to mapOf("en" to "Memorial", "de" to "Gedenkstätte", "nl" to "Gedenkteken", "fr" to "Mémorial"),
    "castle" to mapOf("en" to "Castle", "de" to "Burg", "nl" to "Kasteel", "fr" to "Château"),
    "townhall" to mapOf("en" to "Town hall", "de" to "Rathaus", "nl" to "Stadhuis", "fr" to "Hôtel de ville"),
    "library" to mapOf("en" to "Library", "de" to "Bibliothek", "nl" to "Bibliotheek", "fr" to "Bibliothèque"),
    "school" to mapOf("en" to "School", "de" to "Schule", "nl" to "School", "fr" to "École"),
    "university" to mapOf("en" to "University", "de" to "Universität", "nl" to "Universiteit", "fr" to "Université"),
    "clinic" to mapOf("en" to "Clinic", "de" to "Klinik", "nl" to "Kliniek", "fr" to "Clinique"),
    "doctors" to mapOf("en" to "Doctor", "de" to "Arztpraxis", "nl" to "Huisarts", "fr" to "Médecin"),
    "dentist" to mapOf("en" to "Dentist", "de" to "Zahnarzt", "nl" to "Tandarts", "fr" to "Dentiste"),
    // offices and healthcare places of the map's extra POI layer
    "doctor" to mapOf("en" to "Doctor", "de" to "Arzt", "nl" to "Arts", "fr" to "Médecin"),
    "physiotherapist" to mapOf("en" to "Physiotherapist", "de" to "Physiotherapie", "nl" to "Fysiotherapeut", "fr" to "Kinésithérapeute"),
    "psychotherapist" to mapOf("en" to "Psychotherapist", "de" to "Psychotherapie", "nl" to "Psychotherapeut", "fr" to "Psychothérapeute"),
    "lawyer" to mapOf("en" to "Lawyer", "de" to "Rechtsanwalt", "nl" to "Advocaat", "fr" to "Avocat"),
    "notary" to mapOf("en" to "Notary", "de" to "Notar", "nl" to "Notaris", "fr" to "Notaire"),
    "insurance" to mapOf("en" to "Insurance", "de" to "Versicherung", "nl" to "Verzekering", "fr" to "Assurance"),
    "tax_advisor" to mapOf("en" to "Tax advisor", "de" to "Steuerberater", "nl" to "Belastingadviseur", "fr" to "Conseiller fiscal"),
    "accountant" to mapOf("en" to "Accountant", "de" to "Buchhaltung", "nl" to "Boekhouder", "fr" to "Comptable"),
    "company" to mapOf("en" to "Company", "de" to "Firma", "nl" to "Bedrijf", "fr" to "Entreprise"),
    "government" to mapOf("en" to "Government office", "de" to "Behörde", "nl" to "Overheidsinstantie", "fr" to "Administration"),
    "estate_agent" to mapOf("en" to "Estate agent", "de" to "Immobilienmakler", "nl" to "Makelaar", "fr" to "Agence immobilière"),
    "employment_agency" to mapOf("en" to "Employment agency", "de" to "Arbeitsvermittlung", "nl" to "Uitzendbureau", "fr" to "Agence pour l'emploi"),
    "it" to mapOf("en" to "IT company", "de" to "IT-Dienstleister", "nl" to "IT-bedrijf", "fr" to "Entreprise informatique"),
    "architect" to mapOf("en" to "Architect", "de" to "Architekt", "nl" to "Architect", "fr" to "Architecte"),
    // firms and trades (also Overture's, scripts/data/overture-categories.ts)
    "telecommunication" to mapOf("en" to "Telecommunications company", "de" to "Telekommunikationsanbieter", "nl" to "Telecombedrijf", "fr" to "Opérateur télécom"),
    "energy_supplier" to mapOf("en" to "Energy supplier", "de" to "Energieversorger", "nl" to "Energieleverancier", "fr" to "Fournisseur d'énergie"),
    "engineer" to mapOf("en" to "Engineering office", "de" to "Ingenieurbüro", "nl" to "Ingenieursbureau", "fr" to "Bureau d'ingénieurs"),
    "graphic_design" to mapOf("en" to "Graphic design", "de" to "Grafikdesign", "nl" to "Grafisch ontwerp", "fr" to "Graphisme"),
    "advertising_agency" to mapOf("en" to "Advertising agency", "de" to "Werbeagentur", "nl" to "Reclamebureau", "fr" to "Agence de publicité"),
    "consulting" to mapOf("en" to "Consultancy", "de" to "Unternehmensberatung", "nl" to "Adviesbureau", "fr" to "Cabinet de conseil"),
    "translator" to mapOf("en" to "Translator", "de" to "Übersetzungsbüro", "nl" to "Vertaalbureau", "fr" to "Traducteur"),
    "financial" to mapOf("en" to "Financial services", "de" to "Finanzdienstleister", "nl" to "Financiële dienstverlening", "fr" to "Services financiers"),
    "property_management" to mapOf("en" to "Property management", "de" to "Hausverwaltung", "nl" to "Vastgoedbeheer", "fr" to "Gestion immobilière"),
    "surveyor" to mapOf("en" to "Surveyor", "de" to "Vermessungsbüro", "nl" to "Landmeter", "fr" to "Géomètre"),
    "publisher" to mapOf("en" to "Publisher", "de" to "Verlag", "nl" to "Uitgeverij", "fr" to "Maison d'édition"),
    "logistics" to mapOf("en" to "Logistics", "de" to "Spedition", "nl" to "Logistiek bedrijf", "fr" to "Logistique"),
    "construction_company" to mapOf("en" to "Construction company", "de" to "Bauunternehmen", "nl" to "Bouwbedrijf", "fr" to "Entreprise de construction"),
    "wholesale" to mapOf("en" to "Wholesale", "de" to "Großhandel", "nl" to "Groothandel", "fr" to "Commerce de gros"),
    "interior_decoration" to mapOf("en" to "Interior decoration", "de" to "Raumausstattung", "nl" to "Woninginrichting", "fr" to "Décoration intérieure"),
    "kitchen" to mapOf("en" to "Kitchen studio", "de" to "Küchenstudio", "nl" to "Keukenzaak", "fr" to "Cuisiniste"),
    "builder" to mapOf("en" to "Builder", "de" to "Bauhandwerk", "nl" to "Aannemer", "fr" to "Entreprise du bâtiment"),
    "electrician" to mapOf("en" to "Electrician", "de" to "Elektriker", "nl" to "Elektricien", "fr" to "Électricien"),
    "carpenter" to mapOf("en" to "Carpenter", "de" to "Zimmerei", "nl" to "Timmerman", "fr" to "Charpentier"),
    "painter" to mapOf("en" to "Painter and decorator", "de" to "Maler", "nl" to "Schilder", "fr" to "Peintre en bâtiment"),
    "hvac" to mapOf("en" to "Heating and air conditioning", "de" to "Heizung und Klima", "nl" to "Verwarming en klimaat", "fr" to "Chauffage et climatisation"),
    "roofer" to mapOf("en" to "Roofer", "de" to "Dachdecker", "nl" to "Dakdekker", "fr" to "Couvreur"),
    "plumber" to mapOf("en" to "Plumber", "de" to "Sanitärinstallateur", "nl" to "Loodgieter", "fr" to "Plombier"),
    "tiler" to mapOf("en" to "Tiler", "de" to "Fliesenleger", "nl" to "Tegelzetter", "fr" to "Carreleur"),
    "gardener" to mapOf("en" to "Gardener", "de" to "Garten- und Landschaftsbau", "nl" to "Hovenier", "fr" to "Paysagiste"),
    "coworking" to mapOf("en" to "Coworking space", "de" to "Coworking-Space", "nl" to "Coworkingruimte", "fr" to "Espace de coworking"),
    "police" to mapOf("en" to "Police", "de" to "Polizei", "nl" to "Politie", "fr" to "Police"),
    "fire_station" to mapOf("en" to "Fire station", "de" to "Feuerwache", "nl" to "Brandweerkazerne", "fr" to "Caserne de pompiers"),
    "bicycle_parking" to mapOf("en" to "Bicycle parking", "de" to "Fahrradparkplatz", "nl" to "Fietsenstalling", "fr" to "Parking vélos"),
    "bicycle_rental" to mapOf("en" to "Bike rental", "de" to "Fahrradverleih", "nl" to "Fietsverhuur", "fr" to "Location de vélos"),
    "taxi" to mapOf("en" to "Taxi rank", "de" to "Taxistand", "nl" to "Taxistandplaats", "fr" to "Station de taxis"),
    "ferry_terminal" to mapOf("en" to "Ferry terminal", "de" to "Fähranleger", "nl" to "Veerhaven", "fr" to "Embarcadère"),
    "park" to mapOf("en" to "Park", "de" to "Park", "nl" to "Park", "fr" to "Parc"),
    "playground" to mapOf("en" to "Playground", "de" to "Spielplatz", "nl" to "Speeltuin", "fr" to "Aire de jeux"),
    "zoo" to mapOf("en" to "Zoo", "de" to "Zoo", "nl" to "Dierentuin", "fr" to "Zoo"),
    "gallery" to mapOf("en" to "Gallery", "de" to "Galerie", "nl" to "Galerie", "fr" to "Galerie"),
    "theme_park" to mapOf("en" to "Theme park", "de" to "Freizeitpark", "nl" to "Pretpark", "fr" to "Parc d'attractions"),
    "aquarium" to mapOf("en" to "Aquarium", "de" to "Aquarium", "nl" to "Aquarium", "fr" to "Aquarium"),
    "theatre" to mapOf("en" to "Theatre", "de" to "Theater", "nl" to "Theater", "fr" to "Théâtre"),
    "cinema" to mapOf("en" to "Cinema", "de" to "Kino", "nl" to "Bioscoop", "fr" to "Cinéma"),
    "camp_site" to mapOf("en" to "Campsite", "de" to "Campingplatz", "nl" to "Camping", "fr" to "Camping"),
)

private val CUISINES: Map<String, Map<String, String>> = mapOf(
    "regional" to mapOf("en" to "Regional", "de" to "Regional", "nl" to "Regionaal", "fr" to "Régionale"),
    "german" to mapOf("en" to "German", "de" to "Deutsch", "nl" to "Duits", "fr" to "Allemande"),
    "italian" to mapOf("en" to "Italian", "de" to "Italienisch", "nl" to "Italiaans", "fr" to "Italienne"),
    "pizza" to mapOf("en" to "Pizza", "de" to "Pizza", "nl" to "Pizza", "fr" to "Pizza"),
    "chinese" to mapOf("en" to "Chinese", "de" to "Chinesisch", "nl" to "Chinees", "fr" to "Chinoise"),
    "asian" to mapOf("en" to "Asian", "de" to "Asiatisch", "nl" to "Aziatisch", "fr" to "Asiatique"),
    "japanese" to mapOf("en" to "Japanese", "de" to "Japanisch", "nl" to "Japans", "fr" to "Japonaise"),
    "sushi" to mapOf("en" to "Sushi", "de" to "Sushi", "nl" to "Sushi", "fr" to "Sushi"),
    "thai" to mapOf("en" to "Thai", "de" to "Thailändisch", "nl" to "Thais", "fr" to "Thaïlandaise"),
    "vietnamese" to mapOf("en" to "Vietnamese", "de" to "Vietnamesisch", "nl" to "Vietnamees", "fr" to "Vietnamienne"),
    "indian" to mapOf("en" to "Indian", "de" to "Indisch", "nl" to "Indiaas", "fr" to "Indienne"),
    "turkish" to mapOf("en" to "Turkish", "de" to "Türkisch", "nl" to "Turks", "fr" to "Turque"),
    "kebab" to mapOf("en" to "Kebab", "de" to "Döner", "nl" to "Kebab", "fr" to "Kebab"),
    "greek" to mapOf("en" to "Greek", "de" to "Griechisch", "nl" to "Grieks", "fr" to "Grecque"),
    "french" to mapOf("en" to "French", "de" to "Französisch", "nl" to "Frans", "fr" to "Française"),
    "spanish" to mapOf("en" to "Spanish", "de" to "Spanisch", "nl" to "Spaans", "fr" to "Espagnole"),
    "mexican" to mapOf("en" to "Mexican", "de" to "Mexikanisch", "nl" to "Mexicaans", "fr" to "Mexicaine"),
    "american" to mapOf("en" to "American", "de" to "Amerikanisch", "nl" to "Amerikaans", "fr" to "Américaine"),
    "burger" to mapOf("en" to "Burgers", "de" to "Burger", "nl" to "Hamburgers", "fr" to "Burgers"),
    "steak_house" to mapOf("en" to "Steakhouse", "de" to "Steakhaus", "nl" to "Steakhouse", "fr" to "Grill"),
    "seafood" to mapOf("en" to "Seafood", "de" to "Fisch & Meeresfrüchte", "nl" to "Vis", "fr" to "Fruits de mer"),
    "vegan" to mapOf("en" to "Vegan", "de" to "Vegan", "nl" to "Veganistisch", "fr" to "Végane"),
    "vegetarian" to mapOf("en" to "Vegetarian", "de" to "Vegetarisch", "nl" to "Vegetarisch", "fr" to "Végétarienne"),
    "coffee_shop" to mapOf("en" to "Coffee", "de" to "Kaffee", "nl" to "Koffie", "fr" to "Café"),
    "cake" to mapOf("en" to "Cake", "de" to "Kuchen", "nl" to "Gebak", "fr" to "Pâtisserie"),
    "ice_cream" to mapOf("en" to "Ice cream", "de" to "Eis", "nl" to "IJs", "fr" to "Glaces"),
    "dutch" to mapOf("en" to "Dutch", "de" to "Niederländisch", "nl" to "Nederlands", "fr" to "Néerlandaise"),
    "international" to mapOf("en" to "International", "de" to "International", "nl" to "Internationaal", "fr" to "Internationale"),
    "lebanese" to mapOf("en" to "Lebanese", "de" to "Libanesisch", "nl" to "Libanees", "fr" to "Libanaise"),
    "korean" to mapOf("en" to "Korean", "de" to "Koreanisch", "nl" to "Koreaans", "fr" to "Coréenne"),
)

private val ATTRIBUTES: Map<String, Map<String, String>> = mapOf(
    "vegetarian" to mapOf("en" to "Vegetarian options", "de" to "Vegetarische Gerichte", "nl" to "Vegetarische opties", "fr" to "Options végétariennes"),
    "vegetarianOnly" to mapOf("en" to "Vegetarian", "de" to "Rein vegetarisch", "nl" to "Volledig vegetarisch", "fr" to "Végétarien"),
    "vegan" to mapOf("en" to "Vegan options", "de" to "Vegane Gerichte", "nl" to "Veganistische opties", "fr" to "Options véganes"),
    "veganOnly" to mapOf("en" to "Vegan", "de" to "Rein vegan", "nl" to "Volledig veganistisch", "fr" to "Végane"),
    "glutenFree" to mapOf("en" to "Gluten-free options", "de" to "Glutenfrei", "nl" to "Glutenvrij", "fr" to "Options sans gluten"),
    "outdoor" to mapOf("en" to "Outdoor seating", "de" to "Außenplätze", "nl" to "Terras", "fr" to "Terrasse"),
    "takeaway" to mapOf("en" to "Takeaway", "de" to "Zum Mitnehmen", "nl" to "Afhalen", "fr" to "À emporter"),
    "takeawayOnly" to mapOf("en" to "Takeaway only", "de" to "Nur zum Mitnehmen", "nl" to "Alleen afhalen", "fr" to "Uniquement à emporter"),
    "delivery" to mapOf("en" to "Delivery", "de" to "Lieferung", "nl" to "Bezorging", "fr" to "Livraison"),
    "deliveryOnly" to mapOf("en" to "Delivery only", "de" to "Nur Lieferung", "nl" to "Alleen bezorging", "fr" to "Livraison uniquement"),
    "wifi" to mapOf("en" to "Wi-Fi", "de" to "WLAN", "nl" to "Wifi", "fr" to "Wi-Fi"),
    "wifiFree" to mapOf("en" to "Free Wi-Fi", "de" to "Kostenloses WLAN", "nl" to "Gratis wifi", "fr" to "Wi-Fi gratuit"),
    "cards" to mapOf("en" to "Cards accepted", "de" to "Kartenzahlung", "nl" to "Pinnen mogelijk", "fr" to "Cartes acceptées"),
    "cashOnly" to mapOf("en" to "Cash only", "de" to "Nur Barzahlung", "nl" to "Alleen contant", "fr" to "Espèces uniquement"),
    "noCash" to mapOf("en" to "No cash", "de" to "Keine Barzahlung", "nl" to "Geen contant geld", "fr" to "Pas d'espèces"),
    "nonSmoking" to mapOf("en" to "Non-smoking", "de" to "Nichtraucher", "nl" to "Rookvrij", "fr" to "Non-fumeur"),
    "toilets" to mapOf("en" to "Toilets", "de" to "Toiletten", "nl" to "Toiletten", "fr" to "Toilettes"),
    "reservation" to mapOf("en" to "Reservations accepted", "de" to "Reservierung möglich", "nl" to "Reserveren mogelijk", "fr" to "Réservation possible"),
    "reservationRecommended" to mapOf("en" to "Reservation recommended", "de" to "Reservierung empfohlen", "nl" to "Reserveren aanbevolen", "fr" to "Réservation conseillée"),
    "reservationRequired" to mapOf("en" to "Reservation required", "de" to "Reservierung nötig", "nl" to "Reserveren verplicht", "fr" to "Réservation obligatoire"),
    "noReservation" to mapOf("en" to "No reservations", "de" to "Keine Reservierung", "nl" to "Niet reserveren", "fr" to "Sans réservation"),
    "dogs" to mapOf("en" to "Dogs welcome", "de" to "Hunde erlaubt", "nl" to "Honden welkom", "fr" to "Chiens acceptés"),
    "dogsLeashed" to mapOf("en" to "Dogs on a lead", "de" to "Hunde an der Leine", "nl" to "Honden aan de lijn", "fr" to "Chiens tenus en laisse"),
    "dogsOutside" to mapOf("en" to "Dogs outside only", "de" to "Hunde nur draußen", "nl" to "Honden alleen buiten", "fr" to "Chiens en extérieur uniquement"),
    "noDogs" to mapOf("en" to "No dogs", "de" to "Keine Hunde", "nl" to "Geen honden", "fr" to "Chiens interdits"),
    "changingTable" to mapOf("en" to "Baby changing table", "de" to "Wickeltisch", "nl" to "Luiertafel", "fr" to "Table à langer"),
)

/** The label in [language]: from its own table, else from [moreLabels], else in English. */
internal fun labelIn(language: String, labels: Map<String, String>, key: String): String =
    labels[language] ?: moreLabels(language)?.get(key) ?: labels.getValue("en")

private fun humanize(value: String): String {
    val text = value.replace("_", " ").trim()
    return text.replaceFirstChar { it.uppercaseChar() }
}

/** "amenity=fast_food" → "Imbiss" */
fun kindLabel(category: String?, language: String): String? {
    val value = category?.split("=")?.getOrNull(1)
    if (value.isNullOrEmpty() || value == "yes") return null
    KINDS[value]?.let { return labelIn(language, it, "kind.$value") }
    // boundary=political, place=… etc. say nothing useful; other languages get no raw English
    if (language in setOf("de", "nl", "fr") || moreLabels(language) != null || Regex("^(political|administrative|yes|no)$").matches(value)) return null
    return humanize(value)
}

/** "regional;german" → "Regional, Deutsch" */
fun cuisineLabel(cuisine: String?, language: String): String? {
    if (cuisine.isNullOrEmpty()) return null
    return cuisine.split(";").map { it.trim() }.filter { it.isNotEmpty() }.take(3)
        .joinToString(", ") { c -> CUISINES[c]?.let { labelIn(language, it, "cuisine.$c") } ?: humanize(c) }
        .ifEmpty { null }
}

/** One notable feature of a place: `icon` is the web app's icon name. */
data class Attribute(val key: String, val icon: String, val label: String)

/** Notable features of a place from its OSM tags, most useful first. */
fun placeAttributes(tags: Map<String, String>, language: String, hasReservationLink: Boolean = false): List<Attribute> {
    val out = ArrayList<Attribute>()
    fun add(key: String, icon: String) {
        out += Attribute(key, icon, labelIn(language, ATTRIBUTES.getValue(key), "attribute.$key"))
    }
    fun yes(v: String?) = v == "yes" || v == "limited" || v == "designated"

    if (tags["diet:vegan"] == "only") add("veganOnly", "leaf")
    else if (yes(tags["diet:vegan"])) add("vegan", "leaf")
    if (tags["diet:vegetarian"] == "only") add("vegetarianOnly", "leaf")
    else if (yes(tags["diet:vegetarian"])) add("vegetarian", "leaf")
    if (yes(tags["diet:gluten_free"])) add("glutenFree", "leaf")
    // yes, or where: terrace, garden, sidewalk, pedestrian_zone, …
    tags["outdoor_seating"]?.let { if (it.isNotEmpty() && it != "no") add("outdoor", "sun") }
    if (tags["takeaway"] == "only") add("takeawayOnly", "bag")
    else if (yes(tags["takeaway"])) add("takeaway", "bag")
    // yes, or the hours it delivers ("Mo-Su 17:00-22:00")
    if (tags["delivery"] == "only") add("deliveryOnly", "bike")
    else if (yes(tags["delivery"]) || tags["delivery"].orEmpty().any { it.isDigit() }) add("delivery", "bike")
    when (tags["reservation"]) {
        "required" -> add("reservationRequired", "calendar")
        "recommended" -> add("reservationRecommended", "calendar")
        "yes" -> add("reservation", "calendar")
        "no" -> add("noReservation", "calendar")
        null -> if (hasReservationLink) add("reservation", "calendar")
    }
    if (tags["internet_access"] in setOf("wlan", "yes", "wifi")) add(if (tags["internet_access:fee"] == "no") "wifiFree" else "wifi", "wifi")
    val cards = yes(tags["payment:credit_cards"]) || yes(tags["payment:debit_cards"]) || yes(tags["payment:contactless"])
    if (cards) add("cards", "card")
    if (tags["payment:cash"] == "no") {
        add("noCash", "card")
    } else if (!cards && (tags["payment:credit_cards"] == "no" || tags["payment:debit_cards"] == "no") && yes(tags["payment:cash"])) {
        add("cashOnly", "card")
    }
    if (tags["smoking"] == "no") add("nonSmoking", "info")
    when (tags["dog"]) {
        "leashed" -> add("dogsLeashed", "paw")
        "outside" -> add("dogsOutside", "paw")
        "no" -> add("noDogs", "paw")
        "yes", "limited", "designated", "unleashed" -> add("dogs", "paw")
    }
    if (yes(tags["changing_table"])) add("changingTable", "baby")
    return out
}

private val SERVES_FOOD = Regex("^amenity=(restaurant|cafe|fast_food|bar|pub|biergarten|ice_cream|food_court)$")

/** Restaurants, cafés, bars and the like: the places a menu link belongs to. */
fun servesFood(category: String?): Boolean = category != null && SERVES_FOOD.matches(category)

private val HTTP_URL = Regex("^https?://[^\\s/]+.*", RegexOption.IGNORE_CASE)
private val BARE_DOMAIN = Regex("^[\\w-]+(\\.[\\w-]+)+(/\\S*)?$")

/** A web address from a tag: http(s), or a bare domain ("example.com/karte"); else null. */
fun webUrl(value: String?): String? {
    val v = value?.substringBefore(';')?.trim()
    if (v.isNullOrEmpty()) return null
    if (HTTP_URL.matches(v)) return v
    if (BARE_DOMAIN.matches(v)) return "https://$v"
    return null
}

/** The link to a place's menu, if it is mapped: `website:menu` (web: osmLabels.ts `menuUrl`). */
fun menuUrl(tags: Map<String, String>): String? = webUrl(tags["website:menu"])

/**
 * The texts of the page /coverage (coverage-page.ts), in the six full languages
 * (docs/i18n.md). Machine translations but English and German. `{…}` is filled in.
 */
import type { Topic } from "./coverage-page.ts";

export interface CoverageTexts {
  title: string;
  description: string;
  lead: string;
  islands: string;
  /** Before and after the map's date is known. */
  mapDate: string;
  mapLater: string;
  country: string;
  allCountries: string;
  byCountry: string;
  byTopic: string;
  /** What every country has. */
  basics: string;
  whole: string;
  part: string;
  none: string;
  wholeList: string;
  partList: string;
  noneElse: string;
  /** Where a part is: a list of places. */
  only: string;
  /** The freshness of a feed: a time as in "3 minutes ago". */
  updated: string;
  timetableFiles: string;
  quiet: string;
  quietFrom: string;
  quietSome: string;
  more: string;
  timetableList: string;
  details: string;
  missing: string;
  legal: string;
  privacy: string;
  languages: string;
  topics: Record<Topic, { name: string; about: string; part?: string }>;
  notes: Record<"noTrains" | "noCities" | "some" | "noticesOnly" | "noStates", string>;
  /** Of the names in scripts/data/coverage.ts. One that isn't here shows as it is there. */
  places: Record<string, string>;
}

export const TEXTS = {
  en: {
    title: "What works where",
    description:
      "Which countries have timetables, live delays, live traffic, charging stations, fuel prices and weather warnings in OpenWebMap, and how fresh the data is.",
    lead: "The map, search and routes by car, by bike and on foot work in all {n} countries. The rest depends on what each country publishes as open data.",
    islands:
      "Overseas territories and islands far from the mainland, such as the Canaries, the Azores and Madeira, aren’t included.",
    mapDate: "Map data from {date}.",
    mapLater:
      "What is changed in OpenStreetMap later appears with the next update, usually once a month.",
    country: "Country",
    allCountries: "All countries",
    byCountry: "By country",
    byTopic: "By topic",
    basics: "Map, search and routes",
    whole: "Yes",
    part: "Partly",
    none: "No",
    wholeList: "Whole country:",
    partList: "Partly:",
    noneElse: "Not in the other countries.",
    only: "Only: {places}",
    updated: "Updated {time}",
    timetableFiles: "The operators’ files are from {date}",
    quiet: "No current data at the moment",
    quietFrom: "No current data at the moment from: {names}",
    quietSome: "No current data at the moment from some of the sources",
    more: "More",
    timetableList: "Whose timetables these are, and from which day",
    details: "All sources in detail (English)",
    missing: "Something is wrong or missing? Tell us on GitHub",
    legal: "Legal notice",
    privacy: "Privacy",
    languages: "Languages",
    topics: {
      Timetables: {
        name: "Public transport timetables",
        about:
          "Trains, buses, trams and metros. Some long-distance coaches and trains across borders are shown in other countries too.",
      },
      Delays: {
        name: "Live delays",
        about: "Whether a train or bus is late, as its operator reports it.",
        part: "Only some operators",
      },
      "Shared bikes": {
        name: "Shared bikes, scooters and cars",
        about: "Where one is free right now, for trips together with public transport.",
        part: "Only some providers",
      },
      Closures: {
        name: "Closed roads and roadworks",
        about:
          "As road authorities report them. Routes avoid closed roads. Small streets are often missing.",
      },
      Speeds: {
        name: "Live traffic",
        about: "Measured speeds and jams, mostly on main roads. Routes take them into account.",
      },
      "Aerial photos": {
        name: "Aerial photos",
        about: "Sharp pictures from close up.",
        part: "Only some regions",
      },
      Charging: {
        name: "Available charging stations",
        about:
          "Whether a charger is free right now. Where charging stations are is on the map in every country.",
        part: "Only some say whether they are free",
      },
      "Fuel prices": {
        name: "Fuel prices",
        about: "What petrol and diesel cost at each station.",
        part: "Only the official maximum prices, not those of each station",
      },
      Parking: {
        name: "Free spaces in car parks",
        about: "How many spaces are free right now.",
        part: "Only some cities or car parks",
      },
      Air: { name: "Measured air quality", about: "The values of official measuring stations." },
      Warnings: {
        name: "Weather warnings",
        about: "Of the national weather service, for a place and along your route.",
        part: "Some warnings are missing",
      },
      "Rain radar": {
        name: "Rain radar",
        about: "Where it is raining right now.",
        part: "The radars don’t see all of the country",
      },
    },
    notes: {
      noTrains: "Only the local transport of some cities and regions, most trains are missing",
      noCities: "Most trains, but the buses, trams and metros of many cities are missing",
      some: "Only some regions, cities or operators",
      noticesOnly: "Only the operators’ notices, no delays",
      noStates: "Plugs and prices, but not whether one is free",
    },
    places: {},
  },
  de: {
    title: "Was funktioniert wo?",
    description:
      "In welchen Ländern OpenWebMap Fahrpläne, Verspätungen, Live-Verkehr, Ladesäulen, Spritpreise und Wetterwarnungen hat und wie aktuell die Daten sind.",
    lead: "Karte, Suche und Routen mit Auto, Fahrrad und zu Fuß funktionieren in allen {n} Ländern. Alles andere hängt davon ab, was ein Land als offene Daten veröffentlicht.",
    islands:
      "Überseegebiete und Inseln weit vor dem Festland wie die Kanaren, die Azoren und Madeira sind nicht dabei.",
    mapDate: "Kartendaten vom {date}.",
    mapLater:
      "Was danach in OpenStreetMap geändert wurde, erscheint mit der nächsten Aktualisierung, meist einmal im Monat.",
    country: "Land",
    allCountries: "Alle Länder",
    byCountry: "Nach Land",
    byTopic: "Nach Thema",
    basics: "Karte, Suche und Routen",
    whole: "Ja",
    part: "Teilweise",
    none: "Nein",
    wholeList: "Ganzes Land:",
    partList: "Teilweise:",
    noneElse: "In den anderen Ländern nicht.",
    only: "Nur: {places}",
    updated: "Aktualisiert {time}",
    timetableFiles: "Dateien der Betreiber: {date}",
    quiet: "Im Moment keine aktuellen Daten",
    quietFrom: "Im Moment keine aktuellen Daten von: {names}",
    quietSome: "Im Moment keine aktuellen Daten von einigen Quellen",
    more: "Mehr",
    timetableList: "Von wem die Fahrpläne sind und von welchem Tag",
    details: "Alle Quellen im Einzelnen (Englisch)",
    missing: "Etwas stimmt nicht oder fehlt? Sag es uns auf GitHub",
    legal: "Impressum",
    privacy: "Datenschutz",
    languages: "Sprachen",
    topics: {
      Timetables: {
        name: "Fahrpläne für Bus und Bahn",
        about:
          "Züge, Busse, Straßen- und U-Bahnen. Einige Fernbusse und Züge über die Grenze werden auch in anderen Ländern angezeigt.",
      },
      Delays: {
        name: "Verspätungen live",
        about: "Ob ein Zug oder Bus zu spät ist, wie es der Betreiber meldet.",
        part: "Nur manche Betreiber",
      },
      "Shared bikes": {
        name: "Leihräder, E-Scooter und Carsharing",
        about: "Wo gerade eines frei ist, für Wege zusammen mit Bus und Bahn.",
        part: "Nur manche Anbieter",
      },
      Closures: {
        name: "Sperrungen und Baustellen",
        about:
          "Wie die Straßenbehörden sie melden. Routen meiden gesperrte Straßen. Kleine Straßen fehlen oft.",
      },
      Speeds: {
        name: "Live-Verkehr",
        about:
          "Gemessene Geschwindigkeiten und Staus, vor allem auf großen Straßen. Routen berücksichtigen sie.",
      },
      "Aerial photos": {
        name: "Luftbilder",
        about: "Scharfe Bilder aus der Nähe.",
        part: "Nur manche Regionen",
      },
      Charging: {
        name: "Freie Ladesäulen",
        about:
          "Ob eine Ladesäule gerade frei ist. Wo Ladesäulen stehen, zeigt die Karte in jedem Land.",
        part: "Nur manche melden, ob sie frei sind",
      },
      "Fuel prices": {
        name: "Spritpreise",
        about: "Was Benzin und Diesel an jeder Tankstelle kosten.",
        part: "Nur die amtlichen Höchstpreise, nicht die der einzelnen Tankstellen",
      },
      Parking: {
        name: "Freie Plätze im Parkhaus",
        about: "Wie viele Plätze gerade frei sind.",
        part: "Nur manche Städte oder Parkhäuser",
      },
      Air: { name: "Gemessene Luftqualität", about: "Die Werte amtlicher Messstationen." },
      Warnings: {
        name: "Wetterwarnungen",
        about: "Vom Wetterdienst des Landes, für einen Ort und entlang deiner Route.",
        part: "Manche Warnungen fehlen",
      },
      "Rain radar": {
        name: "Regenradar",
        about: "Wo es gerade regnet.",
        part: "Die Radare sehen nicht das ganze Land",
      },
    },
    notes: {
      noTrains: "Nur der Nahverkehr einiger Städte und Regionen, die meisten Züge fehlen",
      noCities: "Die meisten Züge, aber Busse, Straßen- und U-Bahnen vieler Städte fehlen",
      some: "Nur manche Regionen, Städte oder Betreiber",
      noticesOnly: "Nur Meldungen der Betreiber, keine Verspätungen",
      noStates: "Stecker und Preise, aber nicht, ob eine frei ist",
    },
    places: {
      "Brenner motorway": "Brennerautobahn",
      Catalonia: "Katalonien",
      Flanders: "Flandern",
      Saxony: "Sachsen",
      Strasbourg: "Straßburg",
      motorways: "Autobahnen",
      "toll-free national roads": "mautfreie Nationalstraßen",
    },
  },
  nl: {
    title: "Wat werkt waar?",
    description:
      "In welke landen OpenWebMap dienstregelingen, vertragingen, live verkeer, laadpalen, brandstofprijzen en weerswaarschuwingen heeft, en hoe actueel de gegevens zijn.",
    lead: "De kaart, zoeken en routes met de auto, op de fiets en te voet werken in alle {n} landen. De rest hangt af van wat een land als open data publiceert.",
    islands:
      "Overzeese gebieden en eilanden ver van het vasteland, zoals de Canarische Eilanden, de Azoren en Madeira, horen er niet bij.",
    mapDate: "Kaartgegevens van {date}.",
    mapLater:
      "Wat daarna in OpenStreetMap is gewijzigd, verschijnt bij de volgende update, meestal eens per maand.",
    country: "Land",
    allCountries: "Alle landen",
    byCountry: "Per land",
    byTopic: "Per onderwerp",
    basics: "Kaart, zoeken en routes",
    whole: "Ja",
    part: "Deels",
    none: "Nee",
    wholeList: "Hele land:",
    partList: "Deels:",
    noneElse: "Niet in de andere landen.",
    only: "Alleen: {places}",
    updated: "Bijgewerkt: {time}",
    timetableFiles: "Bestanden van de vervoerders: {date}",
    quiet: "Op dit moment geen actuele gegevens",
    quietFrom: "Op dit moment geen actuele gegevens van: {names}",
    quietSome: "Op dit moment geen actuele gegevens van sommige bronnen",
    more: "Meer",
    timetableList: "Van wie de dienstregelingen zijn en van welke dag",
    details: "Alle bronnen in detail (Engels)",
    missing: "Klopt er iets niet of ontbreekt er iets? Laat het weten op GitHub",
    legal: "Colofon",
    privacy: "Privacy",
    languages: "Talen",
    topics: {
      Timetables: {
        name: "Dienstregelingen van het openbaar vervoer",
        about:
          "Treinen, bussen, trams en metro’s. Sommige langeafstandsbussen en internationale treinen worden ook in andere landen getoond.",
      },
      Delays: {
        name: "Live vertragingen",
        about: "Of een trein of bus te laat is, zoals de vervoerder het meldt.",
        part: "Alleen sommige vervoerders",
      },
      "Shared bikes": {
        name: "Deelfietsen, deelscooters en deelauto’s",
        about: "Waar er nu een vrij is, voor reizen samen met het openbaar vervoer.",
        part: "Alleen sommige aanbieders",
      },
      Closures: {
        name: "Afgesloten wegen en werkzaamheden",
        about:
          "Zoals wegbeheerders ze melden. Routes mijden afgesloten wegen. Kleine straten ontbreken vaak.",
      },
      Speeds: {
        name: "Live verkeer",
        about: "Gemeten snelheden en files, vooral op grote wegen. Routes houden er rekening mee.",
      },
      "Aerial photos": {
        name: "Luchtfoto’s",
        about: "Scherpe beelden van dichtbij.",
        part: "Alleen sommige regio’s",
      },
      Charging: {
        name: "Vrije laadpalen",
        about: "Of een laadpaal nu vrij is. Waar laadpalen staan, toont de kaart in elk land.",
        part: "Alleen sommige melden of ze vrij zijn",
      },
      "Fuel prices": {
        name: "Brandstofprijzen",
        about: "Wat benzine en diesel bij elk tankstation kosten.",
        part: "Alleen de officiële maximumprijzen, niet die van elk tankstation",
      },
      Parking: {
        name: "Vrije plaatsen in parkeergarages",
        about: "Hoeveel plaatsen er nu vrij zijn.",
        part: "Alleen sommige steden of parkeergarages",
      },
      Air: { name: "Gemeten luchtkwaliteit", about: "De waarden van officiële meetstations." },
      Warnings: {
        name: "Weerswaarschuwingen",
        about: "Van de weerdienst van het land, voor een plek en langs je route.",
        part: "Sommige waarschuwingen ontbreken",
      },
      "Rain radar": {
        name: "Regenradar",
        about: "Waar het nu regent.",
        part: "De radars zien niet het hele land",
      },
    },
    notes: {
      noTrains:
        "Alleen het lokale vervoer van sommige steden en regio’s, de meeste treinen ontbreken",
      noCities: "De meeste treinen, maar bussen, trams en metro’s van veel steden ontbreken",
      some: "Alleen sommige regio’s, steden of vervoerders",
      noticesOnly: "Alleen meldingen van de vervoerders, geen vertragingen",
      noStates: "Stekkers en prijzen, maar niet of er een vrij is",
    },
    places: {
      "Brenner motorway": "Brennersnelweg",
      Catalonia: "Catalonië",
      Flanders: "Vlaanderen",
      Saxony: "Saksen",
      "Schleswig-Holstein": "Sleeswijk-Holstein",
      Strasbourg: "Straatsburg",
      motorways: "snelwegen",
      "toll-free national roads": "tolvrije nationale wegen",
    },
  },
  fr: {
    title: "Ce qui marche, et où",
    description:
      "Les pays pour lesquels OpenWebMap a les horaires, les retards, le trafic en direct, les bornes de recharge, les prix des carburants et les alertes météo, et la fraîcheur des données.",
    lead: "La carte, la recherche et les itinéraires en voiture, à vélo et à pied fonctionnent dans les {n} pays. Le reste dépend de ce que chaque pays publie en données ouvertes.",
    islands:
      "Les territoires d’outre-mer et les îles loin du continent, comme les Canaries, les Açores et Madère, ne sont pas inclus.",
    mapDate: "Données de la carte du {date}.",
    mapLater:
      "Ce qui a été modifié ensuite dans OpenStreetMap apparaît à la prochaine mise à jour, en général une fois par mois.",
    country: "Pays",
    allCountries: "Tous les pays",
    byCountry: "Par pays",
    byTopic: "Par thème",
    basics: "Carte, recherche et itinéraires",
    whole: "Oui",
    part: "En partie",
    none: "Non",
    wholeList: "Tout le pays :",
    partList: "En partie :",
    noneElse: "Pas dans les autres pays.",
    only: "Seulement : {places}",
    updated: "Mis à jour {time}",
    timetableFiles: "Fichiers des opérateurs : {date}",
    quiet: "Pas de données actuelles en ce moment",
    quietFrom: "Pas de données actuelles en ce moment de : {names}",
    quietSome: "Pas de données récentes de certaines sources pour le moment",
    more: "En savoir plus",
    timetableList: "De qui viennent les horaires, et de quel jour",
    details: "Toutes les sources en détail (en anglais)",
    missing: "Une erreur ou un manque ? Dites-le-nous sur GitHub",
    legal: "Mentions légales",
    privacy: "Confidentialité",
    languages: "Langues",
    topics: {
      Timetables: {
        name: "Horaires des transports publics",
        about:
          "Trains, bus, trams et métros. Certains autocars longue distance et trains internationaux s’affichent aussi dans d’autres pays.",
      },
      Delays: {
        name: "Retards en direct",
        about: "Si un train ou un bus est en retard, selon son opérateur.",
        part: "Seulement certains opérateurs",
      },
      "Shared bikes": {
        name: "Vélos, trottinettes et voitures en libre-service",
        about: "Où il y en a de libres en ce moment, pour des trajets avec les transports publics.",
        part: "Seulement certains services",
      },
      Closures: {
        name: "Routes fermées et travaux",
        about:
          "Tels que les gestionnaires des routes les signalent. Les itinéraires évitent les routes fermées. Les petites rues manquent souvent.",
      },
      Speeds: {
        name: "Trafic en direct",
        about:
          "Vitesses mesurées et bouchons, surtout sur les grands axes. Les itinéraires en tiennent compte.",
      },
      "Aerial photos": {
        name: "Photos aériennes",
        about: "Des images nettes de près.",
        part: "Seulement certaines régions",
      },
      Charging: {
        name: "Bornes de recharge libres",
        about:
          "Si une borne est libre en ce moment. L’emplacement des bornes est sur la carte dans tous les pays.",
        part: "Seules certaines indiquent si elles sont libres",
      },
      "Fuel prices": {
        name: "Prix des carburants",
        about: "Le prix de l’essence et du gazole dans chaque station.",
        part: "Seulement les prix maximaux officiels, pas ceux de chaque station",
      },
      Parking: {
        name: "Places libres dans les parkings",
        about: "Combien de places sont libres en ce moment.",
        part: "Seulement certaines villes ou certains parkings",
      },
      Air: {
        name: "Qualité de l’air mesurée",
        about: "Les valeurs des stations de mesure officielles.",
      },
      Warnings: {
        name: "Alertes météo",
        about: "Du service météo du pays, pour un lieu et le long de votre itinéraire.",
        part: "Certaines alertes manquent",
      },
      "Rain radar": {
        name: "Radar de pluie",
        about: "Où il pleut en ce moment.",
        part: "Les radars ne voient pas tout le pays",
      },
    },
    notes: {
      noTrains:
        "Seulement les transports locaux de certaines villes et régions, la plupart des trains manquent",
      noCities:
        "La plupart des trains, mais les bus, trams et métros de beaucoup de villes manquent",
      some: "Seulement certaines régions, villes ou certains opérateurs",
      noticesOnly: "Seulement les annonces des opérateurs, pas les retards",
      noStates: "Les prises et les prix, mais pas si une borne est libre",
    },
    places: {
      "Baden-Württemberg": "Bade-Wurtemberg",
      Barcelona: "Barcelone",
      Brandenburg: "Brandebourg",
      "Brenner motorway": "autoroute du Brenner",
      Catalonia: "Catalogne",
      Flanders: "Flandre",
      Hamburg: "Hambourg",
      Saxony: "Saxe",
      motorways: "autoroutes",
      "toll-free national roads": "routes nationales sans péage",
    },
  },
  tr: {
    title: "Nerede ne çalışıyor?",
    description:
      "OpenWebMap’te hangi ülkelerde tarifeler, gecikmeler, canlı trafik, şarj istasyonları, yakıt fiyatları ve hava durumu uyarıları var ve veriler ne kadar güncel.",
    lead: "Harita, arama ve araba, bisiklet ve yaya rotaları {n} ülkenin hepsinde çalışır. Gerisi, her ülkenin açık veri olarak ne yayımladığına bağlıdır.",
    islands:
      "Denizaşırı topraklar ve Kanarya Adaları, Azorlar ve Madeira gibi anakaradan uzak adalar dahil değildir.",
    mapDate: "Harita verilerinin tarihi: {date}.",
    mapLater:
      "OpenStreetMap’te daha sonra yapılan değişiklikler, genellikle ayda bir yapılan sonraki güncellemeyle görünür.",
    country: "Ülke",
    allCountries: "Tüm ülkeler",
    byCountry: "Ülkeye göre",
    byTopic: "Konuya göre",
    basics: "Harita, arama ve rotalar",
    whole: "Var",
    part: "Kısmen",
    none: "Yok",
    wholeList: "Tüm ülkede:",
    partList: "Kısmen:",
    noneElse: "Diğer ülkelerde yok.",
    only: "Yalnızca: {places}",
    updated: "Son güncelleme: {time}",
    timetableFiles: "İşletmecilerin dosyaları: {date}",
    quiet: "Şu anda güncel veri yok",
    quietFrom: "Şu anda güncel veri gelmeyen kaynaklar: {names}",
    quietSome: "Bazı kaynaklardan şu anda güncel veri yok",
    more: "Daha fazla",
    timetableList: "Tarifeler kimden geliyor ve hangi güne ait",
    details: "Ayrıntılı olarak tüm kaynaklar (İngilizce)",
    missing: "Yanlış veya eksik bir şey mi var? GitHub’da bize bildirin",
    legal: "Künye",
    privacy: "Gizlilik",
    languages: "Diller",
    topics: {
      Timetables: {
        name: "Toplu taşıma tarifeleri",
        about:
          "Trenler, otobüsler, tramvaylar ve metrolar. Bazı uzun mesafe otobüsleri ve sınır ötesi trenler başka ülkelerde de gösterilir.",
      },
      Delays: {
        name: "Canlı gecikmeler",
        about: "İşletmecinin bildirdiğine göre bir trenin veya otobüsün gecikip gecikmediği.",
        part: "Yalnızca bazı işletmeciler",
      },
      "Shared bikes": {
        name: "Paylaşımlı bisiklet, scooter ve araçlar",
        about: "Toplu taşımayla birlikte yapılan yolculuklar için şu anda nerede boş olan var.",
        part: "Yalnızca bazı sağlayıcılar",
      },
      Closures: {
        name: "Kapalı yollar ve yol çalışmaları",
        about:
          "Karayolu idarelerinin bildirdiği şekilde. Rotalar kapalı yollardan kaçınır. Küçük sokaklar çoğu zaman eksiktir.",
      },
      Speeds: {
        name: "Canlı trafik",
        about:
          "Çoğunlukla ana yollarda ölçülen hızlar ve sıkışıklıklar. Rotalar bunları dikkate alır.",
      },
      "Aerial photos": {
        name: "Hava fotoğrafları",
        about: "Yakından net görüntüler.",
        part: "Yalnızca bazı bölgeler",
      },
      Charging: {
        name: "Boş şarj istasyonları",
        about:
          "Bir şarj noktasının şu anda boş olup olmadığı. Şarj istasyonlarının yeri her ülkede haritada görünür.",
        part: "Yalnızca bazıları boş olup olmadığını bildiriyor",
      },
      "Fuel prices": {
        name: "Yakıt fiyatları",
        about: "Her istasyonda benzin ve motorinin fiyatı.",
        part: "Yalnızca resmî tavan fiyatlar, istasyonların kendi fiyatları değil",
      },
      Parking: {
        name: "Otoparklardaki boş yerler",
        about: "Şu anda kaç yer boş.",
        part: "Yalnızca bazı şehirler veya otoparklar",
      },
      Air: { name: "Ölçülen hava kalitesi", about: "Resmî ölçüm istasyonlarının değerleri." },
      Warnings: {
        name: "Hava durumu uyarıları",
        about: "Ülkenin meteoroloji kurumundan, bir yer için ve rotanız boyunca.",
        part: "Bazı uyarılar eksik",
      },
      "Rain radar": {
        name: "Yağmur radarı",
        about: "Şu anda nerede yağmur yağıyor.",
        part: "Radarlar ülkenin tamamını görmüyor",
      },
    },
    notes: {
      noTrains: "Yalnızca bazı şehir ve bölgelerin yerel ulaşımı, trenlerin çoğu eksik",
      noCities: "Trenlerin çoğu var, ancak birçok şehrin otobüs, tramvay ve metroları eksik",
      some: "Yalnızca bazı bölgeler, şehirler veya işletmeciler",
      noticesOnly: "Yalnızca işletmecilerin duyuruları, gecikmeler yok",
      noStates: "Fiş tipleri ve fiyatlar var, ancak boş olup olmadığı belli değil",
    },
    places: {
      Barcelona: "Barselona",
      "Brenner motorway": "Brenner otoyolu",
      Catalonia: "Katalonya",
      Flanders: "Flandre",
      Saxony: "Saksonya",
      Strasbourg: "Strazburg",
      motorways: "otoyollar",
      "toll-free national roads": "ücretsiz ulusal yollar",
    },
  },
  ar: {
    title: "ما الذي يعمل وأين؟",
    description:
      "البلدان التي تتوفر لها في OpenWebMap جداول المواعيد والتأخيرات وحركة المرور المباشرة ومحطات الشحن وأسعار الوقود وتحذيرات الطقس، ومدى حداثة البيانات.",
    lead: "تعمل الخريطة والبحث ومسارات السيارة والدراجة والمشي في جميع البلدان وعددها {n}. أما الباقي فيعتمد على ما ينشره كل بلد من بيانات مفتوحة.",
    islands:
      "لا تشمل الأقاليم الواقعة وراء البحار والجزر البعيدة عن البر الرئيسي مثل جزر الكناري والأزور وماديرا.",
    mapDate: "بيانات الخريطة بتاريخ {date}.",
    mapLater:
      "ما يتغيّر في OpenStreetMap بعد ذلك يظهر مع التحديث التالي، وعادةً ما يكون مرة في الشهر.",
    country: "البلد",
    allCountries: "جميع البلدان",
    byCountry: "حسب البلد",
    byTopic: "حسب الموضوع",
    basics: "الخريطة والبحث والمسارات",
    whole: "نعم",
    part: "جزئيًا",
    none: "لا",
    wholeList: "البلد بأكمله:",
    partList: "جزئيًا:",
    noneElse: "غير متوفر في البلدان الأخرى.",
    only: "فقط: {places}",
    updated: "آخر تحديث: {time}",
    timetableFiles: "تاريخ ملفات المشغّلين: {date}",
    quiet: "لا توجد بيانات حالية الآن",
    quietFrom: "لا توجد الآن بيانات حالية من: {names}",
    quietSome: "لا توجد بيانات حديثة من بعض المصادر حاليًا",
    more: "المزيد",
    timetableList: "مصادر جداول المواعيد وتاريخ كل منها",
    details: "جميع المصادر بالتفصيل (بالإنجليزية)",
    missing: "هل هناك خطأ أو شيء ناقص؟ أخبرنا على GitHub",
    legal: "البيانات القانونية",
    privacy: "الخصوصية",
    languages: "اللغات",
    topics: {
      Timetables: {
        name: "جداول مواعيد النقل العام",
        about:
          "القطارات والحافلات والترام والمترو. تظهر بعض حافلات المسافات الطويلة والقطارات العابرة للحدود في بلدان أخرى أيضًا.",
      },
      Delays: {
        name: "التأخيرات المباشرة",
        about: "هل القطار أو الحافلة متأخر، حسب ما يعلنه المشغّل.",
        part: "بعض المشغّلين فقط",
      },
      "Shared bikes": {
        name: "الدراجات والسكوترات والسيارات المشتركة",
        about: "أين يوجد شيء متاح الآن، للرحلات مع النقل العام.",
        part: "بعض مقدّمي الخدمة فقط",
      },
      Closures: {
        name: "الطرق المغلقة وأعمال الطرق",
        about:
          "كما تعلنها هيئات الطرق. تتجنب المسارات الطرق المغلقة. وغالبًا ما تنقص الشوارع الصغيرة.",
      },
      Speeds: {
        name: "حركة المرور المباشرة",
        about: "سرعات مقيسة واختناقات، معظمها على الطرق الرئيسية. تأخذها المسارات في الاعتبار.",
      },
      "Aerial photos": {
        name: "الصور الجوية",
        about: "صور واضحة عن قرب.",
        part: "بعض المناطق فقط",
      },
      Charging: {
        name: "محطات الشحن المتاحة",
        about: "هل الشاحن متاح الآن. مواقع محطات الشحن موجودة على الخريطة في كل بلد.",
        part: "بعضها فقط يوضح ما إذا كان متاحًا",
      },
      "Fuel prices": {
        name: "أسعار الوقود",
        about: "سعر البنزين والديزل في كل محطة.",
        part: "الأسعار القصوى الرسمية فقط، لا أسعار كل محطة",
      },
      Parking: {
        name: "الأماكن الشاغرة في مواقف السيارات",
        about: "عدد الأماكن الشاغرة الآن.",
        part: "بعض المدن أو المواقف فقط",
      },
      Air: { name: "جودة الهواء المقيسة", about: "قيم محطات القياس الرسمية." },
      Warnings: {
        name: "تحذيرات الطقس",
        about: "من هيئة الأرصاد في البلد، لمكان ما وعلى طول مسارك.",
        part: "بعض التحذيرات ناقصة",
      },
      "Rain radar": {
        name: "رادار المطر",
        about: "أين تمطر الآن.",
        part: "لا ترى الرادارات البلد بأكمله",
      },
    },
    notes: {
      noTrains: "النقل المحلي لبعض المدن والمناطق فقط، ومعظم القطارات ناقصة",
      noCities: "معظم القطارات، لكن حافلات وترام ومترو مدن كثيرة ناقصة",
      some: "بعض المناطق أو المدن أو المشغّلين فقط",
      noticesOnly: "إعلانات المشغّلين فقط، دون التأخيرات",
      noStates: "أنواع المقابس والأسعار، لكن ليس ما إذا كان الشاحن متاحًا",
    },
    places: {
      "Baden-Württemberg": "بادن فورتمبيرغ",
      Barcelona: "برشلونة",
      Bordeaux: "بوردو",
      Brandenburg: "براندنبورغ",
      "Brenner motorway": "طريق برينر السريع",
      Catalonia: "كتالونيا",
      Flanders: "فلاندرز",
      Hamburg: "هامبورغ",
      Rennes: "رين",
      Saxony: "ساكسونيا",
      "Schleswig-Holstein": "شليسفيغ هولشتاين",
      Strasbourg: "ستراسبورغ",
      motorways: "الطرق السريعة",
      "toll-free national roads": "الطرق الوطنية المجانية",
    },
  },
} satisfies Record<string, CoverageTexts>;

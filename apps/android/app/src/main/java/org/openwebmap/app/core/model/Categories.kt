package org.openwebmap.app.core.model

import java.text.Normalizer
import java.util.Locale

/** "Nearby" categories: the same ids and search filters as the web app's ui/categories.ts. */
enum class Category(
    /** OSM key:value filters for the search index (`osm_tag`). */
    val osmTags: List<String>,
    /** Only asked for by a word in the search ("Metzger"): no chip of its own. */
    val searchOnly: Boolean = false,
    /** Places people choose between: notable ones first (NearbyRank.kt); else nearest first. */
    val ranked: Boolean = false,
) {
    RESTAURANT(listOf("amenity:restaurant", "amenity:fast_food", "amenity:food_court"), ranked = true),
    CAFE(listOf("amenity:cafe", "shop:bakery", "amenity:ice_cream"), ranked = true),

    // "Things to do": memorials and artworks are left out (thousands of Stolpersteine)
    SIGHTS(
        listOf(
            "tourism:attraction", "tourism:museum", "tourism:viewpoint", "tourism:zoo", "tourism:theme_park",
            "tourism:aquarium", "tourism:gallery", "historic:castle", "historic:monument", "leisure:park",
        ),
        ranked = true,
    ),
    SUPERMARKET(listOf("shop:supermarket", "shop:convenience", "shop:greengrocer")),
    FUEL(listOf("amenity:fuel")),
    CHARGING(listOf("amenity:charging_station")),
    PARKING(listOf("amenity:parking")),
    PHARMACY(listOf("amenity:pharmacy", "shop:chemist")),
    HOTEL(listOf("tourism:hotel", "tourism:hostel", "tourism:guest_house", "tourism:motel"), ranked = true),
    ATM(listOf("amenity:atm")),
    TOILETS(listOf("amenity:toilets")),
    POST(listOf("amenity:post_office")),

    // kinds of shop people search by the name of the trade, too many for chips
    BUTCHER(listOf("shop:butcher"), searchOnly = true),
    BAKERY(listOf("shop:bakery"), searchOnly = true),
    HAIRDRESSER(listOf("shop:hairdresser"), searchOnly = true),
    DOCTORS(listOf("amenity:doctors", "amenity:clinic"), searchOnly = true),
    BANK(listOf("amenity:bank"), searchOnly = true),
    MUSEUM(listOf("tourism:museum", "tourism:gallery"), searchOnly = true, ranked = true),
}

/**
 * Which of the chosen categories a found place belongs to, by its OSM tag ("amenity=cafe"):
 * the list of several categories gives each row its own icon (web: CategoryPanel.tsx `tagToDef`,
 * where a later category's tag wins).
 */
fun categoryOf(place: Place, chosen: List<Category>): Category? {
    val tag = place.category?.replace('=', ':') ?: return null
    return chosen.lastOrNull { tag in it.osmTags }
}

/**
 * Words people type when they mean a category (English, German, Dutch, French), so "Apotheke" or
 * "Metzger" offers "Pharmacies nearby" instead of only places with that word in the name. The
 * web app's TERMS (ui/categories.ts), word for word.
 */
private val TERMS: Map<Category, List<String>> = mapOf(
    Category.RESTAURANT to listOf(
        "restaurant", "restaurants", "essen", "food", "eten", "gaststatte", "imbiss", "dinner", "lunch",
        "mittagessen", "abendessen", "manger", "resto", "friterie", "diner", "dejeuner",
    ),
    Category.CAFE to listOf(
        "cafe", "cafes", "kaffee", "coffee", "koffie", "eiscafe", "ijssalon", "glacier", "salon de the",
    ),
    Category.SUPERMARKET to listOf(
        "supermarkt", "supermarket", "supermarkets", "supermarkten", "lebensmittel", "groceries",
        "boodschappen", "einkaufen", "supermarche", "supermarches", "epicerie", "courses", "alimentation",
    ),
    Category.FUEL to listOf(
        "tankstelle", "tankstellen", "tanken", "gas station", "gas stations", "petrol", "petrol station",
        "fuel", "tankstation", "benzinestation", "benzine", "station service", "station-service",
        "stations service", "essence", "carburant", "pompe a essence",
    ),
    Category.CHARGING to listOf(
        "ladestation", "ladestationen", "ladesaule", "ladesaulen", "charging", "charging station",
        "ev charging", "laadpaal", "laadpalen", "laadstation", "oplaadpunt", "borne de recharge",
        "bornes de recharge", "recharge", "borne electrique",
    ),
    Category.PARKING to listOf(
        "parkplatz", "parkplatze", "parken", "parkhaus", "tiefgarage", "parking", "car park", "parkeren",
        "parkeerplaats", "parkeergarage", "stationnement", "garer", "parkings",
    ),
    Category.PHARMACY to listOf(
        "apotheke", "apotheken", "pharmacy", "pharmacies", "apotheek", "apotheken", "drogerie", "drogist",
        "pharmacie", "droguerie",
    ),
    Category.HOTEL to listOf(
        "hotel", "hotels", "unterkunft", "ubernachtung", "hostel", "pension", "accommodation", "overnachten",
        "overnachting", "hebergement", "auberge", "chambre d'hote", "logement",
    ),
    Category.ATM to listOf(
        "atm", "atms", "cash machine", "cashpoint", "geldautomat", "geldautomaten", "bankautomat",
        "pinautomaat", "pinautomaten", "geldautomaat", "distributeur", "distributeurs", "bancontact",
        "distributeur de billets",
    ),
    Category.TOILETS to listOf(
        "toilet", "toilets", "wc", "toilette", "toiletten", "restroom", "openbaar toilet", "toilettes",
        "sanitaires",
    ),
    Category.POST to listOf(
        "post office", "post", "postamt", "postfiliale", "postkantoor", "postnl", "dhl", "bureau de poste",
        "la poste", "bpost", "point poste",
    ),
    Category.BUTCHER to listOf(
        "metzger", "metzgerei", "metzgereien", "fleischerei", "fleischereien", "fleischer", "schlachter",
        "butcher", "butchers", "slager", "slagerij", "slagers", "boucherie", "boucheries", "boucher",
        "charcuterie",
    ),
    Category.BAKERY to listOf(
        "backerei", "backereien", "backer", "bakery", "bakeries", "bakker", "bakkerij", "bakkers",
        "boulangerie", "boulangeries", "boulanger",
    ),
    Category.HAIRDRESSER to listOf(
        "friseur", "friseure", "frisor", "friseursalon", "hairdresser", "hairdressers", "barber", "kapper",
        "kappers", "kapsalon", "coiffeur", "coiffeurs", "salon de coiffure",
    ),
    Category.DOCTORS to listOf(
        "arzt", "arzte", "hausarzt", "arztpraxis", "doctor", "doctors", "huisarts", "huisartsen", "dokter",
        "medecin", "medecins",
    ),
    Category.BANK to listOf(
        "bank", "banken", "banks", "banque", "banques",
    ),
    Category.SIGHTS to listOf(
        "things to do", "sights", "sightseeing", "attractions", "tourist attractions", "sehenswurdigkeiten",
        "sehenswurdigkeit", "ausflugsziele", "bezienswaardigheden", "bezienswaardigheid", "wat te doen", "a voir",
        "a faire", "que faire", "attractions touristiques", "lieux a visiter",
    ),
    Category.MUSEUM to listOf(
        "museum", "museums", "museen", "musea", "musee", "musees", "galerie", "gallery",
    ),
)

private val NEARBY_SUFFIX =
    Regex("""\s+(in der nahe|in meiner nahe|nearby|near me|in de buurt|hier|a proximite|pres de moi|autour de moi|ici)$""")

private val MARKS = Regex("\\p{Mn}+")
private val SPACES = Regex("\\s+")

private fun normalizeTerm(text: String): String =
    Normalizer.normalize(text.lowercase(Locale.ROOT), Normalizer.Form.NFD)
        .replace(MARKS, "")
        .replace("ß", "ss")
        .replace(SPACES, " ")
        .trim()
        .replace(NEARBY_SUFFIX, "")

/** The category a search query asks for ("Apotheke", "cafés in der Nähe", "tanks…"), if any. */
fun matchCategory(query: String): Category? {
    val q = normalizeTerm(query)
    if (q.length < 3) return null
    // exact word, or the beginning of one while typing (from 5 letters: "tanks" → fuel; with
    // 4, the town of Metz was asked as a butcher)
    return TERMS.entries.firstOrNull { (_, terms) -> terms.any { it == q || (q.length >= 5 && it.startsWith(q)) } }?.key
}

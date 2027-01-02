package org.openwebmap.app.core.model

// Copied by hand from apps/web/src/search/intent.ts's word lists: change them there and here
// alike (QueryIntentTest runs the web app's eval set, intent-cases.json, on both).

internal val FILTER_WORDS: Map<Filter, List<String>> = mapOf(
    Filter.OPEN to listOf(
        "open", "open now", "now open", "opened", "currently open", "still open", "geoffnet",
        "jetzt geoffnet", "gerade geoffnet", "aktuell geoffnet", "noch geoffnet", "offen", "jetzt offen",
        "noch offen", "hat offen", "hat jetzt offen", "hat geoffnet", "nu open", "open nu", "geopend",
        "nu geopend", "nog open", "ouvert", "ouverte", "ouverts", "ouvertes", "ouvert maintenant",
        "actuellement ouvert", "encore ouvert",
    ),
    Filter.ALL_DAY to listOf(
        "24/7", "24h", "24 hours", "open 24 hours", "24 stunden", "rund um die uhr", "24 uur", "24h/24",
        "24h sur 24", "24 heures sur 24", "open 24/7", "open 24h", "ouvert 24h/24", "ouverte 24h/24",
        "ouvert 24h", "ouverte 24h",
    ),
    Filter.VEGAN to listOf(
        "vegan", "veganistisch", "veganistische", "vegetalien", "vegetalienne", "vegane",
    ),
    Filter.VEGETARIAN to listOf(
        "vegetarian", "veggie", "vegetarisch", "vegetarische", "vegetarier", "vegetarien", "vegetarienne",
    ),
    Filter.GLUTEN_FREE to listOf(
        "gluten free", "glutenfree", "glutenfrei", "glutenvrij", "sans gluten",
    ),
    Filter.OUTDOOR to listOf(
        "terrace", "terraces", "patio", "outdoor seating", "outside seating", "seating outside", "outdoor",
        "terrasse", "terrassen", "draussen", "draussen sitzen", "aussenplatze", "aussenplatzen", "aussenbereich", "im freien",
        "terras", "terrasje", "buiten zitten", "en terrasse", "terrasses", "en plein air",
    ),
    Filter.WHEELCHAIR to listOf(
        "wheelchair", "wheelchair accessible", "wheelchair access", "step free access", "accessible",
        "step free", "barrier free", "rollstuhl", "rollstuhlgerecht", "rollstuhlgerechte",
        "rollstuhlfreundlich", "barrierefrei", "barrierefreie", "barrierefreies", "rolstoel",
        "rolstoeltoegankelijk", "rolstoeltoegankelijke", "toegankelijk", "toegankelijke", "drempelvrij",
        "fauteuil roulant", "pmr", "accessible en fauteuil",
    ),
    Filter.TAKEAWAY to listOf(
        "takeaway", "take away", "takeout", "take out", "to go", "zum mitnehmen", "mitnehmen", "afhaal",
        "afhalen", "meenemen", "a emporter", "emporter",
    ),
    Filter.DELIVERY to listOf(
        "delivery", "delivers", "lieferung", "liefert", "lieferdienst", "lieferservice", "bringdienst",
        "bezorging", "bezorgen", "bezorgt", "livraison",
    ),
    Filter.WIFI to listOf(
        "wifi", "wi fi", "wlan", "wireless", "free wifi", "gratis wifi", "kostenloses wlan",
    ),
    Filter.CARDS to listOf(
        "card payment", "credit card", "credit cards", "contactless", "kartenzahlung", "ec karte",
        "kreditkarte", "pinnen", "pinnen mogelijk", "creditcard", "contactloos", "carte bancaire",
        "carte bleue", "sans contact",
    ),
)

internal val FILTER_STEMS: List<Pair<String, Filter>> = listOf(
    "vegan" to Filter.VEGAN,
    "vegetari" to Filter.VEGETARIAN,
    "glutenfrei" to Filter.GLUTEN_FREE,
    "glutenvrij" to Filter.GLUTEN_FREE,
    "rollstuhlgerecht" to Filter.WHEELCHAIR,
    "barrierefrei" to Filter.WHEELCHAIR,
)

internal val CUISINE_WORDS: Map<Cuisine, List<String>> = mapOf(
    Cuisine.PIZZA to listOf(
        "pizza", "pizzas", "pizzen", "pizzeria", "pizzerias", "pizzeria's", "pizzerien",
    ),
    Cuisine.ITALIAN to listOf(
        "italian", "italien", "italienne", "italiens", "italiaans", "italiaanse",
    ),
    Cuisine.CHINESE to listOf(
        "chinese", "chinees", "chinois", "chinoise", "china restaurant", "chinarestaurant",
    ),
    Cuisine.JAPANESE to listOf(
        "japanese", "japans", "japanse", "japonais", "japonaise",
    ),
    Cuisine.SUSHI to listOf(
        "sushi",
    ),
    Cuisine.INDIAN to listOf(
        "indian", "indisch", "indiaas", "indiase", "indien", "indienne",
    ),
    Cuisine.THAI to listOf(
        "thai", "thais", "thaise", "thailandais", "thailandaise",
    ),
    Cuisine.VIETNAMESE to listOf(
        "vietnamese", "vietnamees", "vietnamien", "vietnamienne",
    ),
    Cuisine.TURKISH to listOf(
        "turkish", "turks", "turkse", "turc", "turque",
    ),
    Cuisine.KEBAB to listOf(
        "kebab", "kebabs", "kebap", "doner", "doener", "doner kebab", "durum", "shoarma", "shawarma",
    ),
    Cuisine.GREEK to listOf(
        "greek", "grieks", "griekse", "grec", "grecque", "gyros",
    ),
    Cuisine.MEXICAN to listOf(
        "mexican", "mexicaans", "mexicaanse", "mexicain", "mexicaine", "tacos", "burrito",
    ),
    Cuisine.BURGER to listOf(
        "burger", "burgers", "hamburger", "hamburgers",
    ),
    Cuisine.ASIAN to listOf(
        "asian", "aziatisch", "aziatische", "asiatique", "asia",
    ),
    Cuisine.FRENCH to listOf(
        "french", "frans", "franse", "francais", "francaise",
    ),
    Cuisine.SPANISH to listOf(
        "spanish", "spaans", "spaanse", "espagnol", "espagnole", "tapas",
    ),
    Cuisine.GERMAN to listOf(
        "german", "duits", "duitse", "allemand", "allemande",
    ),
    Cuisine.KOREAN to listOf(
        "korean", "koreaans", "koreaanse", "coreen", "coreenne",
    ),
    Cuisine.LEBANESE to listOf(
        "lebanese", "libanees", "libanese", "libanais", "libanaise",
    ),
    Cuisine.SEAFOOD to listOf(
        "seafood", "fish restaurant", "fischrestaurant", "visrestaurant", "fruits de mer",
    ),
    Cuisine.STEAK_HOUSE to listOf(
        "steakhouse", "steak house", "steakhaus", "steak",
    ),
)

internal val CUISINE_STEMS: List<Pair<String, Cuisine>> = listOf(
    "italienisch" to Cuisine.ITALIAN,
    "chinesisch" to Cuisine.CHINESE,
    "japanisch" to Cuisine.JAPANESE,
    "indisch" to Cuisine.INDIAN,
    "thailandisch" to Cuisine.THAI,
    "vietnamesisch" to Cuisine.VIETNAMESE,
    "turkisch" to Cuisine.TURKISH,
    "griechisch" to Cuisine.GREEK,
    "mexikanisch" to Cuisine.MEXICAN,
    "asiatisch" to Cuisine.ASIAN,
    "franzosisch" to Cuisine.FRENCH,
    "spanisch" to Cuisine.SPANISH,
    "koreanisch" to Cuisine.KOREAN,
    "libanesisch" to Cuisine.LEBANESE,
)

/** Near me, and nearest first. */
internal val NEAREST_WORDS: List<String> = listOf(
    "nearest", "closest", "nachste", "nachster", "nachstes", "nachsten", "nachstgelegene", "dichtstbijzijnde",
    "le plus proche", "la plus proche", "les plus proches",
)

internal val NEAR_WORDS: List<String> = listOf(
    "near me", "nearby", "near here", "around me", "around here", "close by", "close to me", "in the area",
    "here", "in der nahe", "in meiner nahe", "ganz in der nahe", "hier in der nahe", "in der umgebung",
    "um mich herum", "hier", "in de buurt", "bij mij in de buurt", "hier in de buurt", "in mijn buurt",
    "a proximite", "pres de moi", "pres d'ici", "autour de moi", "ici", "dans le coin",
)

internal val LOC_WORDS: List<String> = listOf(
    "in", "near", "around", "close to", "next to", "bei", "nahe", "nahe bei", "in der nahe von",
    "in der nahe vom", "rund um", "bij", "nabij", "rondom", "in de buurt van", "vlakbij", "dichtbij", "a",
    "dans", "pres de", "pres du", "pres des", "a proximite de", "a proximite du", "autour de", "autour du",
    "a cote de", "a cote du",
)

internal val LOC_ALSO_NEAR: Set<String> = setOf("near", "nahe", "vlakbij", "dichtbij", "around")

internal val NOTE_WORDS: Map<Note, List<String>> = mapOf(
    Note.PRICE to listOf(
        "cheap", "inexpensive", "affordable", "budget", "low cost", "expensive", "fancy", "upscale", "billig",
        "billige", "billiges", "gunstig", "gunstige", "gunstiges", "preiswert", "preiswerte", "teuer",
        "goedkoop", "goedkope", "voordelig", "duur", "dure", "pas cher", "pas chere", "bon marche", "cher",
        "chere",
    ),
    Note.RATING to listOf(
        "best", "top", "top rated", "highly rated", "beste", "bester", "bestes", "besten", "meilleur",
        "meilleure", "meilleurs", "meilleures",
    ),
)

internal val DUTY_WORDS: List<String> = listOf(
    "notdienst", "mit notdienst", "im notdienst", "notdienstapotheke", "notapotheke", "dienstbereit",
    // not "emergency", "on call": a hospital, a doctor, rather than a pharmacy
    "on duty", "van dienst", "dienstdoende", "wachtdienst", "de garde",
)

internal val STOP_WORDS: List<String> = listOf(
    "a", "an", "the", "some", "any", "with", "for", "find", "show", "me", "where", "is", "are", "there",
    "place", "places", "spot", "good", "nice", "or", "and", "that", "which", "now", "ein", "eine", "einen",
    "einer", "der", "die", "das", "den", "dem", "mit", "fur", "wo", "gibt", "es", "ist", "finde", "zeige",
    "suche", "mir", "gut", "gute", "guter", "gutes", "guten", "lecker", "leckere", "leckeres", "oder", "und",
    "jetzt", "gerade", "een", "de", "het", "met", "voor", "waar", "zoek", "vind", "goed", "goede", "lekker",
    "lekkere", "of", "nu", "un", "une", "des", "le", "la", "les", "l", "du", "avec", "pour", "ou", "trouver",
    "cherche", "bon", "bonne", "bons", "bonnes", "et", "maintenant",
)

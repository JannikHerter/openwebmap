package org.openwebmap.app.core.text

import org.openwebmap.app.core.model.TrafficEvent
import java.math.BigDecimal
import java.math.RoundingMode
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

/*
 * Texts the app composes itself. Everything language-specific comes in through `AppStrings`
 * (Android string resources), so this stays plain Kotlin and unit-testable.
 */

/** The words the shared code needs, in the UI language. */
interface AppStrings {
    /** Two letters: en, de, nl, fr. */
    val language: String

    /** BCP-47 tag for Valhalla's instructions and number formatting ("de-DE"). */
    val locale: String
    val myLocation: String

    /** "Plus code", under a search result that is one. */
    val plusCode: String
    val minAbbr: String
    val hourAbbr: String
    val rerouting: String

    /** "Route from your location…": the first route from where the car is, for a trip planned from elsewhere. */
    val routeFromHere: String
    val arrived: String
    val closedAheadSpoken: String

    /** "Part of this route is closed to cars at this time …", shown and spoken. */
    val routeTimeRestricted: String

    /** "There is no way round a road closure: this route passes it …", shown and spoken. */
    val routePassesClosure: String
    val measureRamp: String

    fun arriveAtStop(n: Int): String

    /** "In 400 metres, turn right" (the caller has already lower-cased `text` if needed). */
    fun inDistance(metres: Int, text: String): String
    fun stopReached(name: String): String
    fun trafficAhead(what: String, distance: String): String
    fun fasterRouteSpoken(minutes: Int): String

    /** "Near Aral." after a turn prompt (web: `landmarkSpoken`). */
    fun landmarkSpoken(name: String): String

    /** "near Paulus Potterstraat": a place's street without a house number, the geocoder's guess (web: `nearStreet`). */
    fun nearStreet(street: String): String

    /** A feed's measure code ("roadClosed") in words, or null if we have none for it. */
    fun measure(code: String): String?
}

// Search rows, navigation and Android Auto format many distances in the same locale.
// NumberFormat is mutable. Keep just the last locale on each calling thread.
private val distanceFormats = ThreadLocal<Pair<Locale, NumberFormat>>()

private fun kilometreFormat(locale: Locale): NumberFormat {
    val cached = distanceFormats.get()
    if (cached != null && cached.first == locale) return cached.second
    val format = NumberFormat.getNumberInstance(locale).apply {
        maximumFractionDigits = 1
        roundingMode = RoundingMode.HALF_UP
    }
    distanceFormats.set(locale to format)
    return format
}

fun formatDistance(meters: Double, locale: Locale): String {
    // from 975 m on, "1 km" (not "1000 m")
    if (meters < 975) {
        val rounded = if (meters < 100) (meters / 10).roundToInt() * 10 else (meters / 50).roundToInt() * 50
        return "$rounded m"
    }
    val km = meters / 1000
    val text = if (km < 10) {
        // halves go up, as in the web app (Intl.NumberFormat): 1250 m is "1.3 km", 9950 m "10 km".
        // From the decimal as written, not from the double behind it (1.65 is 1.6499…).
        kilometreFormat(locale).format(BigDecimal.valueOf(km))
    } else {
        km.roundToInt().toString()
    }
    return "$text km"
}

fun formatDuration(seconds: Double, strings: AppStrings): String {
    val minutes = max(1, (seconds / 60).roundToInt())
    if (minutes < 60) return "$minutes ${strings.minAbbr}"
    val h = floor(minutes / 60.0).toInt()
    val m = minutes % 60
    return if (m != 0) "$h ${strings.hourAbbr} $m ${strings.minAbbr}" else "$h ${strings.hourAbbr}"
}

private val FR = Regex(
    "^(rue|avenue|av\\.|boulevard|bd|place|chaussée|square|quai|chemin|allée|impasse|rond-point|drève|parvis|galerie|sentier)\\b|\\b(de la|du|des)\\b",
    RegexOption.IGNORE_CASE,
)
private val NL = Regex(
    "(straat|laan|plein|steenweg|kaai|weg|dreef|lei|markt|brug|gracht|singel|dijk|pad|hof|park)$",
    RegexOption.IGNORE_CASE,
)

/**
 * Bilingual names in Brussels and other Belgian places are tagged "Rue de la Loi - Wetstraat".
 * Speak and show the part in the UI language (the first part otherwise), not both.
 */
fun oneLanguage(name: String, language: String): String {
    val parts = name.split(" - ")
    if (parts.size != 2) return name
    val (a, b) = parts
    val aIsNl = NL.containsMatchIn(a)
    val bIsNl = NL.containsMatchIn(b)
    val aIsFr = FR.containsMatchIn(a) && !aIsNl
    val bIsFr = FR.containsMatchIn(b) && !bIsNl
    val (fr, nl) = when {
        aIsFr && bIsNl -> a to b
        aIsNl && bIsFr -> b to a
        else -> return name
    }
    return when (language) {
        "nl" -> nl
        "fr" -> fr
        else -> a
    }
}

/** Replaces every bilingual street name of a maneuver in its instruction text. */
fun withOneLanguage(text: String, streetNames: List<String>, language: String): String {
    var out = text
    for (n in streetNames) {
        val one = oneLanguage(n, language)
        if (one != n) out = out.replace(n, one)
    }
    return out
}

/** "In 400 metres, turn right onto Heumarkt." (rounded to 50 m, 100 m from 500 m on). */
fun withDistance(text: String, metres: Double, strings: AppStrings): String {
    val n = if (metres >= 500) (metres / 100).roundToInt() * 100 else (metres / 50).roundToInt() * 50
    // English joins with a comma and goes on in lower case; the others use a colon
    val rest = if (strings.language == "en") text.replaceFirstChar { it.lowercase(Locale.ROOT) } else text
    return strings.inDistance(n, rest)
}

/** Valhalla's English capitalises the verb after "Then": "Bear right. Then Turn right." */
fun tidyInstruction(text: String, language: String): String =
    if (language != "en") text
    else Regex("\\bThen ([A-Z])(?=[a-z])").replace(text) { "Then ${it.groupValues[1].lowercase(Locale.ROOT)}" }

/**
 * The feed's title, or for code-only feeds the measure in the user's language: "A13 – Road
 * works" (with the road), "Road closed – Gemeente Utrecht" (NDW: with the road authority).
 */
fun eventTitle(event: TrafficEvent, strings: AppStrings): String {
    val label = event.measure?.let(strings::measure) ?: return event.title
    // NDW's and GIPOD's first line is the road authority that set the measure
    val authority = event.description.firstOrNull()
        ?.takeIf { it.isNotEmpty() && (event.source == "ndw-closures" || event.source == "gipod") }
    return buildString {
        event.road?.takeIf { it.isNotEmpty() }?.let { append(it).append(" – ") }
        append(label)
        if (event.rampOnly) append(" (").append(strings.measureRamp).append(")")
        authority?.let { append(" – ").append(it) }
    }
}

/** DATEX II causes the app has words for (web: traffic/labels.ts `CAUSES`). */
enum class EventCause { MAINTENANCE, CONSTRUCTION, ACCIDENT, EVENT, DAMAGE, OBSTRUCTION, WEATHER }

fun eventCause(code: String): EventCause? = when (code) {
    "roadMaintenance" -> EventCause.MAINTENANCE
    "constructionWork", "roadworks" -> EventCause.CONSTRUCTION
    "accident" -> EventCause.ACCIDENT
    "publicEvent" -> EventCause.EVENT
    "infrastructureDamageObstruction" -> EventCause.DAMAGE
    "vehicleObstruction", "obstruction" -> EventCause.OBSTRUCTION
    "poorEnvironmentConditions" -> EventCause.WEATHER
    else -> null
}

/** A DATEX II code without words of ours: "roadSurfaceDamage" → "Road surface damage" (web: `humanize`). */
fun humanizeCode(code: String): String {
    val words = code.replace(Regex("([a-z])([A-Z])"), "$1 $2").lowercase()
    return words.replaceFirstChar { it.uppercaseChar() }
}

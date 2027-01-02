package org.openwebmap.app.core.text

import org.openwebmap.app.core.model.TrafficEvent
import java.math.BigDecimal
import java.math.MathContext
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
    val distanceUnits: DistanceUnits
    val myLocation: String

    /** "Plus code", under a search result that is one. */
    val plusCode: String
    val minAbbr: String
    val hourAbbr: String
    val rerouting: String

    /** "Route from your location…": the first route from where the car is, for a trip planned from elsewhere. */
    val routeFromHere: String
    val toRoute: String
    val arrived: String
    val routeEnd: String
    fun routeEndsShort(distance: String): String
    val closedAheadSpoken: String
    val closureAheadSpoken: String
    val backToOldRoute: String

    /** "Part of this route is closed to cars at this time …", shown and spoken. */
    val routeTimeRestricted: String

    /** "There is no way round a road closure: this route passes it …", shown and spoken. */
    val routePassesClosure: String
    val measureRamp: String

    fun arriveAtStop(n: Int): String

    /** "In 400 metres, turn right" (the caller has already lower-cased `text` if needed). */
    fun inDistance(distance: String, text: String): String
    fun spokenDistance(distance: DistanceReading): String
    fun stopReached(name: String): String

    /** "Were you at the bakery?" (web: `stopVisited`) */
    fun stopVisited(name: String): String
    fun trafficAhead(what: String, distance: String): String
    fun roadClosedAhead(distance: String): String
    fun roadClosedAheadOn(road: String, distance: String): String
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

private fun distanceFormat(locale: Locale): NumberFormat {
    val cached = distanceFormats.get()
    if (cached != null && cached.first == locale) return cached.second
    val format = NumberFormat.getNumberInstance(locale).apply {
        maximumFractionDigits = 1
        roundingMode = RoundingMode.HALF_UP
    }
    distanceFormats.set(locale to format)
    return format
}

enum class DistanceUnits(val kmPerUnit: Double, val symbol: String) {
    KILOMETRES(1.0, "km"), MILES(1.609344, "mi")
}

enum class DistanceUnit(val symbol: String) { METRE("m"), KILOMETRE("km"), FOOT("ft"), MILE("mi") }

/** One rounded value for the phone, speech and the car host's numeric distance spans. */
data class DistanceReading(val value: Double, val unit: DistanceUnit, val tenths: Boolean = false) {
    fun number(locale: Locale): String =
        if (tenths) distanceFormat(locale).format(value) else value.toInt().toString()
}

fun distanceReading(meters: Double, units: DistanceUnits): DistanceReading {
    val m = meters.coerceAtLeast(0.0)
    val miles = units == DistanceUnits.MILES
    val large = m / (units.kmPerUnit * 1000)
    // Keep feet up to a quarter mile, where rounding to tenths becomes useful.
    if (miles && large < 0.25 || !miles && m < 975) {
        val small = if (miles) m / 0.3048 else m
        val step = if (small < 100) 10.0 else 50.0
        return DistanceReading((small / step).roundToInt() * step, if (miles) DistanceUnit.FOOT else DistanceUnit.METRE)
    }
    // Round the decimal as written, as on the web: 1.65 km → 1.7 km.
    val rounded = if (large < 10) BigDecimal.valueOf(large).setScale(1, RoundingMode.HALF_UP).toDouble()
        else large.roundToInt().toDouble()
    return DistanceReading(rounded, if (miles) DistanceUnit.MILE else DistanceUnit.KILOMETRE, large < 10)
}

fun formatDistance(meters: Double, locale: Locale, units: DistanceUnits = DistanceUnits.KILOMETRES): String {
    val distance = distanceReading(meters, units)
    return "${distance.number(locale)} ${distance.unit.symbol}"
}

/** The ruler keeps single metres or feet, so you can aim for a particular distance (web: formatMeasuredDistance). */
fun formatMeasuredDistance(meters: Double, locale: Locale, units: DistanceUnits): String {
    val miles = units == DistanceUnits.MILES
    val small = (if (miles) meters / 0.3048 else meters).roundToInt()
    val large = meters / (units.kmPerUnit * 1000)
    val short = if (miles) large < 0.25 else small < 1000
    if (short) return "$small ${if (miles) "ft" else "m"}"
    val format = NumberFormat.getNumberInstance(locale).apply {
        minimumFractionDigits = 3
        maximumFractionDigits = 3
    }
    // Round the decimal as written, as on the web: 1000.5 m → 1.001 km.
    return "${format.format(BigDecimal.valueOf(large).setScale(3, RoundingMode.HALF_UP))} ${units.symbol}"
}

/** Below a litre or a kilogram, keep one significant digit so a short drive never reads as zero. */
fun formatFuelEstimate(litres: Double, co2Kg: Double, locale: Locale): Pair<String, String> {
    fun fraction(value: Double): String {
        val rounded = BigDecimal.valueOf(value).round(MathContext(1))
        return NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = rounded.scale() }.format(rounded)
    }
    val amount = if (litres < 1) fraction(litres) else String.format(locale, "%.1f", litres)
    val co2 = if (co2Kg < 1) fraction(co2Kg) else String.format(locale, "%.0f", co2Kg)
    return amount to co2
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
    val distance = if (strings.distanceUnits == DistanceUnits.KILOMETRES) {
        val step = if (metres >= 500) 100.0 else 50.0
        DistanceReading((metres / step).roundToInt() * step, DistanceUnit.METRE)
    } else distanceReading(metres, strings.distanceUnits)
    // English joins with a comma and goes on in lower case; the others use a colon
    val rest = if (strings.language == "en") text.replaceFirstChar { it.lowercase(Locale.ROOT) } else text
    return strings.inDistance(strings.spokenDistance(distance), rest)
}

// Valhalla can join two turns: "Turn right. Then, in 30 meters, turn left."
// Only replace distances introduced by a preposition, leaving route numbers alone.
private val spokenMetres = Regex(
    """\b((?:in|over|dans|en|tra|za|em|om|i)\s+(?:(?:less than|weniger als|minder dan|moins de|menos de|meno di|mniej niż|méně než|mindre end|mindre än)\s+)?)(\d+)\s+(?:meters?|metres?|metern|mètres?|metros|metri|metrów|metrů|m)(?!\p{L})""",
    RegexOption.IGNORE_CASE,
)

fun spokenInstruction(text: String, strings: AppStrings): String {
    if (strings.distanceUnits == DistanceUnits.KILOMETRES) return text
    return spokenMetres.replace(text) { match ->
        val (prefix, metres) = match.destructured
        val value = metres.toIntOrNull() ?: return@replace match.value
        "$prefix${strings.spokenDistance(distanceReading(value.toDouble(), DistanceUnits.MILES))}"
    }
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

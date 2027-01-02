package org.openwebmap.app.data

import android.content.Context
import android.icu.text.MeasureFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import org.openwebmap.app.R
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.DistanceReading
import org.openwebmap.app.core.text.DistanceUnit
import java.util.Locale

/** Languages the app is translated into (res/values, values-de …), as Valhalla and the voice take them. */
private val LANGUAGES = mapOf(
    "en" to "en-US",
    "de" to "de-DE",
    "nl" to "nl-NL",
    "fr" to "fr-FR",
    // these may miss texts, which are then English (docs/i18n.md)
    "es" to "es-ES",
    "it" to "it-IT",
    "pl" to "pl-PL",
    "pt" to "pt-PT",
    "cs" to "cs-CZ",
    "da" to "da-DK",
    "sv" to "sv-SE",
)

private val SPOKEN_UNITS = mapOf(
    DistanceUnit.METRE to MeasureUnit.METER,
    DistanceUnit.FOOT to MeasureUnit.FOOT,
    DistanceUnit.KILOMETRE to MeasureUnit.KILOMETER,
    DistanceUnit.MILE to MeasureUnit.MILE,
)

private val MEASURES = mapOf(
    "carriagewayClosures" to R.string.measureCarriageway,
    "roadClosed" to R.string.measureRoad,
    "laneClosures" to R.string.measureLanes,
    "MaintenanceWorks" to R.string.measureMaintenance,
    "ConstructionWorks" to R.string.measureConstruction,
    "GeneralObstruction" to R.string.measureObstruction,
    "VehicleObstruction" to R.string.measureVehicle,
    "EquipmentOrSystemFault" to R.string.measureFault,
    "Accident" to R.string.measureAccident,
    "AbnormalTraffic" to R.string.measureJam,
    "RoadOrCarriagewayOrLaneManagement" to R.string.measureRestriction,
    "bridgeOpen" to R.string.measureBridgeOpen,
)

/**
 * The shared code's words from the string resources. Numbers go in as text: the translations
 * take every placeholder as `%s` (they come from the web app's `{n}`).
 * Reads the resources on every call, so a
 * language change (per-app language, system language) applies without rebuilding anything.
 */
class AndroidStrings(private val context: Context, private val settings: Settings) : AppStrings {
    override val distanceUnits get() = settings.prefs.value.distanceUnits

    // the language the resources actually resolve to, not the system's first choice
    override val language: String
        get() = context.getString(R.string.languageCode).takeIf { it in LANGUAGES } ?: "en"

    override val locale: String
        get() = LANGUAGES.getValue(language)

    /** What each point of a round trip is called (TripToolsUi.kt). */
    val roundTripPoint: String get() = context.getString(R.string.roundTripPoint)
    override val myLocation: String get() = context.getString(R.string.myLocation)
    override val plusCode: String get() = context.getString(R.string.plusCode)
    override val minAbbr: String get() = context.getString(R.string.minAbbr)
    override val hourAbbr: String get() = context.getString(R.string.hourAbbr)
    override val rerouting: String get() = context.getString(R.string.rerouting)
    override val routeFromHere: String get() = context.getString(R.string.routeFromHere)
    override val toRoute: String get() = context.getString(R.string.toRoute)
    override val routeEnd: String get() = context.getString(R.string.routeEnd)
    override fun routeEndsShort(distance: String) = context.getString(R.string.routeEndsShort, distance)
    override val arrived: String get() = context.getString(R.string.arrived)
    override val closedAheadSpoken: String get() = context.getString(R.string.closedAheadSpoken)
    override val closureAheadSpoken: String get() = context.getString(R.string.closureAheadSpoken)
    override val backToOldRoute: String get() = context.getString(R.string.backToOldRoute)
    override val routeTimeRestricted: String get() = context.getString(R.string.routeTimeRestricted)
    override val routePassesClosure: String get() = context.getString(R.string.routePassesClosure)
    override val measureRamp: String get() = context.getString(R.string.measureRamp)

    override fun arriveAtStop(n: Int): String = context.getString(R.string.arriveAtStop, n.toString())

    override fun inDistance(distance: String, text: String): String = context.getString(R.string.inDistance, distance, text)

    override fun spokenDistance(distance: DistanceReading): String {
        // one word for several isn't enough in Polish and Czech: 2 kilometry, 5 kilometrów, 1,5 kilometra
        if (language == "pl" || language == "cs") {
            val names = MeasureFormat.getInstance(Locale.forLanguageTag(locale), MeasureFormat.FormatWidth.WIDE)
            return names.format(Measure(distance.value, SPOKEN_UNITS.getValue(distance.unit)))
        }
        val label = when (distance.unit) {
            DistanceUnit.METRE -> R.string.spokenMetres
            DistanceUnit.FOOT -> R.string.spokenFeet
            DistanceUnit.KILOMETRE -> if (distance.value == 1.0) R.string.spokenKilometre else R.string.spokenKilometres
            DistanceUnit.MILE -> if (distance.value == 1.0) R.string.spokenMile else R.string.spokenMiles
        }
        return context.getString(label, distance.number(Locale.forLanguageTag(locale)))
    }

    /** "20 min", on the map. */
    fun minutesShort(minutes: Int): String = context.getString(R.string.minutesShort, minutes.toString())

    override fun stopReached(name: String): String = context.getString(R.string.stopReached, name)
    override fun stopVisited(name: String): String = context.getString(R.string.stopVisited, name)

    override fun trafficAhead(what: String, distance: String): String =
        context.getString(R.string.trafficAhead, distance, what)

    override fun roadClosedAhead(distance: String): String = context.getString(R.string.roadClosedAhead, distance)

    override fun roadClosedAheadOn(road: String, distance: String): String =
        context.getString(R.string.roadClosedAheadOn, distance, road)

    override fun fasterRouteSpoken(minutes: Int): String = context.getString(R.string.fasterRouteSpoken, minutes.toString())

    override fun landmarkSpoken(name: String): String = context.getString(R.string.landmarkSpoken, name)
    override fun nearStreet(street: String): String = context.getString(R.string.nearStreet, street)

    override fun measure(code: String): String? = MEASURES[code]?.let(context::getString)
}

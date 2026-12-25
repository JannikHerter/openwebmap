package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt

/** Timetable feeds are independent of road imports. The Swiss feed covers Liechtenstein too. */
private val TIMETABLES = setOf(
    "de", "nl", "lu", "ch", "li", "cz", "fr",
    "sk", "si", "hr", "rs", "al", "lv", "is",
    "fi", "no", "se", "ie", "at",
    "es", "pt", "it", "pl",
    "dk", "lt", "bg", "cy", "hu", "ee", "gr", "be",
)

/**
 * What the open timetables of a country lack: most trains (a trip by bus must not look as if there
 * were no train), many cities' buses, trams and metros, or a bit of all (only single regions,
 * cities or operators).
 */
enum class TransitGap { NO_TRAINS, NO_CITIES, ONLY_WALLONIA, SOME }

private val GAPS = mapOf(
    TransitGap.NO_TRAINS to setOf("pt", "it", "pl", "sk", "hr", "rs", "bg", "hu", "gr"),
    TransitGap.NO_CITIES to setOf("at", "es"),
    TransitGap.ONLY_WALLONIA to setOf("be"),
    TransitGap.SOME to setOf("cz", "fr", "si", "al", "lv", "is"),
).flatMap { (gap, countries) -> countries.map { it to gap } }.toMap()

/*
 * Port of apps/web/src/transit/coverage.ts. The country of the first waypoint without local timetables.
 * Neighbouring countries' feeds can still supply some cross-border connections.
 */
fun outsideTransitCoverage(points: List<LngLat>): String? =
    points.firstNotNullOfOrNull { p -> countryAt(p)?.takeUnless { it in TIMETABLES } }

/** The country of the first waypoint where many timetables are missing, one without trains first. */
fun partialTransitCoverage(points: List<LngLat>): Pair<String, TransitGap>? {
    val gaps = points.mapNotNull { p -> countryAt(p)?.let { country -> GAPS[country]?.let { country to it } } }
    return gaps.firstOrNull { it.second == TransitGap.NO_TRAINS || it.second == TransitGap.ONLY_WALLONIA } ?: gaps.firstOrNull()
}

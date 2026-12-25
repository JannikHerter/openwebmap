package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt

/** Timetable feeds are independent of road imports. The Swiss feed covers Liechtenstein too. */
private val TIMETABLES = setOf(
    "de", "nl", "lu", "ch", "li", "cz", "fr",
    "sk", "si", "hr", "rs", "al", "lv", "is",
    "fi", "no", "se", "ie", "at",
)

/** Of those, the ones where the open timetables are only some regions' and cities'. */
private val PARTLY = setOf("cz", "fr", "sk", "si", "hr", "rs", "al", "lv", "is", "at")

/*
 * Port of apps/web/src/transit/coverage.ts. The country of the first waypoint without local timetables.
 * Neighbouring countries' feeds can still supply some cross-border connections.
 */
fun outsideTransitCoverage(points: List<LngLat>): String? =
    points.firstNotNullOfOrNull { p -> countryAt(p)?.takeUnless { it in TIMETABLES } }

/** The country of the first waypoint where many timetables are missing. */
fun partialTransitCoverage(points: List<LngLat>): String? =
    points.firstNotNullOfOrNull { p -> countryAt(p)?.takeIf { it in PARTLY } }

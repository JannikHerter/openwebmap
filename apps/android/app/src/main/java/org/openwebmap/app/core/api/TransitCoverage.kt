package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt

/** The countries without timetables of their own yet (docs/data-sources/transit.md). */
private val UNCOVERED = setOf("be", "at", "ch", "li")

/*
 * Port of apps/web/src/transit/coverage.ts: the country of a trip that has no timetables of its
 * own yet (Belgium's feeds need a registration, Austria's an account, Switzerland's, which has
 * Liechtenstein's buses, is too big for the import so far). A trip that starts or ends there
 * gets an explanation instead of a bare "no route".
 */
fun outsideTransitCoverage(points: List<LngLat>): String? =
    points.firstNotNullOfOrNull { p -> countryAt(p).takeIf { it in UNCOVERED } }

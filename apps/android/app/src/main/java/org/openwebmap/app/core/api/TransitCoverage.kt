package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt

/*
 * Port of apps/web/src/transit/coverage.ts: the country of a trip that has no timetables of its
 * own yet ("be": Belgium's feeds need a registration, "at": Austria's an account,
 * docs/data-sources/transit.md). A trip that starts or ends there gets an explanation instead
 * of a bare "no route".
 */
fun outsideTransitCoverage(points: List<LngLat>): String? =
    points.firstNotNullOfOrNull { p -> countryAt(p).takeIf { it == "be" || it == "at" } }

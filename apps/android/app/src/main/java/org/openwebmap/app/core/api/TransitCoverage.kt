package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt

/*
 * Port of apps/web/src/transit/coverage.ts: no Belgian timetables are imported yet (the feeds
 * need a registration, docs/data-sources/transit.md), so a trip that starts or ends there gets
 * an explanation instead of a bare "no route".
 */
fun outsideTransitCoverage(points: List<LngLat>): Boolean = points.any { countryAt(it) == "be" }

package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.SourcesResponse
import org.openwebmap.app.core.geo.countryAt
import kotlin.math.floor
import kotlin.math.max

/*
 * The line under a car route about live traffic, a port of apps/web/src/directions/
 * DirectionsPanel.tsx (`TrafficSummary`, `useTrafficCountries`): the delay, or "no delays
 * known", but only where a feed covers the route; without one for part of it, it says so.
 */

sealed interface TrafficSummary {
    data class Delay(val minutes: Int) : TrafficSummary
    data object NoDelay : TrafficSummary
    data object PartlyUnknown : TrafficSummary
}

/** The countries with a working live traffic feed ("de", "nl" …). */
fun trafficCountries(sources: SourcesResponse): Set<String> =
    sources.sources.filter { it.lastSuccessAt != null && it.lastError == null }.map { it.country.lowercase() }.toSet()

/**
 * What to say about a route's traffic; null: nothing (no live traffic in it, or no delay and
 * no word yet which feeds work: "no delays" would be a guess).
 */
fun trafficSummary(route: Route, covered: Set<String>?): TrafficSummary? {
    val baseline = route.baselineTimeS ?: return null
    // (JavaScript's Math.round)
    val delayMin = floor((route.timeS - baseline) / 60 + 0.5).toInt()
    if (delayMin >= 1) return TrafficSummary.Delay(delayMin)
    if (covered == null) return null
    val step = max(1, route.shape.size / 40)
    val uncovered = route.shape.withIndex().any { (i, p) -> i % step == 0 && countryAt(p) !in covered }
    return if (uncovered) TrafficSummary.PartlyUnknown else TrafficSummary.NoDelay
}

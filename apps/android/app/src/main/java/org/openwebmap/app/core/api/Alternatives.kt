package org.openwebmap.app.core.api

import org.openwebmap.app.core.engine.Reader
import org.openwebmap.app.core.engine.Writer
import org.openwebmap.app.core.engine.askCore
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import kotlin.math.max

/*
 * Our own extra route alternatives: which spots of the best route to exclude when asking again, and
 * which answers are a real choice (web: directions/alternatives.ts). engine/crates/owm-core/src/alternatives.rs
 * has the rules and the reasons for them; the requests are in Router.moreAlternatives.
 */

/** A spot for Valhalla's `exclude_locations`, in the route's direction. */
data class ExcludedSpot(val lon: Double, val lat: Double, val heading: Int? = null, val headingTolerance: Int? = null)

/** At most this many routes in the list, Valhalla's own and ours (Valhalla: 1 + 2 alternates). */
const val MAX_ROUTES = 3

/** A partial motorway match makes the times incomparable, even for distance ties (web: routeChoices). */
fun List<Route>.fastestRouteIndex(): Int? =
    if (any { it.speedIncomplete }) null else indices.minWith(compareBy({ this[it].timeS }, { this[it].lengthM }))

fun List<Route>.shortestRouteIndex(): Int =
    if (any { it.speedIncomplete }) indices.minBy { this[it].lengthM }
    else indices.minWith(compareBy({ this[it].lengthM }, { this[it].timeS }))

/** Navigation protects a manual choice even without comparable times. In that case use
 * the chosen time itself as the baseline, so no time gap is inferred. */
fun List<Route>.alternativeBaselineS(selected: Int): Double? {
    val fastest = if (this[selected].mode == TravelMode.CAR) fastestRouteIndex() else 0
    return if (selected == (fastest ?: 0)) null else this[fastest ?: selected].timeS
}

/**
 * Slowest of the router's own alternatives still offered: Valhalla's stretch limit (25 % longer), with a
 * little more on short trips, where 25 % is a minute or two. (`max_time_s` in the shared code has the
 * same for ours.)
 */
fun maxAlternativeTimeS(fastestS: Double): Double = max(fastestS * 1.25, fastestS + 120)

private fun ask(kind: String, mode: TravelMode, write: Writer.() -> Unit): Reader? =
    askCore(kind, Writer().apply {
        u8(mode.ordinal)
        write()
    })

private fun Writer.route(route: Route) {
    list(route.shape, ::point)
    f64(route.lengthM)
    f64(route.timeS)
    list(route.maneuvers) { m ->
        i32(m.type)
        i32(m.beginShapeIndex)
        i32(m.endShapeIndex)
        f64(m.timeS)
        u8(if (m.highway) 1 else 0)
    }
}

/** Spots of the best route to exclude, one per request: up to three, off motorways and junctions. */
fun exclusionSpots(route: Route, mode: TravelMode = TravelMode.CAR): List<ExcludedSpot> =
    ask("spots", mode) { route(route) }?.let { r ->
        r.list {
            // only our carriageway: on a dual carriageway the other one may be nearer the point
            ExcludedSpot(lon = r.f64(), lat = r.f64(), heading = r.f64().toInt(), headingTolerance = 45)
        }
    }.orEmpty()

/**
 * The candidates to add, in the order of their time, until the list holds MAX_ROUTES: not much slower,
 * enough road of their own, no loop round the spot. `listed`: the routes Valhalla gave, its best first.
 */
fun pickAlternatives(listed: List<Route>, candidates: List<Route>, mode: TravelMode = TravelMode.CAR): List<Route> =
    ask("pick", mode) {
        list(listed) { route(it) }
        list(candidates) { route(it) }
    }?.let { r -> r.list { candidates[r.i32()] } }.orEmpty()

/**
 * The same trip weighed another way, for bike and walking alternatives Valhalla didn't give
 * (Router.moreAlternatives; web: alternatives.ts `reweighed`): by bike along main roads (often
 * the quickest, "via B1" from Berlin to Potsdam) and on quiet ways only; on foot along
 * footpaths or sidewalks more strongly. Merged over the costing options of the bike or walk
 * chosen. Their times are comparable: these weigh the cost of a way, not the speed on it.
 */
fun reweighed(mode: TravelMode): List<Map<String, Double>> = when (mode) {
    TravelMode.BIKE -> listOf(mapOf("use_roads" to 1.0), mapOf("use_roads" to 0.0))
    TravelMode.WALK -> listOf(
        mapOf("walkway_factor" to 0.6, "sidewalk_factor" to 0.6, "alley_factor" to 3.0),
        mapOf("sidewalk_factor" to 0.6),
    )
    TravelMode.CAR -> emptyList()
}

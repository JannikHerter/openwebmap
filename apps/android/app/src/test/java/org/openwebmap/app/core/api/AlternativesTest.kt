package org.openwebmap.app.core.api

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.fixtureJson
import kotlin.math.abs

/**
 * Recorded trips through the shared code (web: directions/alternatives.test.ts); each rule has its tests
 * there (engine/crates/owm-core/src/alternatives/tests.rs).
 */
class AlternativesTest {
    @Test
    fun `compares the final estimates with the other measure as tie breaker`() {
        val route = Route("r", TravelMode.CAR, shape = emptyList(), maneuvers = emptyList(), lengthM = 12_000.0, timeS = 660.0)
        val routes = listOf(
            route,
            route.copy(timeS = 600.0, lengthM = 11_000.0),
            route.copy(timeS = 600.0, lengthM = 10_000.0),
        )
        assertEquals(2, routes.fastestRouteIndex())
        assertEquals(2, routes.shortestRouteIndex())
        val choice = routes + route.copy(timeS = 700.0, lengthM = 9_000.0)
        assertEquals(2, choice.fastestRouteIndex())
        assertEquals(3, choice.shortestRouteIndex())
    }

    @Test
    fun `allows 25 % more time, and two minutes on short trips`() {
        assertEquals(4500.0, maxAlternativeTimeS(3600.0), 0.0)
        assertEquals(420.0, maxAlternativeTimeS(300.0), 0.0)
    }

    // ---- Geisingen → Reutlingen (recorded) ----

    // Valhalla: one route, B 312 over the Honauer Steige. The Holzelfinger Steige (L 387) shares
    // ~80 % of it, more than Valhalla's sharing limit lets through.
    private val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")

    private fun recordedRoute(entry: JsonObject): Route =
        toRoute(lenientJson.decodeFromJsonElement(VTrip.serializer(), entry.getValue("trip")), "r", TravelMode.CAR) { "" }

    private val geisingen = recordedRoute(recorded)
    private val holzelfingen = recordedRoute(recorded.getValue("holzelfingen").jsonObject)
    private val loop = recordedRoute(recorded.getValue("loop").jsonObject)
    private val trochtelfingen = recordedRoute(recorded.getValue("trochtelfingen").jsonObject)

    private fun recordedSpot(name: String): ExcludedSpot {
        val s = recorded.getValue(name).jsonObject.getValue("exclude_locations").jsonArray[0].jsonObject
        return ExcludedSpot(
            s.getValue("lon").jsonPrimitive.double,
            s.getValue("lat").jsonPrimitive.double,
            s.getValue("heading").jsonPrimitive.int,
            s.getValue("heading_tolerance").jsonPrimitive.int,
        )
    }

    @Test
    fun `asks with the spots that were recorded`() {
        assertEquals(
            listOf("trochtelfingen", "loop", "holzelfingen").map(::recordedSpot),
            exclusionSpots(geisingen),
        )
    }

    @Test
    fun `picks the Holzelfinger Steige first, then the way over Trochtelfingen, not the loop`() {
        val picked = pickAlternatives(listOf(geisingen), listOf(trochtelfingen, loop, holzelfingen))
        assertEquals(2, picked.size)
        assertTrue(picked[0] === holzelfingen && picked[1] === trochtelfingen)
        // the same as the web app finds: 52.1 min / 38.6 km, 61.1 min / 44.4 km
        assertTrue(abs(picked[0].timeS - 3123.2) < 1)
    }

    // ---- Münster Hbf → Schloss by bike (recorded) ----

    // Valhalla: one route, along the Promenade. Main roads: over the Ludgeristraße (1.2 km of its
    // own); quiet ways: along the Hafenstraße (0.8 km).
    private val muenster = fixtureJson("route/muenster-bicycle-alternatives.json")

    private fun bikeRoute(entry: JsonObject): Route =
        toRoute(lenientJson.decodeFromJsonElement(VTrip.serializer(), entry.getValue("trip")), "r", TravelMode.BIKE) { "" }

    private val muensterBest = bikeRoute(muenster)
    private val weighed = muenster.getValue("weighed").jsonArray.map { bikeRoute(it.jsonObject) }
    private val spotted = muenster.getValue("spots").jsonArray.map { bikeRoute(it.jsonObject) }

    @Test
    fun `weighs a bike trip twice more, along main roads and quiet ways`() {
        val recorded = muenster.getValue("weighed").jsonArray.map { w ->
            w.jsonObject.getValue("weights").jsonObject.mapValues { it.value.jsonPrimitive.double }
        }
        assertEquals(recorded, reweighed(TravelMode.BIKE))
        assertEquals(2, reweighed(TravelMode.WALK).size)
        assertEquals(emptyList<Map<String, Double>>(), reweighed(TravelMode.CAR))
    }

    @Test
    fun `asks with the bike spots that were recorded`() {
        val recorded = muenster.getValue("spots").jsonArray.map { e ->
            val s = e.jsonObject.getValue("exclude_locations").jsonArray[0].jsonObject
            ExcludedSpot(
                s.getValue("lon").jsonPrimitive.double,
                s.getValue("lat").jsonPrimitive.double,
                s.getValue("heading").jsonPrimitive.int,
                s.getValue("heading_tolerance").jsonPrimitive.int,
            )
        }
        assertEquals(recorded, exclusionSpots(muensterBest, mode = TravelMode.BIKE))
    }

    @Test
    fun `offers the way along main roads and the quiet one`() {
        val (mainRoads, quiet) = weighed
        val picked = pickAlternatives(listOf(muensterBest), spotted + quiet + mainRoads, TravelMode.BIKE)
        assertEquals(2, picked.size)
        assertTrue(picked[0] === mainRoads && picked[1] === quiet)
    }

    @Test
    fun `by the car's limits the quiet way would have too little road of its own`() {
        assertEquals(emptyList<Route>(), pickAlternatives(listOf(muensterBest), weighed.drop(1)))
    }
}

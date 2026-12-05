package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode

/** Where the car is parked (web: nav/Navigation.tsx, the `parking` it stores). */
class ParkedCarTest {
    private val end = LngLat(6.95, 50.94)
    private fun state(costing: String, at: LngLat, remainingM: Double, arrived: Boolean = false): NavState {
        val route = Route(id = "r", mode = TravelMode.CAR, costing = costing, shape = listOf(LngLat(6.9, 50.94), end), maneuvers = emptyList(), lengthM = 3500.0, timeS = 300.0)
        val progress = Progress(Snap(0, at, 0.0, 3500 - remainingM), null, 0, null, remainingM, remainingM, 10.0, 90.0)
        return NavState(route, listOf(Place("a", "A", route.shape.first()), Place("b", "B", end)), RouteOptions(), fix = Fix(at), progress = progress, arrived = arrived)
    }

    @Test
    fun `arrived by car or motorbike - parked where the car is, not by truck`() {
        val at = LngLat(6.9499, 50.94)
        assertEquals(ParkedCar(at.lon, at.lat, 42), parkedOnArrival(state("auto", at, 5.0, arrived = true), 42))
        assertEquals(at, parkedOnArrival(state("motorcycle", at, 5.0, arrived = true), 42)?.lngLat)
        assertNull(parkedOnArrival(state("truck", at, 5.0, arrived = true), 42))
        assertNull(parkedOnArrival(state("auto", at, 5.0), 42))
    }

    @Test
    fun `ended close to the destination - parked, further away not`() {
        // ~140 m before the end
        assertEquals(LngLat(6.948, 50.94), parkedOnEnd(state("auto", LngLat(6.948, 50.94), 140.0), 1)?.lngLat)
        // 700 m to go
        assertNull(parkedOnEnd(state("auto", LngLat(6.94, 50.94), 700.0), 1))
        // close along the route's end, but far from the destination itself (a fix snapped from the other bank)
        assertNull(parkedOnEnd(state("auto", LngLat(6.948, 50.946), 140.0), 1))
        assertNull(parkedOnEnd(state("bicycle", LngLat(6.948, 50.94), 140.0), 1))
    }
}

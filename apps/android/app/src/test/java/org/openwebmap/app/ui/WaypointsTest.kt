package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

class WaypointsTest {
    private fun p(name: String) = Place(id = name, name = name, lngLat = LngLat(13.0, 52.0))
    private val a = p("a")
    private val b = p("b")
    private val c = p("c")
    private val d = p("d")
    private val here = Place(id = "my-location", name = "Your location", lngLat = LngLat(13.1, 52.1), isMyLocation = true)

    @Test
    fun `a stop moved later`() {
        assertEquals(Waypoints(a, listOf(c, b), d), reorderWaypoints(a, listOf(b, c), d, 1, 2, here))
    }

    @Test
    fun `the destination dragged up becomes a stop, the stop the destination`() {
        assertEquals(Waypoints(a, listOf(d), b), reorderWaypoints(a, listOf(b), d, 2, 1, here))
    }

    @Test
    fun `my location leaving the start is where the device is`() {
        assertEquals(Waypoints(b, listOf(here), d), reorderWaypoints(null, listOf(b), d, 0, 1, here))
    }

    @Test
    fun `a point dragged to the start in front of my location`() {
        assertEquals(Waypoints(b, listOf(here), d), reorderWaypoints(null, listOf(b), d, 1, 0, here))
    }

    @Test
    fun `my location can't move without a position`() {
        assertNull(reorderWaypoints(null, listOf(b), d, 0, 2, null))
        assertNull(reorderWaypoints(null, listOf(b), d, 1, 0, null))
    }

    @Test
    fun `stops behind my location still move without a position`() {
        assertEquals(Waypoints(null, listOf(c, b), d), reorderWaypoints(null, listOf(b, c), d, 1, 2, null))
    }

    @Test
    fun `nothing to do`() {
        assertNull(reorderWaypoints(a, listOf(b), d, 1, 1, here))
        assertNull(reorderWaypoints(a, listOf(b), d, 1, 5, here))
        assertNull(reorderWaypoints(a, emptyList(), null, 0, 1, here))
    }
}

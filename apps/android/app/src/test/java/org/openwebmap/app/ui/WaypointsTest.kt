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

    @Test
    fun `a stop moved later`() {
        assertEquals(Waypoints(a, listOf(c, b), d), reorderWaypoints(a, listOf(b, c), d, 1, 2))
    }

    @Test
    fun `the destination dragged up becomes a stop, the stop the destination`() {
        assertEquals(Waypoints(a, listOf(d), b), reorderWaypoints(a, listOf(b), d, 2, 1))
    }

    @Test
    fun `a chosen start moves like the others`() {
        assertEquals(Waypoints(b, listOf(a), d), reorderWaypoints(a, listOf(b), d, 0, 1))
        assertEquals(Waypoints(d, listOf(a), b), reorderWaypoints(a, listOf(b), d, 2, 0))
    }

    @Test
    fun `my location stays the start`() {
        assertNull(reorderWaypoints(null, listOf(b), d, 0, 1))
        assertNull(reorderWaypoints(null, listOf(b), d, 1, 0))
        assertNull(reorderWaypoints(null, listOf(b), d, 2, 0))
    }

    @Test
    fun `the position of a swapped trip never becomes a stop`() {
        val here = p("here").copy(isMyLocation = true)
        // a swapped trip with a stop: the stop to my position's place, or my position up, is refused
        assertNull(reorderWaypoints(a, listOf(b), here, 2, 1))
        assertNull(reorderWaypoints(a, listOf(b), here, 1, 2))
        // to the start and back is fine
        assertEquals(Waypoints(here, listOf(a), b), reorderWaypoints(a, listOf(b), here, 2, 0))
        assertEquals(Waypoints(a, listOf(b), here), reorderWaypoints(here, listOf(a), b, 0, 2))
    }

    @Test
    fun `the points behind my location still move`() {
        assertEquals(Waypoints(null, listOf(c, b), d), reorderWaypoints(null, listOf(b, c), d, 1, 2))
        assertEquals(Waypoints(null, listOf(d), b), reorderWaypoints(null, listOf(b), d, 2, 1))
    }

    @Test
    fun `nothing to do`() {
        assertNull(reorderWaypoints(a, listOf(b), d, 1, 1))
        assertNull(reorderWaypoints(a, listOf(b), d, 1, 5))
        assertNull(reorderWaypoints(a, emptyList(), null, 0, 1))
    }
}

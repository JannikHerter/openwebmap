package org.openwebmap.app.map

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.traveledPart

class RouteLinesTest {
    private val shape = List(5_000) { LngLat(7.0 + it / 10_000.0, 51.0) }
    private fun snap(index: Int) = Snap(index, LngLat(shape[index].lon + 0.00005, 51.0), 0.0, 0.0)

    @Test
    fun `only metadata can change without redrawing the route lines`() {
        val main = Route("main", TravelMode.CAR, shape = shape, maneuvers = emptyList(), lengthM = 30_000.0, timeS = 2_500.0)
        val other = main.copy(id = "alt")
        val routes = listOf(main, other)
        assertTrue(sameRouteLines(routes, listOf(main.copy(via = listOf("B1"), baselineTimeS = 2_400.0), other)))
        assertFalse(sameRouteLines(routes, listOf(main.copy(shape = shape.toList()), other)))
        assertFalse(sameRouteLines(routes, listOf(main, other.copy(id = "new"))))
        assertFalse(sameRouteLines(routes, routes.reversed()))
        assertFalse(sameRouteLines(routes, emptyList()))
    }

    @Test
    fun `the short end and prefix reproduce the driven line across splits jumps and reversals`() {
        val line = TraveledLine()
        for (i in listOf(0, 1, 254, 255, 256, 257, 383, 384, 4500, 4499, 4300, 0, 4998)) {
            val fix = snap(i)
            line.update(shape, fix)
            if (line.prefix.isNotEmpty()) assertEquals(line.prefix.last(), line.end.first())
            val joined = if (line.prefix.isEmpty()) line.end else line.prefix + line.end.drop(1)
            assertEquals(traveledPart(shape, fix), joined)
            assertTrue(line.end.size <= 257)
        }
    }

    @Test
    fun `nearby fixes keep the prefix and a reroute or dismissal clears both parts`() {
        val line = TraveledLine()
        line.update(shape, snap(4096))
        val prefix = line.prefix
        line.update(shape, snap(4095))
        assertSame(prefix, line.prefix)
        val end = line.end
        line.update(shape, snap(4095).copy(distanceM = 10.0))
        assertSame(end, line.end)
        line.update(shape, null)
        assertSame(prefix, line.prefix)
        assertSame(end, line.end)
        line.update(shape.take(10), null)
        assertTrue(line.prefix.isEmpty() && line.end.isEmpty())
        line.update(shape, snap(500))
        line.update(null, null)
        assertTrue(line.prefix.isEmpty() && line.end.isEmpty())
    }
}

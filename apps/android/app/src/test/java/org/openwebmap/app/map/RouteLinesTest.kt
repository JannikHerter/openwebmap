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
            val prefix = line.prefix.singleOrNull().orEmpty()
            val end = line.end.single()
            if (prefix.isNotEmpty()) assertEquals(prefix.last(), end.first())
            val joined = if (prefix.isEmpty()) end else prefix + end.drop(1)
            assertEquals(traveledPart(shape, fix), joined)
            assertTrue(end.size <= 257)
        }
    }

    @Test
    fun `the way out leaves the return and its traffic visible across both sources`() {
        val out = shape.take(501)
        val route = out + out.dropLast(1).reversed()
        val line = TraveledLine()
        line.update(route, snap(450))
        assertTrue(line.prefix.isEmpty() && line.end.isEmpty())
        val back = snap(449).copy(index = 550)
        line.update(route, back)
        assertTrue(line.prefix.isEmpty())
        assertEquals(listOf(route.subList(500, 551) + back.point), line.end)
    }

    @Test
    fun `a return ending part way along a segment leaves two separate grey stretches`() {
        val route = listOf(shape[0], shape[10], shape[2])
        val line = TraveledLine()
        line.update(route, null)
        line.update(route, snap(5).copy(index = 1))
        assertEquals(listOf(listOf(shape[0], shape[2]), listOf(shape[10], snap(5).point)), line.end)
    }

    @Test
    fun `stops can divide just one pass of a shared segment`() {
        val route = listOf(0, 1, 2, 3, 6, 3, 0).map { shape[it] }
        val line = TraveledLine()
        line.update(route, snap(5).copy(index = 4))
        assertEquals(listOf(listOf(shape[6], snap(5).point)), line.end)
        line.update(route.reversed(), snap(5).copy(index = 1))
        assertTrue(line.end.isEmpty())
    }

    @Test
    fun `a loop can pass its start between two vertices on the way home`() {
        val loop = listOf(shape[6], shape[0], LngLat(7.0, 51.01), shape[10], shape[3])
        val line = TraveledLine()
        line.update(loop, snap(8).copy(index = 3))
        assertEquals(loop.last(), line.end.single().first())
        val lap = loop.subList(1, 4)
        val twice = listOf(shape[6]) + lap + lap + shape[6]
        line.update(twice, snap(2).copy(index = 3))
        assertEquals(listOf(listOf(shape[6], snap(2).point)), line.end)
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

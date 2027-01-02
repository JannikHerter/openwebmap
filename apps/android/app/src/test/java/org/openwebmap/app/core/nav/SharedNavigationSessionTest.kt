package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.testing.routeFixture

/** Every `@Test` there, with the rules shared with the web app. */
class SharedNavigationSessionTest : NavigationSessionTest() {
    override val rules: (Route, List<Place>) -> DriveRules = ::CoreDrive

    @Test
    fun `should the core fail on the way, the old rules go on with the drive`() {
        val route = routeFixture("route/koeln-car.json")
        val metres = cumulative(route.shape)
        fun at(alongM: Double) = pointAlong(route.shape, metres, alongM).point
        val trip = listOf(0.0, 1_000.0, metres.last()).map { Place(id = "$it", name = "$it", lngLat = at(it)) }
        val drive = CoreDrive(route, trip)
        fun move(alongM: Double) = drive.moved(Fix(at(alongM), 13.0, 5.0), asking = false, Speech(VoiceMode.FULL, speaking = false, nowMs = 0))
        assertEquals(listOf(DriveEvent.Stop(1)), (0..1_100 step 20).flatMap { move(it.toDouble()).events }.filterIsInstance<DriveEvent.Stop>())
        // what it kept is gone, as after a mistake in there
        drive.close()
        val after = move(1_120.0)
        assertEquals(1, after.reached)
        assertEquals(1_120.0, after.progress!!.snap.alongM, 5.0)
        assertEquals(emptyList<DriveEvent>(), after.events.filterIsInstance<DriveEvent.Stop>())
    }

    @Test
    fun `should the core fail, the driver is still asked about the stop`() {
        val out = routeFixture("route/koeln-car.json")
        val shape = out.shape + out.shape.dropLast(1).reversed()
        val route = out.copy(shape = shape, maneuvers = emptyList())
        val metres = cumulative(shape)
        val total = metres.last()
        fun at(alongM: Double) = pointAlong(shape, metres, alongM).point
        val trip = listOf(0.0, total / 2, total).map { Place(id = "$it", name = "$it", lngLat = at(it)) }
        val drive = CoreDrive(route, trip)
        fun move(alongM: Double) = drive.moved(Fix(at(alongM), 13.0, 5.0), asking = false, Speech(VoiceMode.FULL, speaking = false, nowMs = 0))
        for (m in listOf(0.0, 20.0, 40.0, total * 0.8, total * 0.8 + 20, total * 0.8 + 40)) move(m)
        assertEquals(Doubt(held = 1), drive.doubt)
        drive.close()
        assertEquals(0, move(total * 0.8 + 60).reached)
        assertEquals(Doubt(held = 1), drive.doubt)
        assertEquals(false, drive.answered(visited = true, asking = false))
        assertEquals(Doubt(), drive.doubt)
        assertEquals(1, move(total * 0.8 + 80).reached)
    }

    @Test
    fun `a stop added to the trip leaves the one before it in doubt, and no other`() {
        fun at(east: Int, north: Int = 0) = LngLat(6.95 + east / 70_120.0, 50.943 + north / 111_195.0)
        fun trip(vararg metres: Int) = metres.map { Place(id = "$it", name = "$it", lngLat = at(it)) }
        fun route(vararg metres: Int) = routeFixture("route/koeln-car.json").copy(shape = metres.map { at(it) }, maneuvers = emptyList())
        val home = trip(0, 12_000, 1000, 0)
        for (fails in listOf(false, true)) for (rulesOf in listOf<(Route, List<Place>) -> DriveRules>(::OldDrive, ::CoreDrive)) {
            fun inDoubt(added: List<Place>): Doubt {
                val drive = rulesOf(route(0, 12_000, 0), home)
                fun move(at: LngLat, nowMs: Long) = drive.moved(Fix(at, 13.0, 5.0), asking = false, Speech(VoiceMode.FULL, speaking = false, nowMs))
                for (m in listOf(0, 20, 3000, 5000)) move(at(m), 0)
                // an hour later, on another street
                for (m in listOf(3000, 2980, 2960)) move(at(m, 200), 3_600_000)
                assertEquals(Doubt(maybe = 2), drive.doubt)
                if (fails) drive.close()
                drive.route(route(2960, 12_000, 0), added, null)
                return drive.doubt
            }
            assertEquals(Doubt(maybe = 2), inDoubt(trip(2960, 12_000, 1000, 0)))
            assertEquals(Doubt(maybe = 1), inDoubt(trip(2960, 12_000, 5000, 1000, 0)))
            assertEquals(Doubt(), inDoubt(trip(2960, 4000, 12_000, 1000, 0)))
        }
    }

    @Test
    fun `a stop added after or in a gap is not asked about`() {
        fun at(east: Int, north: Int = 0) = LngLat(6.95 + east / 70_120.0, 50.943 + north / 111_195.0)
        fun trip(vararg metres: Int) = metres.map { Place(id = "$it", name = "$it", lngLat = at(it)) }
        fun route(vararg metres: Int) = routeFixture("route/koeln-car.json").copy(shape = metres.map { at(it) }, maneuvers = emptyList())
        for (rulesOf in listOf<(Route, List<Place>) -> DriveRules>(::OldDrive, ::CoreDrive)) for (back in listOf(300_000L, 1000L)) {
            val drive = rulesOf(route(0, 12_000), trip(0, 12_000))
            fun move(at: LngLat, nowMs: Long) = drive.moved(Fix(at, 13.0, 5.0), asking = false, Speech(VoiceMode.FULL, speaking = false, nowMs)).events
            for (m in listOf(0, 20, 1000)) move(at(m), 0)
            move(at(2000), back)
            drive.route(route(2000, 12_000), trip(2000, 2500, 12_000), null)
            assertEquals(1, listOf(2100, 2120, 2140).flatMap { move(at(it, 100), 301_000) }.filterIsInstance<DriveEvent.LostRoute>().size)
            assertEquals(Doubt(), drive.doubt)
        }
    }

    /** Out and back along the same road: the core fails after these positions; where the car is after the next. */
    private fun failing(before: (Double) -> Sequence<Double>, after: (Double) -> List<Double>): Double {
        val whole = routeFixture("route/koeln-car.json")
        val out = whole.shape.take(whole.shape.size / 4)
        val shape = out + out.dropLast(1).reversed()
        val route = whole.copy(shape = shape, maneuvers = listOf(whole.maneuvers.first(), whole.maneuvers.last().copy(beginShapeIndex = shape.lastIndex)))
        val metres = cumulative(shape)
        val total = metres.last()
        fun at(alongM: Double) = pointAlong(shape, metres, alongM).point
        val trip = listOf(0.0, total / 2, total).map { Place(id = "$it", name = "$it", lngLat = at(it)) }
        val drive = CoreDrive(route, trip)
        fun move(alongM: Double) = drive.moved(Fix(at(alongM), 13.0, 5.0), asking = false, Speech(VoiceMode.FULL, speaking = false, nowMs = 0))
        before(total).forEach { move(it) }
        drive.close()
        return total - after(total).map { move(it) }.last().progress!!.snap.alongM
    }

    @Test
    fun `failing on the way back along the same road, the drive does not begin again on the way out`() =
        assertEquals(300.0, failing({ total -> generateSequence(0.0) { it + 20 }.takeWhile { it < total - 300 } }, { listOf(it - 300) }), 5.0)

    @Test
    fun `failing while out and back look the same, the way the car moves tells them apart`() =
        assertEquals(240.0, failing({ sequenceOf(it - 300) }, { total -> listOf(300.0, 270.0, 240.0).map { total - it } }), 5.0)
}

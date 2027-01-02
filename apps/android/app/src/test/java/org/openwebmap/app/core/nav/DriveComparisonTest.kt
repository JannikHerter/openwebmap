package org.openwebmap.app.core.nav

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.testing.EnglishStrings
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.FakeVoice
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.routeFixture

/** A recorded drive through Köln (7.7 km, 19 min), as guidance sees it, against its plan. */
@OptIn(ExperimentalCoroutinesApi::class)
class DriveComparisonTest {
    private val http = FakeHttp()
    private val strings = EnglishStrings()
    private val route = routeFixture("route/koeln-car.json")
    private val cum = cumulative(route.shape)
    private val trip = listOf(
        Place(id = "N1", name = "Venloer Straße", lngLat = LngLat(6.9183, 50.9512)),
        Place(id = "N2", name = "Koelnmesse", lngLat = LngLat(6.9805, 50.9423)),
    )

    /** Where a car exactly as fast as planned is after this time. */
    private fun planned(afterS: Double): Double {
        var left = afterS
        for (m in route.maneuvers) {
            if (left < m.timeS) return cum[m.beginShapeIndex] + (cum[m.endShapeIndex] - cum[m.beginShapeIndex]) * left / m.timeS
            left -= m.timeS
        }
        return cum.last()
    }

    private inner class Recorded(val test: TestScope, val session: NavigationSession) {
        val texts = ArrayList<String>()
        val log = DriveLog("1.0", "en", { START + test.testScheduler.currentTime }, { 0 }) { texts += encodeDriveLine(it) }

        /** A second passes, then the car is here. */
        fun move(alongM: Double, speedMps: Double = 8.0, east: Double = 0.0) {
            test.testScheduler.advanceTimeBy(1000)
            test.testScheduler.runCurrent()
            val p = pointAlong(route.shape, cum, alongM).point
            session.onFix(Fix(LngLat(p.lon + east, p.lat), speedMps, 5.0, elapsedMs = test.testScheduler.currentTime))
            session.state.value?.let(log::on)
        }

        fun compared() = compareDrive("1", texts.map { checkNotNull(decodeDriveLine(it)) })!!
    }

    private fun recorded(block: Recorded.() -> Unit) = runTest {
        val scope = CoroutineScope(StandardTestDispatcher(testScheduler))
        try {
            val session = NavigationSession(
                scope, Router(http, { strings.locale }, arriveAtStop = strings::arriveAtStop), TrafficApi(http), strings, FakeVoice(),
                KnownTraffic { testScheduler.currentTime }, { false },
            )
            session.start(route, trip, RouteOptions())
            Recorded(this, session).apply { log.on(session.state.value!!) }.block()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun aDriveAsPlannedButForARedLightShowsWhereTheTimeWent() = recorded {
        val light = planned(300.0)
        var s = 0.0
        while (session.state.value?.arrived == false) {
            s++
            if (s == 300.0) repeat(120) { move(light, speedMps = 0.0) }
            move(planned(s))
        }
        log.end()

        val drive = compared()
        assertTrue(drive.summary.arrived)
        assertEquals("Koelnmesse", drive.summary.destination)
        assertEquals(route.timeS, drive.plannedS, 1.0)
        assertEquals(120.0, drive.summary.lateS!!, 3.0)
        assertEquals(120.0, drive.standingS, 2.0)
        assertEquals(route.lengthM, drive.drivenM, route.lengthM * 0.02)
        assertEquals(0, drive.newRoutes)
        // on time before the light, late after it
        assertEquals(0.0, drive.delays.first { it.at >= START + 200_000 }.lateS, 3.0)
        assertEquals(120.0, drive.delays.first { it.at >= START + 500_000 }.lateS, 3.0)
        // the two minutes belong to one step, the others took as long as planned
        assertEquals(route.maneuvers.count { it.lengthM > 0 }, drive.steps.size)
        val (slow, others) = drive.steps.partition { it.actualS - it.plannedS > 60 }
        assertEquals(120.0, slow.single().let { it.actualS - it.plannedS }, 3.0)
        for (step in others) assertEquals(step.text, step.plannedS, step.actualS, 3.0)
    }

    @Test
    fun aNewRouteAndAnEndBeforeTheDestinationAreTold() = recorded {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        for (s in 1..60) move(planned(s.toDouble()))
        // 150 m beside the route until there is another one
        repeat(10) { move(planned(60.0), east = 150 / 70_000.0) }
        for (s in 1..30) move(planned(60.0 + s))
        log.end()
        val late = session.state.value!!.arrivesAt(START + test.testScheduler.currentTime)
        // told only once
        val size = texts.size
        log.end()
        move(planned(95.0))
        assertEquals(size, texts.size)

        val lines = texts.map { decodeDriveLine(it)!! }
        assertEquals(listOf(false, true), lines.filterIsInstance<DriveRoute>().map { it.reroute })
        assertTrue(lines.filterIsInstance<DriveStatus>().any { it.route == RouteStatus.REROUTING })
        // beside the route guidance knows no arrival
        assertTrue(lines.filterIsInstance<DrivePosition>().any { it.arrivesAt == null })
        val drive = compared()
        assertEquals(1, drive.newRoutes)
        assertFalse(drive.summary.arrived)
        assertEquals(late.toDouble(), drive.summary.arrival!!.toDouble(), 2_000.0)
    }

    @Test
    fun aRecordingCutOffInTheMiddleIsStillCompared() = recorded {
        for (s in 1..90) move(planned(s.toDouble()))
        // (no end: the app was ended, in the middle of a line)
        val drive = compareDrive("1", (texts.dropLast(1) + texts.last().dropLast(20)).mapNotNull(::decodeDriveLine))!!
        assertFalse(drive.summary.arrived)
        assertEquals(0.0, drive.summary.lateS!!, 3.0)
        assertNotNull(drive.steps.firstOrNull())
        assertNull(compareDrive("1", emptyList()))
        assertNull(compareDrive("1", listOf(decodeDriveLine(texts.first())!!)))
    }

    private companion object {
        const val START = 1_800_000_000_000L
    }
}

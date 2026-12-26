package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Test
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
        fun move(alongM: Double) = drive.moved(Fix(at(alongM), 13.0, 5.0), asking = false, Speech(VoiceMode.FULL, speaking = false))
        assertEquals(listOf(DriveEvent.Stop(1)), (0..1_100 step 20).flatMap { move(it.toDouble()).events }.filterIsInstance<DriveEvent.Stop>())
        // what it kept is gone, as after a mistake in there
        drive.close()
        val after = move(1_120.0)
        assertEquals(1, after.reached)
        assertEquals(1_120.0, after.progress!!.snap.alongM, 5.0)
        assertEquals(emptyList<DriveEvent>(), after.events.filterIsInstance<DriveEvent.Stop>())
    }
}

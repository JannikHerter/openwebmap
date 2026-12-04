package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.testing.routeFixture

/** Port of the web app's nav/wording.test.ts (`withLandmark`) and Navigation.tsx `useLandmark`'s choice. */
class LandmarksTest {
    private val near = { name: String -> "Near $name." }

    @Test
    fun `puts the landmark after the turn it belongs to`() {
        assertEquals("Bear right. Near Istanbul. Then turn right.", withLandmark(tidyInstruction("Bear right. Then Turn right.", "en"), "Istanbul", near))
        assertEquals("Turn left onto Heumarkt. Near Aral.", withLandmark("Turn left onto Heumarkt.", "Aral", near))
        assertEquals("Bear right. Then turn right.", withLandmark(tidyInstruction("Bear right. Then Turn right.", "en"), null, near))
    }

    @Test
    fun `the nearest named POI of a landmark kind within 40 m`() {
        val turn = LngLat(6.95, 50.94)
        // ~7 m and ~21 m east of the turn, one 70 m away, one of a kind that moves or isn't seen
        val pois = listOf(
            MapPoi("Aral", "fuel", LngLat(6.9503, 50.94)),
            MapPoi("St. Agnes", "place_of_worship", LngLat(6.9501, 50.94)),
            MapPoi("Far", "fuel", LngLat(6.951, 50.94)),
            MapPoi("Kiosk", "kiosk", LngLat(6.95, 50.94)),
            MapPoi("", "bank", LngLat(6.95, 50.94)),
        )
        assertEquals("St. Agnes", nearestLandmark(pois, turn))
        assertNull(nearestLandmark(pois.drop(2), turn))
    }

    @Test
    fun `none for the start, an arrival or a roundabout's exit`() {
        val route = routeFixture("route/koeln-car.json")
        assertNull(landmarkSpot(route, route.maneuvers.first()))
        assertNull(landmarkSpot(route, route.maneuvers.last()))
        val turn = route.maneuvers.first { !it.isArrival && it.type !in setOf(1, 2, 3, 27) }
        assertEquals(route.shape[turn.beginShapeIndex], landmarkSpot(route, turn))
    }
}

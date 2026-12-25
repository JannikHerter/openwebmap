package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

/** Search along the route (a port of the web app's directions/alongRoute.test.ts, plus the requests). */
class AlongRouteTest {
    // a 22 km straight line north (0.2° latitude)
    private val line = List(21) { LngLat(7.0, 50 + it * 0.01) }
    private fun place(id: String, at: LngLat) = Place(id = id, name = id, lngLat = at)

    @Test
    fun `samples overlapping circles along the whole route`() {
        val (points, radiusKm) = samplePoints(line)
        assertEquals(line.first(), points.first())
        assertEquals(50.2, points.last().lat, 1e-6)
        // spacing between samples is covered by two radii
        val spacingKm = 22.2 / (points.size - 1)
        assertTrue(radiusKm * 2 >= spacingKm)
    }

    @Test
    fun `keeps places near the line, once, in route order`() {
        val result = alongTheLine(
            line,
            listOf(
                place("late", LngLat(7.001, 50.15)),
                place("early", LngLat(6.999, 50.02)),
                place("early", LngLat(6.999, 50.02)),
                place("far", LngLat(7.1, 50.1)), // ~7 km east
            ),
        )
        assertEquals(listOf("early", "late"), result.map { it.place.id })
        assertTrue(result[0].offRouteM < 100)
    }

    @Test
    fun `inserts a stop before the first later waypoint`() {
        val waypoints = listOf(LngLat(7.0, 50.0), LngLat(7.0, 50.1), LngLat(7.0, 50.2))
        assertEquals(1, insertIndex(line, waypoints, 5_000.0))
        assertEquals(2, insertIndex(line, waypoints, 15_000.0))
        // no stops: before the destination
        assertEquals(1, insertIndex(line, listOf(line.first(), line.last()), 15_000.0))
    }

    @Test
    fun `on a route that doubles back, a stop goes before the stops still ahead on the way back`() {
        // out east along one road and back; the car is on the way back, 4 km after turning
        val there = LngLat(7.1, 50.0)
        val outAndBack = listOf(LngLat(7.0, 50.0), there, LngLat(7.0, 50.0))
        val legM = org.openwebmap.app.core.geo.distanceM(outAndBack[0], there)
        val carAlongM = legM + 4_000.0
        // a stop 4 km further on the way back, where the way out passed it too
        val stop = org.openwebmap.app.core.geo.pointAlong(outAndBack, org.openwebmap.app.core.geo.cumulative(outAndBack), legM + 8_000.0).point
        val car = org.openwebmap.app.core.geo.pointAlong(outAndBack, org.openwebmap.app.core.geo.cumulative(outAndBack), carAlongM).point
        val trip = listOf(car, stop, outAndBack.last())
        // a fuel station 2 km ahead (found there by the search) comes before that stop
        assertEquals(1, insertIndex(outAndBack, trip, carAlongM + 2_000.0, carAlongM))
        // one 6 km ahead after it
        assertEquals(2, insertIndex(outAndBack, trip, carAlongM + 6_000.0, carAlongM))
    }

    private val http = FakeHttp()
    private val geocoder = Geocoder(http, { false }, http) { "de" }

    private fun answer(vararg places: Pair<String, LngLat>) = ok(
        """{"type":"FeatureCollection","features":[""" + places.joinToString(",") { (name, at) ->
            """{"type":"Feature","geometry":{"type":"Point","coordinates":[${at.lon},${at.lat}]},"properties":{"name":"$name","osm_type":"N","osm_id":${name.hashCode()},"osm_key":"amenity","osm_value":"fuel"}}"""
        } + "]}",
    )

    @Test
    fun `asks the search index around each sample point for the kind of place, and lists what is near the line`() = runTest {
        http.on("/api/search/reverse") { r ->
            if (r.param("lat")!!.toDouble() < 50.1) answer("Aral" to LngLat(7.002, 50.05), "Shell" to LngLat(7.2, 50.05))
            else answer("Esso" to LngLat(6.998, 50.18), "Aral" to LngLat(7.002, 50.05))
        }
        val found = searchAlongRoute(geocoder, line, listOf("amenity:fuel"))

        assertEquals(listOf("Aral", "Esso"), found.map { it.place.name })
        val asked = http.to("/api/search/reverse")
        val (points, radiusKm) = samplePoints(line)
        assertEquals(points.size, asked.size)
        assertTrue(asked.all { it.param("osm_tag") == "amenity:fuel" && it.param("radius") == radiusKm.toString() && it.param("limit") == "30" })
    }

    @Test
    fun `a point whose search fails adds nothing, all failing is an error`() = runTest {
        http.on("/api/search/reverse") { r ->
            if (r.param("lat")!!.toDouble() < 50.1) throw ApiException("timeout") else answer("Esso" to LngLat(6.998, 50.18))
        }
        assertEquals(listOf("Esso"), searchAlongRoute(geocoder, line, listOf("amenity:fuel")).map { it.place.name })
        http.on("/api/search/reverse") { throw TooManyRequestsException() }
        try {
            searchAlongRoute(geocoder, line, listOf("amenity:fuel"))
            fail("expected an ApiException")
        } catch (e: ApiException) {
            assertTrue(e.tooManyRequests)
        }
    }

    @Test
    fun `a name search biases towards the drive ahead and leaves out passed, already planned and remote places`() = runTest {
        http.on("/api/search/api") {
            answer(
                "Cafe Behind" to LngLat(7.0, 50.09), "Cafe Far" to LngLat(7.2, 50.14),
                "Cafe Stop" to line[14], "Cafe Ahead" to LngLat(7.04, 50.17),
                "Cafe A" to line[11], "Cafe B" to line[12], "Cafe C" to line[13], "Cafe D" to line[15],
            )
        }
        val found = namedStopsAhead(geocoder, line, 11_000.0, "Cafe", listOf(place("via", line[14])))
        assertEquals(listOf("Cafe A", "Cafe B", "Cafe C", "Cafe Ahead"), found.map { it.place.name })
        assertTrue(found.last().alongM > 18_000)
        assertTrue(http.to("/api/search/api").any { it.param("q") == "Cafe" && (it.param("lat")?.toDouble() ?: 0.0) > 50.14 })
    }

    @Test
    fun `while driving, only the part still ahead is searched and listed`() = runTest {
        // 41 places at the start and one ahead: the 40 behind must not crowd it out
        val behind = List(41) { "Behind$it" to LngLat(7.0, 50.0 + it * 0.0002) }
        http.on("/api/search/reverse") { r ->
            if (r.param("lat")!!.toDouble() < 50.1) answer(*behind.toTypedArray()) else answer("Esso" to LngLat(6.998, 50.18), *behind.toTypedArray())
        }
        val found = searchAlongRoute(geocoder, line, listOf("amenity:fuel"), aheadOfM = 11_000.0)
        assertEquals(listOf("Esso"), found.map { it.place.name })
        // the search points lie ahead too
        assertTrue(http.to("/api/search/reverse").all { it.param("lat")!!.toDouble() >= 50.098 })
    }

    @Test
    fun `on a route that doubles back, a place ahead on the way back is not taken for one passed`() = runTest {
        // out east along one road and back: the car is on the way back, 1 km short of where it started
        val there = LngLat(7.06, 50.0)
        val outAndBack = listOf(LngLat(7.0, 50.0), there, LngLat(7.0, 50.0))
        val legM = org.openwebmap.app.core.geo.distanceM(outAndBack[0], there)
        http.on("/api/search/reverse") { answer("Esso" to LngLat(7.002, 50.0005)) }
        val found = searchAlongRoute(geocoder, outAndBack, listOf("amenity:fuel"), aheadOfM = 2 * legM - 1_000.0)
        assertEquals(listOf("Esso"), found.map { it.place.name })
        // where it comes on the way back, not on the way out
        assertTrue(found.single().alongM > 2 * legM - 1_000.0)
    }

    @Test
    fun `a place just passed on a straight road is not offered as one ahead`() = runTest {
        val road = listOf(LngLat(7.0, 50.0), LngLat(7.1, 50.0))
        val legM = org.openwebmap.app.core.geo.distanceM(road[0], road[1])
        // the car is halfway; one station 500 m behind it, one 2 km ahead
        http.on("/api/search/reverse") {
            answer("Behind" to LngLat(7.05 - 0.007, 50.0003), "Ahead" to LngLat(7.05 + 0.028, 50.0003))
        }
        val found = searchAlongRoute(geocoder, road, listOf("amenity:fuel"), aheadOfM = legM / 2)
        assertEquals(listOf("Ahead"), found.map { it.place.name })
    }
}

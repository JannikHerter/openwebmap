package org.openwebmap.app.core.trip

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.RoutingException
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.text

/** Port of the web app's trip/roundTrip.test.ts, junctions.test.ts and meeting.test.ts, plus the router's requests. */
class TripToolsTest {
    private val start = LngLat(6.9583, 50.9413)

    @Test
    fun `a round trip leaves more room for driving detours, especially on short loops`() {
        // Fraction of the requested length covered by straight lines between the pins.
        fun straight(mode: TravelMode, km: Int): Double {
            val points = roundTripPoints(start, km * 1000.0, 182.0, mode)
            assertEquals(3, points.size)
            return lineLength(listOf(start) + points + start) / (km * 1000.0)
        }

        assertEquals(0.56, straight(TravelMode.CAR, 50), 0.005)
        assertEquals(0.64, straight(TravelMode.CAR, 100), 0.005)
        assertEquals(0.69, straight(TravelMode.BIKE, 50), 0.005)
        assertEquals(0.69, straight(TravelMode.WALK, 5), 0.005)
    }

    @Test
    fun `all stops are equally far from the circle's centre, another bearing another loop`() {
        val points = roundTripPoints(start, 10_000.0, 0.0, TravelMode.BIKE)
        val (a, b, c) = points
        // bearing 0: the middle stop is straight north of the start, across the circle
        assertEquals(start.lon, b.lon, 1e-5)
        assertTrue(b.lat > start.lat)
        assertEquals(distanceM(start, b), distanceM(a, c), 10.0)
        assertNotEquals(points, roundTripPoints(start, 10_000.0, 120.0, TravelMode.BIKE))
        assertTrue(isLoop(listOf(start) + points + start))
        assertTrue(!isLoop(listOf(start, b, start)))
    }

    // two "12"s in different towns; the trip near Utrecht uses the near one
    private val junctions = indexJunctions(listOf(
        Junction(LngLat(5.1, 52.09), "12"),
        Junction(LngLat(6.5, 52.5), "12"),
        Junction(LngLat(5.12, 52.1), "45"),
        Junction(LngLat(5.15, 52.11), "07"),
        Junction(LngLat(4.0, 51.0), "07"),
    ))

    @Test
    fun `reads junction numbers as people write them`() {
        assertEquals(listOf("12", "45", "7", "33"), parseJunctionNumbers("12 - 45, 07 > 33"))
        assertEquals(emptyList<String>(), parseJunctionNumbers("  "))
    }

    @Test
    fun `takes each junction nearest to the one before, and says which is missing where`() {
        assertEquals(
            JunctionsResolved.Found(listOf(LngLat(5.1, 52.09), LngLat(5.12, 52.1), LngLat(5.15, 52.11))),
            resolveJunctions(junctions, listOf("12", "45", "7"), LngLat(5.09, 52.09)),
        )
        assertEquals(JunctionsResolved.Missing("99", "12"), resolveJunctions(junctions, listOf("12", "99"), LngLat(5.09, 52.09)))
        assertEquals(JunctionsResolved.Missing("45"), resolveJunctions(junctions, listOf("45"), LngLat(8.0, 50.0)))
    }

    @Test
    fun `reads the server's junction file`() {
        assertEquals(
            listOf(Junction(LngLat(5.1, 52.09), "12"), Junction(LngLat(6.5, 52.5), "07")),
            parseJunctions("""[[5.1,52.09,"12"],[6.5,52.5,"07"],["bad"]]"""),
        )
        assertEquals(emptyList<Junction>(), parseJunctions("<html>"))
    }

    private fun place(id: String) = Place(id, id, LngLat(7.0, 51.0))

    @Test
    fun `the meeting point's middle and search radius`() {
        assertEquals(LngLat(7.0, 51.0), meetingCentre(listOf(LngLat(6.0, 50.0), LngLat(8.0, 52.0))))
        val near = listOf(LngLat(7.0, 51.0), LngLat(7.001, 51.0))
        assertEquals(1.5, meetingRadiusKm(near, meetingCentre(near)), 0.0)
        val far = listOf(LngLat(4.0, 52.0), LngLat(13.0, 52.0))
        assertEquals(12.0, meetingRadiusKm(far, meetingCentre(far)), 0.0)
    }

    @Test
    fun `prefers the place that is fair, breaks ties by the total, drops what someone can't reach`() {
        val fair = rankMeetingPlaces(listOf(place("unfair"), place("fair")), listOf(listOf(60.0, 900.0), listOf(1800.0, 1000.0)))
        assertEquals(listOf("fair", "unfair"), fair.map { it.place.id })
        assertEquals(listOf(900.0, 1000.0), fair[0].timesS)
        assertEquals(listOf("b", "a"), rankMeetingPlaces(listOf(place("a"), place("b")), listOf(listOf(600.0, 300.0), listOf(600.0, 600.0))).map { it.place.id })
        assertEquals(listOf("ok"), rankMeetingPlaces(listOf(place("island"), place("ok")), listOf(listOf(100.0, 200.0), listOf(null, 300.0))).map { it.place.id })
    }

    @Test
    fun `times everyone to the candidates nearest the middle, as many as one request allows`() = runTest {
        val far = (1..20).map { Place("p$it", "p$it", LngLat(7.0 + it * 0.01, 51.0)) }
        assertEquals(12, meetingCandidates(far, LngLat(7.0, 51.0), 2).size)
        assertEquals(listOf("p1", "p2"), meetingCandidates(far, LngLat(7.0, 51.0), 50).map { it.id })

        val http = FakeHttp()
        http.on("/api/route/sources_to_targets") { ok("""{"sources_to_targets":[[{"time":60},{"time":null}],[{"time":120},{}]]}""") }
        val times = Router(http, { "en" }) { "" }.travelTimes(listOf(start, start), listOf(start, start), TravelMode.BIKE, RouteOptions())
        assertEquals(listOf(listOf(60.0, null), listOf(120.0, null)), times)
        assertEquals("bicycle", http.requests.single().json["costing"].text)
    }

    @Test
    fun `where the matrix misses the way out, check a few drives and keep only places everyone reaches`() = runTest {
        val museum = LngLat(6.964, 50.9315)
        val people = listOf(start, museum)
        val cafes = (0..3).map { Place("$it", "Café $it", LngLat(6.96 + it * 0.001, 50.937)) }
        val http = FakeHttp()
        val router = Router(http, { "en" }) { "" }
        http.on("/api/route/sources_to_targets") { r ->
            // Even the one time from the museum starts at a road over a kilometre away.
            ok("""{"sources":${r.json["sources"]},"targets":${r.json["targets"]},"sources_to_targets":[
                [{"time":180},{"time":240},{"time":300},{"time":1200}],
                [{"time":null},{"time":null},{"time":60,"begin_lon":6.964,"begin_lat":50.95},{"time":null}]]}""")
        }
        http.on("/api/route/route") { r ->
            val to = r.json["locations"]!!.jsonArray.last().jsonObject["lon"].text!!.toDouble()
            if (to == cafes[2].lngLat.lon) return@on HttpResponse(400, fixture("route/error-442.json"))
            // One good route and one ending far from the café.
            val shape = encodePolyline(listOf(museum, if (to == cafes[0].lngLat.lon) cafes[0].lngLat else start), 6)
            ok("""{"trip":{"summary":{"length":2,"time":420},"legs":[{"shape":"$shape"}]}}""")
        }
        suspend fun find() = meetingPlaces(router, people, cafes, TravelMode.CAR, RouteOptions(avoidTolls = true))
        assertEquals(listOf(MeetingPlace(cafes[0], listOf(180.0, 420.0))), find())
        val drives = http.to("/api/route/route")
        assertEquals(3, drives.size)
        val matrix = http.to("/api/route/sources_to_targets").single().json
        assertTrue(drives.all { it.json["costing_options"] == matrix["costing_options"] })
        assertTrue(drives.all { it.json["locations"]!!.jsonArray.first().jsonObject["lat"].text == "50.9315" })
        http.on("/api/route/route") { HttpResponse(400, fixture("route/error-442.json")) }
        assertEquals(null, find())
        assertEquals(emptyList<MeetingPlace>(), meetingPlaces(router, people, emptyList(), TravelMode.CAR, RouteOptions()))
    }

    @Test
    fun `routes a gap in a split trace without adding a stop or losing the destination`() = runTest {
        val points = (0..3).map { LngLat(7.0 + it / 1000.0, 51.0) }
        fun trip(i: Int): String {
            val shape = encodePolyline(points.subList(i, i + 2), 6)
            return """{"legs":[{"shape":"$shape","maneuvers":[{"type":4}]}],"summary":{"length":0.07,"time":15}}"""
        }
        val http = FakeHttp()
        http.on("/api/route/trace_route") { ok("""{"trip":${trip(0)},"alternates":[{"trip":${trip(2)}}]}""") }
        http.on("/api/route/route") { ok("""{"trip":${trip(1)}}""") }
        val router = Router(http, { "en" }) { "" }
        val route = router.trackRoute(points, TravelMode.BIKE, RouteOptions())
        assertEquals(points, route.shape)
        assertEquals(210.0, route.lengthM, 0.01)
        assertEquals(listOf(45.0), route.legTimesS)
        assertEquals(null, route.maneuvers.single().stop)

        http.on("/api/route/route") { HttpResponse(400, """{"error_code":442}""") }
        val failure = runCatching { router.trackRoute(points, TravelMode.BIKE, RouteOptions()) }.exceptionOrNull()
        assertTrue(failure is RoutingException && failure.noRoute)
    }

    @Test
    fun `follows a track over the roads, thinned for the request`() = runTest {
        val http = FakeHttp()
        http.on("/api/route/trace_route") { ok(fixture("route/koeln-bike.json")) }
        val track = (0 until 4000).map { LngLat(6.95 + it * 1e-5, 50.94) }
        val route = Router(http, { "en" }) { "" }.trackRoute(track, TravelMode.BIKE, RouteOptions())
        assertEquals("track", route.id)
        val body = http.requests.single().json
        assertEquals("map_snap", body["shape_match"].text)
        val shape = body["shape"]!!.jsonArray
        assertTrue(shape.size <= 1500)
        // the last point is kept
        assertEquals(track.last().lon, (shape.last() as kotlinx.serialization.json.JsonObject)["lon"].text!!.toDouble(), 1e-9)
    }
}

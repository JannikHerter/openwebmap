package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

private val FUEL = AlongQuery(listOf("amenity:fuel"))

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
    private val feed = AlongCharging(ChargingApi(http), "Charging")
    private val charging = AlongQuery(Category.CHARGING.osmTags)
    private val stations = "/api/places/v1/charging/along"

    private fun answer(vararg places: Pair<String, LngLat>) = ok(
        """{"type":"FeatureCollection","features":[""" + places.joinToString(",") { (name, at) ->
            """{"type":"Feature","geometry":{"type":"Point","coordinates":[${at.lon},${at.lat}]},"properties":{"name":"$name","osm_type":"N","osm_id":${name.hashCode()},"osm_key":"amenity","osm_value":"fuel"}}"""
        } + "]}",
    )

    /** The geocoder's `/along`: `answer` with how many there are. */
    private fun along(total: Int, complete: Boolean, vararg places: Pair<String, LngLat>) =
        ok(answer(*places).body.dropLast(1) + ""","total":$total,"complete":$complete}""")

    @Test
    fun `one question for the whole route`() = runTest {
        http.on("/api/search/along") { along(90, true, "Esso" to LngLat(6.998, 50.18), "Aral" to LngLat(7.002, 50.05), "Far" to LngLat(7.1, 50.1)) }
        val found = searchAlongRoute(geocoder, line, FUEL)
        assertEquals(listOf("Aral", "Esso"), found.places.map { it.place.name })
        assertEquals(90 to true, found.total to found.complete)
        val asked = http.requests.single()
        assertEquals(listOf("amenity:fuel", "1550", "40", null), listOf("osm_tag", "within", "limit", "q").map(asked::param))
        assertEquals(listOf(line.first(), line.last()), org.openwebmap.app.core.geo.decodePolyline(asked.param("line")!!, 5))
    }

    @Test
    fun `toilets on a walk keep OSM matches and add only distinct sites near the route`() = runTest {
        val query = AlongQuery(Category.TOILETS.osmTags)
        val path = "/api/places/v1/facilities"
        http.on("/api/search/along") { ok(along(1, true, "Station" to line[10]).body.replace("fuel", "toilets")) }
        http.on(path) {
            ok("""[
                {"id":"a","kind":"toilets","location":"Station WC","lngLat":[7,50.10005],"access":"€0.50","credit":"City"},
                {"id":"b","kind":"toilets","location":"Park WC","lngLat":[7,50.02],"access":"07:00–22:00","credit":"City"},
                {"id":"c","kind":"toilets","location":"Far","lngLat":[7.05,50.1],"access":"24h","credit":"City"}
            ]""")
        }
        val found = searchAlongRoute(geocoder, line, query, facilitiesHttp = http)
        assertEquals(listOf("Park WC", "Station"), found.places.map { it.place.name })
        assertEquals(2 to true, found.total to found.complete)
        assertEquals("€0.50", found.places.last().place.facility?.access)
        assertEquals("City", found.places.first().place.facility?.credit)
        assertTrue(found.places.first().place.tags.isEmpty())
        assertEquals(50.1, http.to(path).single().param("lat")!!.toDouble(), 1e-6)

        searchAlongRoute(geocoder, line, query)
        searchAlongRoute(geocoder, line, query.copy(extra = listOf("fee:no")), facilitiesHttp = http)
        searchAlongRoute(geocoder, listOf(LngLat(7.0, 45.0), line.first()), query, facilitiesHttp = http)
        assertEquals(1, http.to(path).size)
    }

    @Test
    fun `charging by kind adds only missing sites in route order and keeps the city publisher`() = runTest {
        http.on("/api/search/along") { along(2, true, "Hub" to line[10], "22" to line.last()) }
        http.on(stations) {
            ok("""{"locations":[
                {"id":"end","name":"Last","lngLat":[7,50.19],"source":"bnetza"},
                {"id":"close","operator":"Other","lngLat":[7.0001,50.1]},
                {"id":"operator","operator":"Hub GmbH","lngLat":[7.002,50.1]},
                {"id":"first","operator":"First","lngLat":[7,50.02],"source":"hamburg"},
                {"id":"far","lngLat":[7.022,50.1]}
            ]}""")
        }
        val query = alongQuery("charging station", "en")
        assertEquals(charging, query)
        val found = searchAlongRoute(geocoder, line, query, charging = feed)
        assertEquals(listOf("First", "Hub", "Last"), found.places.map { it.place.name })
        assertEquals(3 to true, found.total to found.complete)
        assertEquals("charging:bnetza:first", found.places.first().place.id)
        assertEquals("hamburg", found.places.first().charging?.source)
        val asked = http.to(stations).single()
        assertEquals(http.to("/api/search/along").single().param("line"), asked.param("line"))
        assertEquals("1550", asked.param("within"))
        assertEquals(null, asked.param("minKw"))
        assertTrue("hamburg" in asked.param("sources")!!.split(","))
        for (other in listOf(FUEL, AlongQuery(name = "Hub"), charging.copy(extra = listOf("fee:no")))) {
            searchAlongRoute(geocoder, line, other, charging = feed)
        }
        assertEquals(1, http.to(stations).size)
    }

    @Test
    fun `charging on a long route stays inside the service limits and keeps both ends`() = runTest {
        val far = listOf(LngLat(7.0, 45.0), LngLat(7.0, 50.0))
        http.on("/api/search/along") { along(0, true) }
        val nearStart = List(60) { """{"id":"$it","lngLat":[7,${45.01 + it * 0.001}]}""" }
        http.on(stations) { r ->
            val start = decodePolyline(r.param("line")!!, 5).first()
            val sites = if (start == far.first()) nearStart else listOf("""{"id":"end","name":"Last","lngLat":[7,50]}""")
            ok("""{"locations":[${sites.joinToString(",")},{"id":"shared","lngLat":[7,47.55]}]}""")
        }
        val found = searchAlongRoute(geocoder, far, charging, charging = feed)
        val parts = http.to(stations).map { decodePolyline(it.param("line")!!, 5) }
        assertEquals(18, parts.size)
        assertTrue(parts.all { it.size in 2..2000 && lineLength(it) <= 300_000 })
        assertTrue(parts.zipWithNext().all { (a, b) -> a.last() == b.first() })
        assertEquals(62 to true, found.total to found.complete)
        assertEquals(40, found.places.size)
        assertEquals("Last", found.places.last().place.name)
        assertTrue(found.places.zipWithNext().all { (a, b) -> a.alongM <= b.alongM })
        assertEquals(1, found.places.count { it.charging?.id == "shared" })
    }

    @Test
    fun `the car keeps the next charger even when another in that stretch is closer to the road`() = runTest {
        http.on("/api/search/along") { along(0, true) }
        http.on(stations) {
            ok("""{"locations":[
                {"id":"passed","lngLat":[7,50.09]},
                {"id":"near","lngLat":[7.005,50.111]},
                {"id":"nearer road","lngLat":[7,50.14]},
                {"id":"later","lngLat":[7,50.18]}
            ]}""")
        }
        val found = searchNextAlongRoute(geocoder, line, charging, 11_120.0, enough = 2, carChargersOnly = true, charging = feed)
        assertEquals(listOf("near", "later"), found.places.map { it.charging?.id })
        assertEquals(50.1, decodePolyline(http.to(stations).single().param("line")!!, 5).first().lat, 1e-3)
        assertTrue(found.places.all { it.alongM > 11_120.0 })
    }

    @Test
    fun `a missing charging reply leaves mapped sites and marks the answer partial`() = runTest {
        http.on("/api/search/along") { along(1, true, "Hub" to line[10]) }
        val found = searchAlongRoute(geocoder, line, charging, charging = feed)
        assertEquals("Hub", found.places.single().place.name)
        assertEquals(false, found.complete)
        // Without live feeds (on the phone itself), don't ask again.
        assertTrue(searchAlongRoute(geocoder, line, charging).complete)
        assertEquals(1, http.to(stations).size)
    }

    @Test
    fun `while driving, the server is asked for the part ahead, a car for more chargers`() = runTest {
        http.on("/api/search/along") { along(2, true, "Behind" to LngLat(7.0, 50.09), "Ahead" to LngLat(7.0, 50.15)) }
        val found = searchAlongRoute(geocoder, line, FUEL, aheadOfM = 11_120.0, carChargersOnly = true)
        assertEquals(listOf("Ahead"), found.places.map { it.place.name })
        val asked = http.requests.single()
        assertEquals(50.1, org.openwebmap.app.core.geo.decodePolyline(asked.param("line")!!, 5).first().lat, 1e-3)
        assertEquals("100", asked.param("limit"))
    }

    @Test
    fun `a long route's line fits into a request and says how far off it may be`() {
        assertEquals(50.0, lineToSend(line).offM, 0.0)
        // 3,000 km of bends every kilometre
        val long = List(6000) { LngLat(it * 0.007, 50 + 0.002 * kotlin.math.sin(it.toDouble()) + kotlin.math.sin(it / 100.0)) }
        val (sent, offM) = lineToSend(long)
        assertTrue(java.net.URLEncoder.encode(sent, "UTF-8").length <= 5500)
        assertTrue(offM > 50)
        val near = org.openwebmap.app.core.geo.decodePolyline(sent, 5)
        for (i in long.indices step 50) assertTrue(org.openwebmap.app.core.geo.snapToLine(near, long[i])!!.distanceM <= offM * 1.5)
    }

    @Test
    fun `a chain is asked for by name, a kind of place by its tags`() {
        assertEquals(AlongQuery(listOf("leisure:playground", "leisure:indoor_play")), alongQuery("Spielplatz", "en"))
        assertEquals(AlongQuery(name = "Lidl"), alongQuery("Lidl", "en"))
        assertEquals(AlongQuery(name = "Zoo Berlin"), alongQuery("Zoo Berlin", "en"))
        assertEquals(AlongQuery(name = "Spielplatz in Köln"), alongQuery("Spielplatz in Köln", "en"))
        assertEquals(AlongQuery(org.openwebmap.app.core.model.Category.FUEL.osmTags), alongQuery("Tankstelle", "en"))
        assertTrue(alongQuery("Pizza", "en").extra.single().startsWith("cuisine:pizza"))
    }

    @Test
    fun `a server without the question is asked around points, and gaps are said`() = runTest {
        http.on("/api/search/along") { org.openwebmap.app.core.api.HttpResponse(404, "") }
        http.on("/api/search/reverse") { answer("Aral" to LngLat(7.002, 50.05)) }
        assertTrue(searchAlongRoute(geocoder, line, FUEL).complete)
        // 480 km: 14 circles of 12 km don't cover them
        val far = listOf(LngLat(13.4, 52.5), LngLat(6.4, 52.5))
        assertEquals(false, searchAlongRoute(geocoder, far, FUEL).complete)
        // no connection: the phone's own places, if it has some
        http.on("/api/search/along") { throw ApiException("no connection") }
        assertEquals(listOf("Aral"), searchAlongRoute(geocoder, line, FUEL).places.map { it.place.name })
    }

    // what a stop costs (web: "what a stop costs")

    private fun at(alongM: Double) = AlongPlace(place("$alongM", LngLat(7.0, 50 + alongM / 111_195)), alongM, 0.0)

    @Test
    fun `asks the router for places near each other together, never across a stop`() {
        val places = listOf(1, 2, 3, 30, 60, 61).map { at(it * 1000.0) }
        fun groups(vararg stopsM: Double) = groupAlong(places, 50_000.0, stopsM.toList()).map { g -> g.map { (it.alongM / 1000).toInt() } }
        assertEquals(listOf(listOf(1, 2, 3, 30), listOf(60, 61)), groups())
        assertEquals(listOf(listOf(1, 2), listOf(3, 30), listOf(60, 61)), groups(2_500.0))
        // a matrix of 10 × 10 is the most the router answers
        assertEquals(listOf(9, 9, 2), groupAlong(List(20) { at(it.toDouble()) }, 50_000.0, emptyList()).map { it.size })
    }

    private fun maneuver(from: Int, to: Int, timeS: Double, stop: Int? = null) =
        Maneuver(type = 1, instruction = "", stop = stop, lengthM = 0.0, timeS = timeS, beginShapeIndex = from, endShapeIndex = to)

    /** 1,000 s to each place and on from it, 1,500 s without one: what each place adds, and the ends asked for. */
    private suspend fun detours(
        maneuvers: List<Maneuver>, vararg alongM: Double, missed: Int? = null, router: FakeHttp = FakeHttp(),
        options: RouteOptions = RouteOptions(), walk: List<LngLat>? = null, alternative: Boolean = false,
    ): Pair<List<Double?>, List<String>> {
        router.on("/api/route/sources_to_targets") { r ->
            val (from, to) = listOf("sources", "targets").map { r.json[it]!!.jsonArray.size }
            fun time(i: Int, j: Int) = if (i == missed) null else if (i == 0 && j == to - 1) 1500 else 1000
            ok("""{"sources_to_targets":${List(from) { i -> List(to) { j -> """{"time":${time(i, j)}}""" } }}}""")
        }
        val shape = walk ?: line
        val route = Route(id = "0", mode = if (walk == null) TravelMode.CAR else TravelMode.WALK, shape = shape, maneuvers = maneuvers, lengthM = lineLength(shape), timeS = 1500.0)
        val known = mutableMapOf<String, Double?>()
        findDetours(Router(router, { "en" }) { "" }, route, alongM.map(::at), options, alternative) { id, seconds -> known[id] = seconds }
        fun lat(p: kotlinx.serialization.json.JsonElement) = "%.2f".format(java.util.Locale.ROOT, p.jsonObject["lat"]!!.jsonPrimitive.double)
        return known.values.toList() to router.to("/api/route/sources_to_targets").map { lat(it.json["sources"]!!.jsonArray.first()) + " - " + lat(it.json["targets"]!!.jsonArray.last()) }
    }

    @Test
    fun `a stop costs the way there and on, minus the way without it`() = runTest {
        assertEquals(listOf(500.0) to listOf("50.00 - 50.18"), detours(listOf(maneuver(0, 20, 1500.0)), 5_000.0))
        // up to the trip's own stops: going to them costs nothing more
        val trip = listOf(maneuver(0, 10, 900.0), maneuver(10, 10, 0.0, stop = 1), maneuver(10, 20, 900.0))
        assertEquals(listOf("50.00 - 50.10", "50.10 - 50.20"), detours(trip, 9_000.0, 13_000.0).second)
        // compared with the chosen route where that is slower than the router's, not only timed differently
        assertEquals(listOf(100.0), detours(listOf(maneuver(0, 20, 1900.0)), 12_000.0).first)
        assertEquals(listOf(500.0), detours(listOf(maneuver(0, 20, 1600.0)), 12_000.0).first)
    }

    @Test
    fun `allows a different street all the way to the end of a short walk`() = runTest {
        val walk = line.take(4) // 3.3 km
        // The default walk can avoid a busy road both before and after the stop. The matrix ignores it.
        val start = detours(listOf(maneuver(0, 3, 1620.0)), 0.0, 400.0, walk = walk)
        assertEquals(listOf(500.0, 500.0) to listOf("50.00 - 50.03"), start)
        // The two extra minutes of a chosen alternative don't count against the stop.
        val end = detours(listOf(maneuver(0, 3, 1620.0)), 3200.0, walk = walk, alternative = true)
        assertEquals(listOf(380.0) to listOf("50.00 - 50.03"), end)
        // On a longer walk the matrix stays local.
        assertEquals(listOf("50.00 - 50.01"), detours(listOf(maneuver(0, 20, 15000.0)), 0.0, walk = line).second)
    }

    @Test
    fun `a route is asked for where the matrix misses the way to a service area`() = runTest {
        val router = FakeHttp()
        router.on("/api/route/route") { ok("""{"trip":{"summary":{"time":2100,"length":30},"legs":[{"shape":"??okhB?"}]}}""") }
        val route = listOf(maneuver(0, 20, 1500.0))
        assertEquals(listOf(600.0, 500.0), detours(route, 5_000.0, 6_000.0, missed = 1, router = router).first)
        assertEquals(3, router.to("/api/route/route").single().json["locations"]!!.jsonArray.size)
    }

    @Test
    fun `compares like with like for a driver with a motorway speed of their own`() = runTest {
        // the route's time has it, the matrix doesn't: 400 s slower is the driver, not the route
        val own = RouteOptions(speeds = mapOf(TravelMode.CAR to 90.0))
        assertEquals(listOf(500.0), detours(listOf(maneuver(0, 20, 1900.0)), 5_000.0, options = own).first)
    }

    @Test
    fun `a driver gets the next ones, and those far ahead only when there are few`() = runTest {
        val far = listOf(LngLat(7.0, 45.0), LngLat(7.0, 50.0))
        // one after 5 km, and of a line that goes farther only the one after 500 km
        http.on("/api/search/along") { r ->
            val end = org.openwebmap.app.core.geo.decodePolyline(r.param("line")!!, 5).last()
            answer(if (end.lat > 49.9) "Far" to LngLat(7.0, 49.5) else "Next" to LngLat(7.0, 45.05))
        }
        suspend fun names(enough: Int) = searchNextAlongRoute(geocoder, far, FUEL, 0.0, enough).places.map { it.place.name }
        assertEquals(listOf("Next"), names(enough = 1))
        assertEquals(listOf("Next", "Far"), names(enough = 2))
    }

    @Test
    fun `asks the search index around each sample point for the kind of place, and lists what is near the line`() = runTest {
        http.on("/api/search/reverse") { r ->
            if (r.param("lat")!!.toDouble() < 50.1) answer("Aral" to LngLat(7.002, 50.05), "Shell" to LngLat(7.2, 50.05))
            else answer("Esso" to LngLat(6.998, 50.18), "Aral" to LngLat(7.002, 50.05))
        }
        val found = searchAlongRoute(geocoder, line, FUEL).places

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
        assertEquals(listOf("Esso"), searchAlongRoute(geocoder, line, FUEL).places.map { it.place.name })
        http.on("/api/search/reverse") { throw TooManyRequestsException() }
        try {
            searchAlongRoute(geocoder, line, FUEL).places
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
        val found = searchAlongRoute(geocoder, line, FUEL, aheadOfM = 11_000.0).places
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
        val found = searchAlongRoute(geocoder, outAndBack, FUEL, aheadOfM = 2 * legM - 1_000.0).places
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
        val found = searchAlongRoute(geocoder, road, FUEL, aheadOfM = legM / 2).places
        assertEquals(listOf("Ahead"), found.map { it.place.name })
    }
}

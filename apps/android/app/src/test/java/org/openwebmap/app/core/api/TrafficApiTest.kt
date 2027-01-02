package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.PlannedLeg
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.fixtureJson
import org.openwebmap.app.testing.ok

/**
 * The traffic service's client against recorded answers, and its pure parts (ports of the web
 * app's traffic/flow.test.ts, grid.test.ts and api.test.ts).
 */
class TrafficApiTest {
    private val http = FakeHttp()
    private val traffic = TrafficApi(http)

    private suspend fun failure(block: suspend () -> Any?): ApiException {
        try {
            block()
        } catch (e: ApiException) {
            return e
        }
        fail("expected an ApiException")
        throw IllegalStateException()
    }

    // ---- flow ----

    private val line = listOf(LngLat(6.0, 50.0), LngLat(6.1, 50.1))
    private val shapes = FlowShapes("e1", mapOf(1L to line, 2L to line, 3L to line))
    private val speeds = FlowSpeedsResponse("e1", listOf(listOf(1.0, 95.0, 100.0, 0.0), listOf(3.0, 20.0, 0.0, 3.0)))

    @Test
    fun `puts speeds on the shapes and leaves out shapes without one`() {
        assertEquals(
            listOf(FlowSegment(1, FlowLevel.FREE, 95.0, line), FlowSegment(3, FlowLevel.JAM, 20.0, line)),
            joinFlow(shapes, speeds),
        )
    }

    @Test
    fun `asks for new shapes when the ids come from another run of the service`() {
        assertNull(joinFlow(shapes, speeds.copy(epoch = "e2")))
    }

    @Test
    fun `asks for new shapes when many segments are new, not for a few`() {
        fun more(n: Int) = speeds.copy(speeds = speeds.speeds + List(n) { listOf(100.0 + it, 50.0, 0.0, 2.0) })
        assertNull(joinFlow(shapes, more(30)))
        assertEquals(2, joinFlow(shapes, more(20))?.size)
    }

    @Test
    fun `knows the five levels by their index and skips one it does not know`() {
        val all = FlowSpeedsResponse("e1", List(6) { listOf(1.0, 50.0, 0.0, it.toDouble()) })
        assertEquals(
            listOf(FlowLevel.FREE, FlowLevel.MODERATE, FlowLevel.SLOW, FlowLevel.JAM, FlowLevel.CLOSED),
            joinFlow(shapes, all)!!.map { it.level },
        )
    }

    // ---- the grid of views ----

    @Test
    fun `the grid cell contains the view it was asked for`() {
        val view = BBox(6.91, 50.92, 7.01, 50.97)
        assertTrue(snapToGrid(view, 13.0).contains(view))
    }

    @Test
    fun `gives nearby views the same request`() {
        assertEquals(snapToGrid(BBox(6.91, 50.92, 7.01, 50.97), 13.0), snapToGrid(BBox(6.915, 50.925, 7.012, 50.968), 13.0))
        // within a zoom level too
        assertEquals(snapToGrid(BBox(6.91, 50.92, 7.01, 50.97), 13.0), snapToGrid(BBox(6.91, 50.92, 7.01, 50.97), 13.9))
    }

    @Test
    fun `uses coarser cells further out`() {
        val fine = snapToGrid(BBox(6.9, 50.9, 7.0, 51.0), 13.0)
        val coarse = snapToGrid(BBox(6.9, 50.9, 7.0, 51.0), 9.0)
        assertTrue(coarse.east - coarse.west > fine.east - fine.west)
    }

    @Test
    fun `snaps to cells of 720 degrees by two to the zoom, to four decimals`() {
        // 0.3515625° at zoom 11
        assertEquals(BBox(6.6797, 50.625, 7.0313, 51.3281), snapToGrid(BBox(6.9, 50.9, 7.0, 51.0), 11.0))
        assertEquals(BBox(-0.3516, 50.625, 0.3516, 51.3281), snapToGrid(BBox(-0.1, 50.9, 0.1, 51.0), 11.4))
    }

    // ---- events ----

    private fun event(path: String) = parseEvent(Json.parseToJsonElement(fixture(path)))!!

    @Test
    fun `reads a closure of the Autobahn feed in full`() {
        val closure = event("traffic/event-autobahn-closure.json")
        assertEquals("autobahn:2026-058625--vi-fbm.2026-11-23_07-00-00-000.devi-bs.2026-11-23_00-00-00-000_001.de1", closure.id)
        assertEquals("autobahn", closure.source)
        assertEquals(TrafficEventKind.CLOSURE, closure.kind)
        assertEquals("A44 Schallschutzarbeiten Sperrung Einfahrt Reichswaldallee (Anschlussstelle)", closure.title)
        assertEquals(7, closure.description.size)
        assertEquals("Zeitraum dieser Bauphase:", closure.description.first())
        assertEquals("A44", closure.road)
        assertEquals("Reichswaldallee (aus Richtung Reichswaldallee) nach A44", closure.direction)
        assertEquals("2026-11-23T06:00:00.000Z", closure.startsAt)
        assertEquals("2026-12-04T15:00:00.000Z", closure.endsAt)
        assertEquals("2026-11-27T14:02:38.978Z", closure.updatedAt)
        assertTrue(closure.active)
        assertTrue(closure.blocking)
        assertFalse(closure.rampOnly)
        assertNull(closure.delayMinutes)
        assertNull(closure.measure)
        val line = closure.geometry as EventGeometry.Line
        assertEquals(24, line.coordinates.size)
        assertEquals(LngLat(6.835115135, 51.273950416), line.coordinates.first())
    }

    @Test
    fun `reads the codes of a feed that sends no texts`() {
        val closure = event("traffic/event-ndw-closure.json")
        assertEquals("ndw-closures", closure.source)
        assertEquals("carriagewayClosures", closure.measure)
        assertEquals("roadMaintenance", closure.cause)
        assertEquals(listOf("Gemeente Utrecht"), closure.description)
        assertNull(closure.road)
        assertNull(closure.direction)
        assertEquals(listOf(LngLat(5.061906, 52.096671), LngLat(5.062373, 52.095944)), closure.geometry.points)
    }

    private fun feature(properties: String, geometry: String = """{"type":"Point","coordinates":[6.95,50.94]}""") =
        parseEvent(Json.parseToJsonElement("""{"type":"Feature","properties":$properties,"geometry":$geometry}"""))

    @Test
    fun `reads the facts the event card shows`() {
        val e = feature("""{"id":"x","kind":"roadworks","title":"A3","averageSpeedKph":41.6,"maxSpeedKph":60,"advisory":true,"penalized":true,"notPlaced":true,"ferry":true,"cause":"roadMaintenance"}""")!!
        assertEquals(42, e.averageSpeedKph)
        assertEquals(60, e.maxSpeedKph)
        assertTrue(e.advisory && e.penalized && e.notPlaced && e.ferry)
        val bare = feature("""{"id":"x","kind":"roadworks"}""")!!
        assertNull(bare.averageSpeedKph)
        assertFalse(bare.advisory || bare.penalized || bare.notPlaced || bare.ferry)
    }

    @Test
    fun `reads what is optional, and what it does not know as another kind of report`() {
        val jam = feature("""{"id":"x","source":"autobahn","kind":"jam","title":"Stau","delayMinutes":12,"rampOnly":true}""")!!
        assertEquals(TrafficEventKind.JAM, jam.kind)
        assertEquals(12, jam.delayMinutes)
        assertTrue(jam.rampOnly)
        // what the map layer gets carries no `active`: it is what is in force now
        assertTrue(jam.active)
        assertFalse(jam.blocking)
        assertEquals(emptyList<String>(), jam.description)
        assertEquals(EventGeometry.Point(LngLat(6.95, 50.94)), jam.geometry)
        assertEquals(TrafficEventKind.SLOW_TRAFFIC, feature("""{"id":"x","kind":"slow-traffic"}""")!!.kind)
        assertEquals(TrafficEventKind.ACCIDENT, feature("""{"id":"x","kind":"accident"}""")!!.kind)
        assertEquals(TrafficEventKind.HAZARD, feature("""{"id":"x","kind":"hazard"}""")!!.kind)
        assertEquals(TrafficEventKind.OTHER, feature("""{"id":"x","kind":"snow-chains"}""")!!.kind)
        assertEquals("17", feature("""{"id":17}""")!!.id)
    }

    @Test
    fun `leaves out a report without an id or a place`() {
        assertNull(feature("""{"kind":"jam"}"""))
        assertNull(feature("""{"id":"x"}""", "null"))
        assertNull(feature("""{"id":"x"}""", """{"type":"Polygon","coordinates":[]}"""))
        assertNull(feature("""{"id":"x"}""", """{"type":"LineString","coordinates":[]}"""))
        assertNull(feature("""{"id":"x"}""", """{"type":"Point","coordinates":[6.95,95.0]}"""))
        assertNull(parseEvent(JsonPrimitive("x")))
        // a broken point of a line is left out, the line stays
        val line = feature("""{"id":"x"}""", """{"type":"LineString","coordinates":[[6.95,50.94],["a",1],[6.96,50.95]]}""")!!
        assertEquals(2, line.geometry.points.size)
    }

    // ---- which reports are on a route ----

    private fun recordedAlongA44(): List<TrafficEvent> =
        fixtureJson("traffic/events-along-a44.json").getValue("features").jsonArray.map { parseEvent(it)!! }

    @Test
    fun `tells the reports on a carriageway from those of the other one`() {
        // the A44 at Düsseldorf airport: the closed slip road, roadworks towards Essen (twice)
        // and roadworks towards Düsseldorf; as routes, the two carriageways themselves
        val events = recordedAlongA44()
        val towardsEssen = events[1].geometry.points
        val towardsDuesseldorf = events[3].geometry.points
        // the same answers as the web app's eventOnRoute
        assertEquals(listOf(true, true, true, false), events.map { eventOnRoute(it.geometry, towardsEssen) })
        assertEquals(listOf(false, false, false, true), events.map { eventOnRoute(it.geometry, towardsDuesseldorf) })
    }

    @Test
    fun `checks a road on the return drive too, including work starting partway along it`() = runTest {
        fun at(time: String) = java.time.Instant.parse("2026-12-10T${time}:00Z").toEpochMilli()
        val shape = listOf(LngLat(7.0, 51.0), LngLat(7.1, 51.0), LngLat(7.0, 51.0))
        val legs = listOf(PlannedLeg(1, at("09:00"), at("09:20")), PlannedLeg(2, at("11:00"), at("11:20")))
        fun report(id: String, kind: String, times: String) =
            """{"geometry":{"type":"LineString","coordinates":[[7.08,51],[7.02,51]]},"properties":{"id":"$id","kind":"$kind",$times}}"""
        // Westbound between 11:04 and 11:16. A site active only during the stay doesn't count.
        val reports = listOf(
            report("return", "roadworks", """"active":false,"startsAt":"2026-12-10T11:10:00Z""""),
            report("stay", "roadworks", """"startsAt":"2026-12-10T09:30:00Z","endsAt":"2026-12-10T10:45:00Z""""),
            report("jam", "jam", """"active":true"""),
            report("inactive", "closure", """"active":false"""),
        )
        http.on("/api/traffic/v1/events/along") { ok("""{"features":[${reports.joinToString()}]}""") }
        assertEquals(listOf("return"), traffic.plannedOnRoute(shape, legs).map { it.id })
        // The same report spans a stop at 7.05. Only the time spent driving counts.
        val across = listOf(shape[1], LngLat(7.05, 51.0), shape[0])
        assertEquals(listOf("return"), traffic.plannedOnRoute(across, legs).map { it.id })
        // Where the closed road is known, its directions count on each drive, not the line's.
        val (west, east) = listOf(LngLat(7.08, 51.0), LngLat(7.02, 51.0)).let { listOf(encodePolyline(it, 6), encodePolyline(it.reversed(), 6)) }
        suspend fun closed(from: String, to: String, vararg roads: String): List<List<String>> {
            val named = roads.joinToString { "\"" + it.replace("\\", "\\\\") + "\"" }
            val times = """"startsAt":"2026-12-10T$from:00Z","endsAt":"2026-12-10T$to:00Z","closedRoads":[$named]"""
            http.on("/api/traffic/v1/events/along") { ok("""{"features":[${report("x", "closure", times)}]}""") }
            return traffic.plannedOnRoute(shape, legs).map { it.closedRoads }
        }
        assertEquals(listOf(listOf(east)), closed("09:10", "10:00", west, east))
        assertEquals(listOf(listOf(west)), closed("11:10", "12:00", west, east))
        assertEquals(listOf(listOf(east, west)), closed("09:10", "12:00", west, east))
        assertEquals(emptyList<List<String>>(), closed("11:10", "12:00", east))
    }

    // east along 51° N, 70 m per 0.001°
    private val road = List(21) { LngLat(7.0 + it * 0.001, 51.0) }
    private fun lineAt(vararg points: LngLat) = EventGeometry.Line(points.toList())
    private fun eventOnRoute(geometry: EventGeometry, route: List<LngLat>, vararg closed: List<LngLat>) = eventOnRoute(
        TrafficEvent("x", "ndw-closures", TrafficEventKind.CLOSURE, "", geometry = geometry, closedRoads = closed.map { encodePolyline(it, 6) }),
        LineIndex(route),
    )

    @Test
    fun `a report on the route in its direction is on it`() {
        assertTrue(eventOnRoute(lineAt(road[5], road[8]), road))
        // 30 m beside the road still is
        assertTrue(eventOnRoute(lineAt(LngLat(7.005, 51.00027), LngLat(7.008, 51.00027)), road))
        // the route joins the closed road midway: two of its points on the route are enough
        assertTrue(eventOnRoute(lineAt(LngLat(7.005, 51.01), road[5], road[8]), road))
    }

    @Test
    fun `a partial overlap uses the first and last matches and the direction leaving the first`() {
        val start = LngLat(7.0, 51.01)
        val end = LngLat(7.02, 51.01)
        val part = listOf(start) + road.subList(3, 18) + end
        assertTrue(eventOnRoute(EventGeometry.Line(part), road))
        assertFalse(eventOnRoute(EventGeometry.Line(part.reversed()), road))
        // After its first match the event leaves at a right angle, then rejoins further on.
        assertFalse(eventOnRoute(lineAt(start, road[3], LngLat(7.003, 51.01), road[17], end), road))
        assertFalse(eventOnRoute(lineAt(start, end, road[17]), road))
        assertFalse(eventOnRoute(lineAt(road[3], road[3]), road))
        assertTrue(eventOnRoute(lineAt(road[3]), road))
    }

    @Test
    fun `a report against the direction, beside the route or only touching it is not on it`() {
        assertFalse(eventOnRoute(lineAt(road[8], road[5]), road))
        assertFalse(eventOnRoute(lineAt(LngLat(7.005, 51.0005), LngLat(7.008, 51.0005)), road))
        // a crossing road: one point on the route
        assertFalse(eventOnRoute(lineAt(LngLat(7.005, 50.99), road[5], LngLat(7.005, 51.01)), road))
        assertFalse(eventOnRoute(lineAt(), road))
        assertFalse(eventOnRoute(lineAt(road[5], road[8]), listOf(road[0])))
    }

    @Test
    fun `a closure goes by the directions of its road, whichever way the publisher drew the line`() {
        // the web app's test
        val line = listOf(road[5], road[15])
        val driven = encodePolyline(line, 6)
        val back = encodePolyline(line.reversed(), 6)
        fun closed(line: List<LngLat>, vararg roads: String) = closedRoadsOn(
            recordedAlongA44()[0].copy(geometry = EventGeometry.Line(line), closedRoads = roads.toList()),
            LineIndex(road),
        )
        assertEquals(listOf(driven), closed(line, driven, back))
        assertEquals(listOf(driven), closed(line.reversed(), driven, back))
        // only the other direction is closed, or the road isn't known
        assertNull(closed(line.reversed(), back))
        assertNull(closed(line.reversed()))
    }

    @Test
    fun `a drive that ends at the pier is not told that the ferry does not run`() {
        // the web app's test
        val ferry = listOf(road.last(), LngLat(7.03, 51.0))
        val suspended = EventGeometry.Point(road.last())
        assertFalse(eventOnRoute(suspended, road, ferry, ferry.reversed()))
        assertTrue(eventOnRoute(suspended, road + ferry.last(), ferry, ferry.reversed()))
    }

    @Test
    fun `a report that begins where the route turns into its road is on it`() {
        // the web app's test
        val turn = LngLat(7.02, 51.0)
        val route = listOf(LngLat(7.02, 50.99), turn, LngLat(7.1, 51.0))
        val after = lineAt(turn, LngLat(7.03, 51.0))
        assertTrue(eventOnRoute(after, route))
        // too short to look past the turn: the road the service names tells
        val short = lineAt(turn, LngLat(7.0205, 51.0))
        assertTrue(eventOnRoute(short, route, short.coordinates))
        // the other carriageway, up to the turn
        val other = lineAt(LngLat(7.03, 51.0002), LngLat(7.02, 51.0002))
        assertFalse(eventOnRoute(other, route))
        assertFalse(eventOnRoute(after, route, other.coordinates))
        // the road opposite, which ends at the turn
        assertFalse(eventOnRoute(lineAt(LngLat(7.01, 51.0), LngLat(7.0197, 51.0), turn), route))
    }

    @Test
    fun `the road the service names tells a closed road from an open one beside it`() {
        // the web app's test: a lane 20 m beside the route, joined to it at both ends
        val lane = listOf(road[1], LngLat(7.002, 51.00018), LngLat(7.018, 51.00018), road[19])
        fun closed(vararg roads: List<LngLat>) = eventOnRoute(EventGeometry.Line(lane), road, *roads)
        assertTrue(closed())
        assertFalse(closed(lane))
        assertFalse(closed(lane, lane.reversed()))
        // the publisher's line may be off: the route's own road is closed
        val driven = listOf(road[1], road[19])
        assertTrue(closed(driven))
        assertTrue(closed(lane, driven))
        // only the other way
        assertFalse(closed(driven.reversed()))
        // the route joins the closed road for its last 140 m
        assertTrue(closed(listOf(LngLat(7.001, 51.01), road[16], road[18])))
        // a closed exit leaves the route's road slowly (3 m after 40 m); a short one is all closed
        assertFalse(closed(listOf(road[5], LngLat(7.015, 51.00047))))
        assertTrue(closed(listOf(road[5], LngLat(7.0053, 51.0))))
        // there and back on one road (a stop in a dead end), closed for one of the two or both
        val part = listOf(LngLat(7.03, 51.01), LngLat(7.07, 51.013))
        val back = listOf(LngLat(7.0, 51.0)) + part + part.first() + LngLat(7.0, 51.0)
        for (roads in listOf(listOf(part), listOf(part.reversed()), listOf(part, part.reversed()))) {
            assertTrue(eventOnRoute(EventGeometry.Line(part), back, *roads.toTypedArray()))
        }
        // a closed side street drawn 10 m into the route's road
        assertFalse(closed(listOf(LngLat(7.005, 51.002), road[5], LngLat(7.00514, 51.0))))
    }

    @Test
    fun `reads the closed road of a report`() {
        val roads = listOf("_p~iF~ps|U_ulLnnqC", "_mqNvxq`@")
        assertEquals(roads, feature("""{"id":"x","closedRoads":["_p~iF~ps|U_ulLnnqC","_mqNvxq`@"]}""")!!.closedRoads)
        assertEquals(emptyList<String>(), feature("""{"id":"x"}""")!!.closedRoads)
    }

    @Test
    fun `a point report within 40 m of the route is on it`() {
        assertTrue(eventOnRoute(EventGeometry.Point(LngLat(7.005, 51.0003)), road))
        assertFalse(eventOnRoute(EventGeometry.Point(LngLat(7.005, 51.0005)), road))
    }

    // ---- the client ----

    @Test
    fun `asks for what the map draws in a view`() = runTest {
        http.on("/api/traffic/v1/events") { ok(fixture("traffic/events-brief-utrecht.json")) }
        val events = traffic.events(BBox(4.5703125, 52.03125, 5.2734375, 52.55859375), 10.7)

        assertEquals(
            listOf("bbox" to "4.5703,52.0313,5.2734,52.5586", "zoom" to "10", "brief" to "1"),
            http.requests.single().query,
        )
        assertEquals(
            listOf(TrafficEventKind.CLOSURE, TrafficEventKind.CLOSURE, TrafficEventKind.ROADWORKS, TrafficEventKind.CLOSURE),
            events.map { it.kind },
        )
        assertEquals(listOf(true, false, true, true), events.map { it.active })
        assertEquals(listOf(true, false, false, true), events.map { it.blocking })
        assertEquals(listOf("carriagewayClosures", "carriagewayClosures", "laneClosures", "bridgeOpen"), events.map { it.measure })
        // brief: no texts
        assertTrue(events.all { it.title.isEmpty() && it.description.isEmpty() })
        // an open bridge is a point
        assertEquals(EventGeometry.Point(LngLat(4.826202, 52.43887)), events[3].geometry)
        assertEquals("ndw-bridges", events[3].source)
        assertEquals(4, (events[2].geometry as EventGeometry.Line).coordinates.size)
    }

    @Test
    fun `an answer that is no list of reports is an error`() = runTest {
        val view = BBox(4.57, 52.03, 5.27, 52.56)
        http.on("/api/traffic/v1/events") { HttpResponse(503, "") }
        assertEquals("traffic events: HTTP 503", failure { traffic.events(view, 10.0) }.message)
        http.on("/api/traffic/v1/events") { ok("<html>") }
        failure { traffic.events(view, 10.0) }
        http.on("/api/traffic/v1/events") { ok("[]") }
        failure { traffic.events(view, 10.0) }
        // none in view
        http.on("/api/traffic/v1/events") { ok("""{"type":"FeatureCollection","features":[]}""") }
        assertEquals(emptyList<TrafficEvent>(), traffic.events(view, 10.0))
    }

    @Test
    fun `asks for one report in full by its id`() = runTest {
        val id = "ndw-closures:NDW18_b3f9c01a-8ba6-4d4b-ae50-1fc5d0adcf27"
        http.on("/api/traffic/v1/events/ndw-closures%3ANDW18_b3f9c01a-8ba6-4d4b-ae50-1fc5d0adcf27") {
            ok(fixture("traffic/event-ndw-closure.json"))
        }
        val event = traffic.event(id)
        assertEquals(id, event.id)
        assertEquals("Carriageway closed – Gemeente Utrecht", event.title)
        assertEquals(emptyList<Pair<String, String>>(), http.requests.single().query)
        // an id with a slash or a space stays one path segment
        http.requests.clear()
        failure { traffic.event("a/b c") }
        assertEquals("/api/traffic/v1/events/a%2Fb%20c", http.requests.single().path)
    }

    @Test
    fun `a report that has ended is an error`() = runTest {
        // the service's 404: {"error":"no such event (it may have ended)"}
        assertEquals("traffic event: HTTP 404", failure { traffic.event("nope") }.message)
        http.on("/api/traffic/v1/events/x") { ok("""{"type":"Feature","properties":{},"geometry":null}""") }
        failure { traffic.event("x") }
    }

    @Test
    fun `asks for a straight city trip in one request`() = runTest {
        http.on("/api/traffic/v1/events/along") { ok("""{"type":"FeatureCollection","features":[]}""") }
        val shape = List(300) { LngLat(6.9 + it * 0.0003, 50.9) }
        assertEquals(emptyList<TrafficEvent>(), traffic.eventsAlong(shape))

        val request = http.requests.single()
        // a straight line simplifies to its two ends
        assertEquals(listOf(shape.first(), LngLat(6.9897, 50.9)), decodePolyline(request.param("line")!!, 5))
        assertEquals("100", request.param("within"))
        assertEquals("1", request.param("active"))
    }

    @Test
    fun `sends a long route in pieces and merges the events once each`() = runTest {
        // Under 1,500 km, with thousands of points that simplification can't drop.
        val shape = List(4000) { LngLat(6 + it * 0.002, 51 + (it % 2) * 0.002) }
        http.on("/api/traffic/v1/events/along") { ok(fixture("traffic/events-along-a44.json")) }
        val events = traffic.eventsAlong(shape, withinM = 250)

        assertTrue(http.requests.size > 1)
        val lines = http.requests.map { request ->
            assertEquals("/api/traffic/v1/events/along", request.path)
            assertEquals("250", request.param("within"))
            assertEquals("1", request.param("active"))
            assertTrue(request.param("line")!!.length <= 20_000)
            decodePolyline(request.param("line")!!, 5)
        }
        // the pieces join up: the last point of one is the first of the next
        assertTrue(lines.all { it.size <= 1500 && lineLength(it) <= 1_500_000 })
        for ((a, b) in lines.zipWithNext()) assertEquals(a.last(), b.first())
        assertEquals(shape.first(), lines.first().first())
        assertEquals(4000 + lines.size - 1, lines.sumOf { it.size })
        // every piece answered the same four reports
        assertEquals(4, events.size)
    }

    @Test
    fun `splits even a single straight segment longer than the service accepts`() = runTest {
        http.on("/api/traffic/v1/events/along") { ok("""{"type":"FeatureCollection","features":[]}""") }
        val shape = listOf(LngLat(-9.0, 39.0), LngLat(23.0, 53.0))
        traffic.eventsAlong(shape)

        val lines = http.requests.map { decodePolyline(it.param("line")!!, 5) }
        assertTrue(lines.size > 1)
        assertEquals(shape.first(), lines.first().first())
        for ((a, b) in lines.zipWithNext()) assertEquals(a.last(), b.first())
        assertEquals(shape.last(), lines.last().last())
        assertTrue(lines.all { lineLength(it) <= 1_500_000 })
    }

    @Test
    fun `a piece that can't be looked up fails the whole lookup`() = runTest {
        val shape = List(4000) { LngLat(6 + it * 0.002, 51 + (it % 2) * 0.01) }
        http.on("/api/traffic/v1/events/along") {
            if (http.requests.size == 2) HttpResponse(500, "") else ok(fixture("traffic/events-along-a44.json"))
        }
        assertEquals("traffic events along: HTTP 500", failure { traffic.eventsAlong(shape) }.message)
    }

    @Test
    fun `the reports that matter for driving a route are those on it, without roadworks notices`() = runTest {
        http.on("/api/traffic/v1/events/along") { ok(fixture("traffic/events-along-a44.json")) }
        val events = recordedAlongA44()
        // driving the A44 towards Essen, past the closed slip road
        val onRoute = traffic.eventsOnRoute(events[1].geometry.points)
        assertEquals(listOf(TrafficEventKind.CLOSURE), onRoute.map { it.kind })
        assertEquals("A44 Schallschutzarbeiten Sperrung Einfahrt Reichswaldallee (Anschlussstelle)", onRoute.single().title)
        // the other way there are only roadworks
        assertEquals(emptyList<TrafficEvent>(), traffic.eventsOnRoute(events[3].geometry.points))
    }

    @Test
    fun `a report that is not in force is not on the route`() = runTest {
        val recorded = fixtureJson("traffic/events-along-a44.json")
        val closure = recorded.getValue("features").jsonArray[0].jsonObject
        val ended = JsonObject(closure + ("properties" to JsonObject(closure.getValue("properties").jsonObject + ("active" to JsonPrimitive(false)))))
        http.on("/api/traffic/v1/events/along") { ok(JsonObject(recorded + ("features" to JsonArray(listOf(ended)))).toString()) }
        assertEquals(emptyList<TrafficEvent>(), traffic.eventsOnRoute(recordedAlongA44()[1].geometry.points))
    }

    private val utrecht = BBox(4.921875, 52.03125, 5.2734375, 52.20703125)

    @Test
    fun `asks for the road shapes of a view as polylines`() = runTest {
        http.on("/api/traffic/v1/flow/shapes") { ok(fixture("traffic/flow-shapes-utrecht.json")) }
        val shapes = traffic.flowShapes(utrecht, 11.3)

        assertEquals(
            listOf("bbox" to "4.9219,52.0313,5.2734,52.2070", "zoom" to "11", "format" to "polyline"),
            http.requests.single().query,
        )
        assertEquals("5ih2bh95", shapes.epoch)
        assertEquals(setOf(4346L, 26286L, 26287L, 4357L, 4421L, 4422L, 4429L), shapes.lines.keys)
        // four decimals, as the answer says
        assertEquals(LngLat(5.1968, 52.2043), shapes.lines.getValue(4422).first())
        assertEquals(LngLat(5.2023, 52.2072), shapes.lines.getValue(4422).last())
        assertEquals(8, shapes.lines.getValue(4422).size)
    }

    @Test
    fun `puts the speeds of now on the shapes it has`() = runTest {
        http.on("/api/traffic/v1/flow/shapes") { ok(fixture("traffic/flow-shapes-utrecht.json")) }
        http.on("/api/traffic/v1/flow/speeds") { ok(fixture("traffic/flow-speeds-utrecht.json")) }
        val shapes = traffic.flowShapes(utrecht, 11.0)
        val flow = traffic.flow(utrecht, 11.0, shapes)!!

        assertEquals(listOf("bbox" to "4.9219,52.0313,5.2734,52.2070", "zoom" to "11"), http.requests.last().query)
        assertEquals(7, flow.size)
        val jam = flow.single { it.id == 4422L }
        // 13 km/h on the A27 where 110 is usual
        assertEquals(FlowLevel.JAM, jam.level)
        assertEquals(13.0, jam.speedKph, 0.0)
        assertEquals(shapes.lines.getValue(4422), jam.coordinates)
        assertEquals(
            mapOf(4346L to FlowLevel.MODERATE, 26286L to FlowLevel.MODERATE, 26287L to FlowLevel.FREE, 4357L to FlowLevel.FREE, 4421L to FlowLevel.SLOW, 4422L to FlowLevel.JAM, 4429L to FlowLevel.JAM),
            flow.associate { it.id to it.level },
        )
    }

    @Test
    fun `needs new shapes after a restart of the service or when many segments are new`() = runTest {
        http.on("/api/traffic/v1/flow/shapes") { ok(fixture("traffic/flow-shapes-utrecht.json")) }
        http.on("/api/traffic/v1/flow/speeds") { ok(fixture("traffic/flow-speeds-utrecht.json")) }
        val shapes = traffic.flowShapes(utrecht, 11.0)
        assertNull(traffic.flow(utrecht, 11.0, FlowShapes("another-run", shapes.lines)))

        // the recorded speeds and 30 segments the shapes don't have
        val recorded = fixtureJson("traffic/flow-speeds-utrecht.json")
        val more = JsonArray(recorded.getValue("speeds").jsonArray + List(30) { JsonArray(listOf(900 + it, 50, 80, 1).map(::JsonPrimitive)) })
        http.on("/api/traffic/v1/flow/speeds") { ok(JsonObject(recorded + ("speeds" to more)).toString()) }
        assertNull(traffic.flow(utrecht, 11.0, shapes))
    }

    @Test
    fun `flow that can't be read is an error`() = runTest {
        assertEquals("traffic flow shapes: HTTP 404", failure { traffic.flowShapes(utrecht, 11.0) }.message)
        assertEquals("traffic flow speeds: HTTP 404", failure { traffic.flow(utrecht, 11.0, FlowShapes("e", emptyMap())) }.message)
        http.on("/api/traffic/v1/flow/shapes") { ok("<html>") }
        http.on("/api/traffic/v1/flow/speeds") { ok("<html>") }
        failure { traffic.flowShapes(utrecht, 11.0) }
        failure { traffic.flow(utrecht, 11.0, FlowShapes("e", emptyMap())) }
    }
}

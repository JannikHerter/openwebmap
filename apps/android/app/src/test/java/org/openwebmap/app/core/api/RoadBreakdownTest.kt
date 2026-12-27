package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.text
import kotlin.math.roundToInt

/** Port of the "road breakdown" and "signalPositions" parts of the web app's routeDetails.test.ts. */
class RoadBreakdownTest {
    @Test
    fun `classifies surfaces and road types and sums lengths`() {
        val edges = listOf(
            EdgeKinds(surface = "paved_smooth", use = "cycleway", length = 1.0),
            EdgeKinds(surface = "gravel", use = "track", length = 0.5),
            EdgeKinds(surface = "paved", road_class = "primary", use = "road", length = 2.0),
            EdgeKinds(road_class = "residential", use = "road", length = 0.5),
        )
        assertEquals(
            listOf(BreakdownPart("paved", 3000.0), BreakdownPart("compacted", 500.0), BreakdownPart("unpaved", 0.0), BreakdownPart("unknown", 500.0)),
            breakdownOf(edges, SURFACE_KEYS) { surfaceClass(it.surface) },
        )
        assertEquals(listOf("cycleway", "path", "main", "quiet"), edges.map { roadClass(it, false) })
        // asphalt path (Vennbahn) is a cycle path, not a trail
        assertEquals("cycleway", roadClass(EdgeKinds(use = "path", surface = "paved_smooth"), false))
        assertEquals("motorway", roadClass(EdgeKinds(road_class = "trunk"), true))
    }

    @Test
    fun `sums metres per SAC grade, T3 and harder together`() {
        val edges = listOf(
            EdgeKinds(sac_scale = 0, length = 2.0),
            EdgeKinds(length = 1.0),
            EdgeKinds(sac_scale = 2, length = 0.5),
            EdgeKinds(sac_scale = 3, length = 0.25),
            EdgeKinds(sac_scale = 5, length = 0.25),
        )
        assertEquals(
            listOf(BreakdownPart("sac0", 3000.0), BreakdownPart("sac1", 0.0), BreakdownPart("sac2", 500.0), BreakdownPart("sac3", 500.0)),
            breakdownOf(edges, SAC_KEYS, ::sacPart),
        )
        assertEquals(5, hardestSac(edges))
        assertEquals(0, hardestSac(listOf(EdgeKinds())))
    }

    @Test
    fun `takes the heights in the middle of each edge, but not the mountain over a tunnel`() {
        val edges = listOf(
            EdgeKinds(length = 1.0, mean_elevation = 1100.0),
            EdgeKinds(length = 15.0, mean_elevation = 2300.0, tunnel = true),
            EdgeKinds(length = 2.0, mean_elevation = 1140.0, tunnel = false),
            EdgeKinds(length = 1.0),
        )
        assertEquals(listOf(Height(5500.0, 1100.0), Height(22_000.0, 1140.0)), heightsOf(edges, 5000.0))
    }

    @Test
    fun `a hike's breakdown is matched with its SAC limit`() = runTest {
        val http = FakeHttp()
        http.on("/api/route/trace_attributes") { ok("""{"edges":[{"sac_scale":3,"length":1.0}]}""") }
        val router = Router(http, { "en" }) { "" }
        val route = Route("r", TravelMode.WALK, shape = listOf(LngLat(11.04, 47.45), LngLat(11.03, 47.44)), maneuvers = emptyList(), lengthM = 1000.0, timeS = 900.0)
        assertEquals(3, router.roadBreakdown(route, hikeDifficulty = 4)!!.hardestSac)
        assertEquals("4", http.requests.single().json["costing_options"]!!.jsonObject["pedestrian"]!!.jsonObject["max_hiking_difficulty"].text)
    }

    @Test
    fun `finds traffic lights on edges (and nodes), one per junction`() {
        val edges = listOf(
            EdgeKinds(length = 0.1, traffic_signal = true),
            EdgeKinds(length = 0.2),
            // both halves of a dual carriageway, 20 m apart: one junction
            EdgeKinds(length = 0.05, traffic_signal = true),
            EdgeKinds(length = 0.02, traffic_signal = true),
            EdgeKinds(length = 0.3, end_node = VNode(traffic_signal = true)),
        )
        assertEquals(listOf(1100, 1350, 1670), signalPositions(edges, 1000.0).map { it.roundToInt() })
    }

    @Test
    fun `asks for the kinds of the route's ways and gives up when a piece is not matched`() = runTest {
        val http = FakeHttp()
        http.on("/api/route/trace_attributes") {
            ok("""{"edges":[{"surface":"paved","road_class":"motorway","use":"road","length":1.5,"traffic_signal":true},{"road_class":"residential","length":0.5}]}""")
        }
        val router = Router(http, { "en" }) { "" }
        val route = Route("r", TravelMode.CAR, shape = listOf(LngLat(6.95, 50.94), LngLat(6.97, 50.94)), maneuvers = emptyList(), lengthM = 2000.0, timeS = 100.0)
        val d = router.roadBreakdown(route)!!
        assertEquals(listOf(BreakdownPart("motorway", 1500.0), BreakdownPart("main", 0.0), BreakdownPart("local", 500.0)), d.roads)
        assertEquals(listOf(1500), d.signals.map { it.roundToInt() })
        val asked = http.requests.single().json
        assertEquals("auto", asked["costing"].text)
        assertEquals("walk_or_snap", asked["shape_match"].text)

        http.on("/api/route/trace_attributes") { org.openwebmap.app.core.api.HttpResponse(500, "") }
        assertNull(router.roadBreakdown(route))
    }

    // port of routeDetails.test.ts "missedStops"
    private val a = LngLat(11.0, 47.4)
    private val b = LngLat(11.01, 47.4)
    private val c = LngLat(11.02, 47.4)
    private fun off(p: LngLat, m: Double) = LngLat(p.lon, p.lat + m / 111_320)
    private fun trip(vararg shape: LngLat) = Route(
        "r", TravelMode.WALK, shape = shape.toList(),
        maneuvers = listOf(Maneuver(type = 5, instruction = "", stop = 1, lengthM = 0.0, timeS = 0.0, beginShapeIndex = 1, endShapeIndex = 1)),
        lengthM = 2000.0, timeS = 1500.0,
    )

    @Test
    fun `finds the stop the router moved, also one on the way`() {
        assertEquals(emptyList<MissedStop>(), missedStops(trip(a, b, c), listOf(a, b, c)))
        val moved = missedStops(trip(a, off(b, -2000.0), c), listOf(a, b, c)).firstOrNull()
        assertEquals(1, moved?.index)
        assertEquals(true, (moved?.meters ?: 0.0) > 1900)
        // drawn from the route to the stop
        assertEquals(listOf(off(b, -2000.0), b), moved?.line)
        assertEquals(0, missedStops(trip(off(a, 500.0), b, c), listOf(a, b, c)).firstOrNull()?.index)
        assertEquals(2, missedStops(trip(a, b, off(c, 900.0)), listOf(a, b, c)).firstOrNull()?.index)
    }

    @Test
    fun `gives the worst one first, skips unchecked stops and keeps small moves quiet`() {
        assertEquals(listOf(1, 0), missedStops(trip(off(a, 500.0), off(b, 900.0), c), listOf(a, b, c)).map { it.index })
        assertEquals(emptyList<MissedStop>(), missedStops(trip(a, off(b, 900.0), c), listOf(a, null, c)))
        assertEquals(emptyList<MissedStop>(), missedStops(trip(a, off(b, MISSED_STOP_M - 20), c), listOf(a, b, c)))
    }

    @Test
    fun `on the way the start is behind, and a round trip's points are passed anywhere near`() {
        val far = trip(off(a, 500.0), off(b, 900.0), off(c, 700.0))
        fun place(at: LngLat, name: String) = Place(id = name, name = name, lngLat = at, isPin = true)
        val stop = listOf(place(a, "a"), place(b, "b"), place(c, "c"))
        assertEquals(listOf(listOf(off(b, 900.0), b), listOf(off(c, 700.0), c)), gapsAhead(far, stop))
        val loop = listOf(place(a, "a"), place(b, "Round trip"), place(c, "c"))
        assertEquals(listOf(listOf(off(c, 700.0), c)), gapsAhead(far, loop, "Round trip"))
    }
}

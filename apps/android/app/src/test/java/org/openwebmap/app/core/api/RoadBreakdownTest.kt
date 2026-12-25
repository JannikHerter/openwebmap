package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.BikeType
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
    fun `a hike's breakdown is matched with its SAC limit`() = runTest {
        val http = FakeHttp()
        http.on("/api/route/trace_attributes") { ok("""{"edges":[{"sac_scale":3,"length":1.0}]}""") }
        val router = Router(http, { "en" }) { "" }
        val route = Route("r", TravelMode.WALK, shape = listOf(LngLat(11.04, 47.45), LngLat(11.03, 47.44)), maneuvers = emptyList(), lengthM = 1000.0, timeS = 900.0)
        assertEquals(3, router.roadBreakdown(route, hikeDifficulty = 4)!!.hardestSac)
        assertEquals("4", http.requests.single().json["costing_options"]!!.jsonObject["pedestrian"]!!.jsonObject["max_hiking_difficulty"].text)
    }

    @Test
    fun `says how a ride that avoids something differs from the usual one`() = runTest {
        val http = FakeHttp()
        val asked = mutableListOf<String>()
        http.on("/api/route/route") {
            asked += it.json["costing_options"]!!.jsonObject["bicycle"].toString()
            ok(java.io.File("src/test/resources/fixtures/route/koeln-bike.json").readText())
        }
        val router = Router(http, { "en" }) { "" }
        val options = RouteOptions(bikeType = BikeType.EBIKE, avoidFerries = true, avoidBusyRoads = true, avoidUnpaved = true)
        val usual = router.usualRide(listOf(LngLat(6.9583, 50.9413), LngLat(6.9745, 50.948)), options)!!
        // the same bike and its other options, with the heights
        assertEquals(listOf("""{"use_ferry":0.0,"bicycle_type":"Hybrid","cycling_speed":22,"use_hills":0.8}"""), asked)
        assertTrue(usual.elevation!!.ascentM >= 0)

        fun roads(main: Double, compacted: Double) = roadBreakdownOf(
            listOf(0.0 to listOf(EdgeKinds(surface = "paved", road_class = "primary", length = main), EdgeKinds(surface = "gravel", use = "track", length = compacted), EdgeKinds(surface = "dirt", use = "track", length = 0.2))),
            "bicycle",
        )
        val before = rideFacts(usual, roads(main = 6.0, compacted = 1.0))
        assertEquals(6000.0, before.mainM, 0.1)
        assertEquals(1200.0, before.unpavedM, 0.1)
        val quiet = usual.copy(timeS = usual.timeS + 240, elevation = usual.elevation!!.let { it.copy(ascentM = it.ascentM + 40) })
        val changes = rideChanges(rideFacts(quiet, roads(main = 2.0, compacted = 1.05)), before)
        assertEquals(240.0, changes.timeS!!, 0.1)
        assertEquals(-4000.0, changes.mainM!!, 0.1)
        // 50 m more of gravel say nothing
        assertNull(changes.unpavedM)
        assertEquals(40, changes.climbM)
        assertEquals(RideChanges(null, null, null, null), rideChanges(before, before.copy(climbM = null)))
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

    // port of routeDetails.test.ts "missedStop"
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
        assertNull(missedStop(trip(a, b, c), listOf(a, b, c)))
        val moved = missedStop(trip(a, off(b, -2000.0), c), listOf(a, b, c))
        assertEquals(1, moved?.index)
        assertEquals(true, (moved?.meters ?: 0.0) > 1900)
        assertEquals(0, missedStop(trip(off(a, 500.0), b, c), listOf(a, b, c))?.index)
        assertEquals(2, missedStop(trip(a, b, off(c, 900.0)), listOf(a, b, c))?.index)
    }

    @Test
    fun `names the worst one, skips unchecked stops and keeps small moves quiet`() {
        assertEquals(1, missedStop(trip(off(a, 500.0), off(b, 900.0), c), listOf(a, b, c))?.index)
        assertNull(missedStop(trip(a, off(b, 900.0), c), listOf(a, null, c)))
        assertNull(missedStop(trip(a, off(b, MISSED_STOP_M - 20), c), listOf(a, b, c)))
    }
}

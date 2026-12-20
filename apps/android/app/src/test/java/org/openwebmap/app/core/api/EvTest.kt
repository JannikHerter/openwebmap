package org.openwebmap.app.core.api

import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.nav.stopsAlong
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

/** A port of the web app's directions/ev.test.ts, plus the requests to the charging service. */
class EvTest {
    // a straight 100 km route east from Cologne
    private val shape = List(101) { LngLat(6.96 + it * 0.0142, 50.94) }
    private val cum = cumulative(shape)
    private fun charger(id: String, lon: Double, kw: Double, dc: Boolean = true, available: Int? = null) = ChargeLocation(
        id = id,
        lngLat = listOf(lon, 50.945),
        connectors = listOf(ChargeConnectors(plug = if (dc) "ccs" else "type2", powerKw = kw, dc = dc, total = 2, available = available)),
        source = "bnetza",
    )

    @Test
    fun `a detour can come back to the same charger and either end of the window can win`() {
        val line = shape + shape.reversed()
        val metres = cumulative(line)
        val station = charger("both", shape[74].lon, 150.0)
        fun position(from: Double, to: Double) = pickCharger(listOf(station), line, metres, from, to)?.alongM
        val first = metres[74]
        val second = metres[line.lastIndex - 74]
        // The same nearest point twice. Keep the earlier one on an exact tie.
        assertEquals(first, position(0.0, metres.last()))
        assertEquals(first, position(0.0, first))
        assertEquals(second, position(second, metres.last()))
        assertEquals(second, position(first + 1.0, second))
        assertEquals(first, alongOf(line, station.at), 0.0)
        assertNull(position(first + 1.0, first + 2.0))
        assertNull(position(metres.last() + 1.0, metres.last() + 2.0))
        assertNull(pickCharger(listOf(station), emptyList(), doubleArrayOf(), 0.0, 100.0))
    }

    @Test
    fun `the nearest vertex still decides the 1500 metre detour limit`() {
        val line = listOf(LngLat(1.0, 0.0), LngLat(0.0, 0.0), LngLat(-1.0, 0.0))
        val metres = cumulative(line)
        fun stop(detourM: Double): ChargingStop? {
            val candidate = charger("edge", 0.0, 100.0).copy(lngLat = listOf(0.0, Math.toDegrees(detourM / 6_371_008.8)))
            return pickCharger(listOf(candidate), line, metres, 0.0, metres.last())
        }
        assertEquals(metres[1], stop(1499.999)?.alongM)
        assertNull(stop(1500.001))
    }

    @Test
    fun `takes a high-power charger over a slower one further along, near the route`() {
        val stop = pickCharger(
            listOf(
                charger("slow", 7.6, 22.0, dc = false),
                charger("early", 7.4, 150.0),
                charger("late", 7.8, 50.0),
                charger("too-late", 8.3, 300.0),
                charger("far-off", 7.85, 300.0).copy(lngLat = listOf(7.85, 51.1)),
            ),
            shape, cum, 30_000.0, 70_000.0,
        )
        assertEquals("early", stop?.location?.id)
    }

    @Test
    fun `among chargers of one class, the one furthest along - for the last stop, the middle`() {
        val options = listOf(charger("a", 7.4, 150.0), charger("b", 7.6, 175.0), charger("c", 7.8, 150.0))
        assertEquals("c", pickCharger(options, shape, cum, 30_000.0, 70_000.0)?.location?.id)
        assertEquals("b", pickCharger(options, shape, cum, 30_000.0, 70_000.0, middle = true)?.location?.id)
    }

    @Test
    fun `skips CHAdeMO-only stations and prefers one with a free point`() {
        val chademo = charger("chademo", 7.8, 100.0).copy(connectors = listOf(ChargeConnectors("chademo", 100.0, true, 1)))
        val full = charger("full", 7.7, 150.0, available = 0)
        val free = charger("free", 7.4, 50.0, available = 1)
        assertEquals("free", pickCharger(listOf(chademo, full, free), shape, cum, 30_000.0, 70_000.0)?.location?.id)
        // a full one is still better than nothing
        assertEquals("full", pickCharger(listOf(chademo, full), shape, cum, 30_000.0, 70_000.0)?.location?.id)
    }

    @Test
    fun `charges what the next leg needs`() {
        val loc = charger("a", 7.0, 150.0)
        // 400 km with 200 km usable: empty at 200 km, the next 100 km need 20 kWh at 127.5 kW
        // ≈ 9 min; empty again at 300 km, 100 km more at 50 kW (42.5 kW) ≈ 28 min
        assertEquals(
            listOf(9, 28),
            chargingMinutes(listOf(ChargingStop(loc, 200_000.0, 150.0), ChargingStop(loc, 300_000.0, 50.0)), 400_000.0, 200_000.0),
        )
        // the last stop 8 km short: a short top-up, not a full charge
        assertEquals(listOf(5), chargingMinutes(listOf(ChargingStop(loc, 195_000.0, 150.0)), 208_000.0, 200_000.0))
    }

    private val http = FakeHttp()
    private val charging = ChargingApi(http)

    // 300 km straight east, 250 km range (200 km usable)
    private val long = List(301) { LngLat(6 + it * 0.0142, 50.94) }

    @Test
    fun `charges at stops already on the route instead of suggesting new ones`() = runTest {
        assertEquals(emptyList<ChargingStop>(), planChargingStops(charging, long, 250, listOf(150_000.0)))
        assertTrue(http.requests.isEmpty())
    }

    @Test
    fun `asks for fast chargers near the stretch before the range runs out, and stops at the best`() = runTest {
        val server = "https://first.example/maps"
        http.on("/api/places/v1/charging/along") { r ->
            assertEquals(server, r.server)
            // the stretch asked: from 60 % of the usable range to all of it, as a line
            val line = decodePolyline(r.param("line")!!, 5)
            assertTrue(line.first().lon > 6 + 0.0142 * 115 && line.last().lon < 6 + 0.0142 * 205)
            assertEquals("50", r.param("minKw"))
            assertEquals("2000", r.param("within"))
            assertEquals("ndw,chargy,ocpdb,bnetza,bfe,ecomovement", r.param("sources"))
            ok("""{"locations":[{"id":"x","lngLat":[${6 + 0.0142 * 180},50.941],"connectors":[{"plug":"ccs","powerKw":150,"dc":true,"total":4}],"source":"ndw"}],"fetched":{}}""")
        }
        val stops = planChargingStops(charging, long, 250, server = server)!!
        assertEquals(listOf("x"), stops.map { it.location.id })
        assertEquals(150.0, stops[0].powerKw, 0.0)
        assertTrue(stops[0].alongM in 175_000.0..185_000.0)
    }

    @Test
    fun `no charger is null, no answer from the service is an error of its own`() = runTest {
        http.on("/api/places/v1/charging/along") { ok("""{"locations":[],"fetched":{}}""") }
        assertNull(planChargingStops(charging, long, 250))
        http.on("/api/places/v1/charging/along") { org.openwebmap.app.core.api.HttpResponse(502, "") }
        try {
            planChargingStops(charging, long, 250)
            fail("expected ChargersUnavailableException")
        } catch (_: ChargersUnavailableException) {
        }
    }

    @Test
    fun `a range that covers the trip asks for nothing`() = runTest {
        assertEquals(emptyList<ChargingStop>(), planChargingStops(charging, long, 500))
        assertTrue(http.requests.isEmpty())
    }

    @Test
    fun `parallel stretches stay on the selected server and keep the original window order`() = runTest {
        // Same small bend and tie on the fourth stop as evWindows.test.ts.
        val line = List(771) { LngLat(6 + it * 0.0142, if (it == 280) 50.941 else 50.94) }
        val stations = (1..10).map { i ->
            val point = line[70 * i]
            charger("s$i", point.lon, 150.0).copy(lngLat = listOf(point.lon, point.lat + i * 0.00005))
        }
        val other = stations[3].copy(id = "nearer the outer line", lngLat = listOf(line[280].lon, 50.9401))
        val server = "https://first.example/maps"
        var pending = 0
        var peak = 0
        var full = false
        http.on("/api/places/v1/charging/along") { r ->
            assertEquals(server, r.server)
            assertEquals("50", r.param("minKw"))
            assertEquals(CHARGING_SOURCE_IDS.joinToString(","), r.param("sources"))
            peak = maxOf(peak, ++pending)
            yield()
            pending--
            val part = decodePolyline(r.param("line")!!, 5)
            val wide = r.param("within") != "2000"
            val sites = if (wide && full) List(300) { other } else {
                val ordered = if (wide) listOf(other) + stations else stations + other
                ordered.filter { it.at.lon in part.first().lon..part.last().lon }
            }
            ok(lenientJson.encodeToString(ChargingResponse(sites)))
        }
        suspend fun plan() = planChargingStops(charging, line, 100, server = server)?.map { it.location }
        assertEquals(stations, plan())
        assertTrue(peak in 2..4)
        assertTrue(http.requests.size <= 6)
        assertTrue(http.requests.take(2).all { it.param("within") == "2000" })

        full = true
        http.requests.clear()
        assertEquals(stations, plan())
        assertEquals(stations.size, http.requests.count { it.param("within") == "2000" })

        // No charger in the first stretch. A later one mustn't hold up that result.
        var first = true
        var cancelled = false
        http.on("/api/places/v1/charging/along") { r ->
            if (r.param("within") == "2000") return@on null
            if (first) {
                first = false
                yield()
                ok("""{"locations":[]}""")
            } else try {
                awaitCancellation()
            } finally {
                cancelled = true
            }
        }
        assertNull(plan())
        assertTrue(cancelled)
    }

    @Test
    fun `an equal distance at different sites needs the service's grid order`() {
        assertNull(chargersInWindow(listOf(charger("a", 7.1, 150.0), charger("b", 7.6, 150.0)), shape))
    }

    @Test
    fun `the chargers on a route cover it only if no leg between them is longer than the range`() {
        // 250 km of range: 200 km usable, 15 % slack to reach a stop
        assertTrue(rangeCovers(150_000.0, 250, emptyList()))
        assertFalse(rangeCovers(300_000.0, 250, emptyList()))
        assertTrue(rangeCovers(300_000.0, 250, listOf(150_000.0)))
        assertTrue(rangeCovers(300_000.0, 250, listOf(225_000.0)))
        // the detour made the first leg too long, or the last one is
        assertFalse(rangeCovers(300_000.0, 250, listOf(240_000.0)))
        assertFalse(rangeCovers(500_000.0, 250, listOf(150_000.0)))
        assertTrue(rangeCovers(500_000.0, 250, listOf(330_000.0, 150_000.0)))
    }

    @Test
    fun `a stop is reached where the router's leg to it ends, not where the line passes it`() {
        // east 4 km past the charger's spot, back 2 km to it, then on west: the stop is at 6 km
        val line = List(5) { LngLat(6.96 + it * 0.0142, 50.94) } + List(2) { LngLat(6.96 + (3 - it) * 0.0142, 50.94) } +
            List(4) { LngLat(6.96 + (1 - it) * 0.0142, 50.94) }
        fun m(type: Int, at: Int, stop: Int? = null) = Maneuver(type, "", stop = stop, lengthM = 0.0, timeS = 0.0, beginShapeIndex = at, endShapeIndex = at)
        val route = Route(
            id = "r0", mode = TravelMode.CAR, shape = line, lengthM = 0.0, timeS = 0.0,
            maneuvers = listOf(m(1, 0), m(5, 6, stop = 1), m(1, 6), m(4, line.lastIndex)),
        )
        // (the arrivals of navigation's progress: the same stops, numbered 1..n, or none)
        assertEquals(6_000.0, stopsAlong(route, 1)!!.single(), 50.0)
        assertNull(stopsAlong(route, 2))
        // the nearest point of the line is passed at 2 km already
        assertEquals(2_000.0, alongOf(line, line[6]), 50.0)
    }
}

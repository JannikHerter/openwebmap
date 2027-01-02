package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.stopsAlong
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.core.model.Charger
import org.openwebmap.app.core.model.EvPlug
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import kotlin.math.roundToInt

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
    fun `takes only chargers with a plug of the car`() {
        fun at(plug: String, kw: Double, km: Int) = charger(plug, 6.96 + km * 0.0142, kw)
            .copy(connectors = listOf(ChargeConnectors(plug, kw, dc = plug != "type2", total = 2)))
        val all = listOf(at("ccs", 300.0, 60), at("chademo", 50.0, 50), at("type2", 22.0, 40))
        fun pick(vararg plugs: EvPlug) = pickCharger(all, shape, cum, 30_000.0, 70_000.0, plugs = plugs.toSet())?.location?.id
        assertEquals("ccs", pick(EvPlug.CCS))
        assertEquals("chademo", pick(EvPlug.CHADEMO, EvPlug.TYPE2))
        // slow charging only for a car that can't do better
        assertEquals("type2", pick(EvPlug.TYPE2))
    }

    private fun battery(rangeKm: Int, startPct: Int = 100, reservePct: Int = 20, kwh: Double = 0.0) =
        RouteOptions(evRangeKm = rangeKm, evStartPct = startPct, evReservePct = reservePct, evBatteryKwh = kwh).battery

    /** A drive that uses exactly the range the driver typed. */
    private fun steady(totalM: Double) = doubleArrayOf(0.0, totalM).let { Use(it, it, it) }
    private fun flat(shape: List<LngLat>) = cumulative(shape).let { Use(it, it, it) }

    @Test
    fun `counts with an own vehicle's battery and charging`() {
        val stop = ChargingStop(charger("a", 7.0, 150.0), 200_000.0, 150.0)
        fun minutes(own: RouteOptions) = chargePlan(listOf(stop), steady(350_000.0), own.copy(evRangeKm = 250).battery).minutes.single()
        // from 20 to 80 %: 23 kWh without knowing the car, at 127.5 kW
        assertEquals(10, minutes(RouteOptions()))
        // 0.6 of 77 kWh, at 0.7 of 100 kW and 85 % of that
        assertEquals(45, minutes(RouteOptions(evBatteryKwh = 77.0, evMaxKw = 100.0)))
        // a car faster than the charger: the charger decides
        assertEquals(20, minutes(RouteOptions(evBatteryKwh = 77.0, evMaxKw = 250.0)))
        // only alternating current: 11 kW unless the car's own is known
        assertEquals(150, minutes(RouteOptions(evPlugs = setOf(EvPlug.TYPE2))))
        assertEquals(75, minutes(RouteOptions(evPlugs = setOf(EvPlug.TYPE2), evMaxKw = 22.0)))
    }

    /** Shares as percent, as the plan shows them after a drive that used much: arrival, departure, minutes. */
    private fun percent(charges: List<Charge>) = charges.map { Triple((it.arrive.low * 100).roundToInt(), (it.leave * 100).roundToInt(), it.minutes?.high) }
    private fun percent(plan: ChargePlan) = percent(plan.stops)

    @Test
    fun `a stay limits charging and only adds its minutes once`() {
        val next = ChargingStop(charger("a", 7.0, 150.0), 300_000.0, 150.0)
        val stop = ChargingPlace(200_000.0, 0, Charger("bnetza", 50.0), stayMin = 5)
        fun plan(at: ChargingPlace) = chargePlan(listOf(next), steady(400_000.0), battery(250, kwh = 50.0), listOf(at))
        // At 50 kW the 20 kWh take 28.24 minutes. Five minutes add only 3.54 kWh.
        val short = plan(stop)
        assertEquals(24, short.others.single().extraMin)
        assertEquals(0.271, short.others.single().leave, 0.001)
        assertEquals(Span(0.0, 0.0), short.stops.single().arrive)
        val longer = stop.copy(stayMin = 45)
        val enough = plan(longer)
        assertEquals(0, enough.others.single().extraMin)
        assertEquals(0.6, enough.others.single().leave, 1e-9)
        assertEquals(Span(0.2, 0.2), enough.stops.single().arrive)
        // The next charger needs ten minutes. The first charge fits inside the 45-minute stay.
        val via = listOf(Place("a", "Charger", shape.first(), visit = Visit(stayMin = 45)))
        val route = Route("drive", TravelMode.CAR, shape = shape, maneuvers = emptyList(), lengthM = 400_000.0, timeS = 14_400.0)
        assertEquals(Span(55, 55), enough.stoppedMinutes(via, listOf(longer), listOf(next), route, null))
        val unknown = plan(longer.copy(charger = null))
        assertNull(unknown.others.single().minutes)
        assertEquals(0.2, unknown.others.single().leave, 1e-9)
        assertEquals(Span(0.0, 0.0), unknown.stops.single().arrive)
    }

    @Test
    fun `a charge can overlap a scheduled wait at either end of the estimate`() {
        val line = (0..3).map { LngLat(10.0 + it * 0.84, 50.0) }
        val drive = Route(
            "drive", TravelMode.CAR, shape = line, maneuvers = emptyList(), lengthM = cumulative(line).last(),
            timeS = 10_800.0, legTimesS = List(3) { 3600.0 },
        )
        fun station(i: Int, kw: Double, visit: Visit) = Place(
            "c$i", "Charger", line[i], category = "amenity=charging_station", charger = Charger("bnetza", kw), visit = visit,
        )
        val via = listOf(
            station(1, 40.0, Visit(stayMin = 30, leaveAfter = 120 * 60_000L)),
            station(2, 50.0, Visit(leaveAfter = 192 * 60_000L)),
        )
        val existing = chargingPlaces(drive, via)
        val plan = chargePlan(emptyList(), tripUse(drive), battery(110), existing)
        // An hour at the first stop. At the second, 12 minutes cover only the shorter charge.
        assertEquals(Span(10, 15), plan.others.last().minutes)
        assertEquals(Span(72, 75), plan.stoppedMinutes(via, existing, emptyList(), drive, PlannedTime(0)))
    }

    @Test
    fun `a suggested charge shortens the wait at a later pickup, or an earlier one on an arrive by trip`() {
        val drive = Route(
            "drive", TravelMode.CAR, shape = shape, maneuvers = emptyList(), lengthM = cum.last(),
            timeS = 3600.0, legTimesS = listOf(1800.0, 1800.0),
        )
        fun total(km: Int, arriveBy: Boolean = false, route: Route = drive): Span<Int>? {
            val stop = ChargingStop(charger("a", shape[km].lon, 50.0), cum[km], 50.0)
            val plan = chargePlan(listOf(stop), steady(100_000.0), battery(100, kwh = 50.0))
            val time = if (arriveBy) PlannedTime(150 * 60_000L, true) else PlannedTime(0)
            val visit = if (arriveBy) Visit(arriveBy = 60 * 60_000L) else Visit(leaveAfter = 90 * 60_000L)
            val pickup = Place("p", "Pickup", shape[50], visit = visit)
            return plan.stoppedMinutes(listOf(pickup), emptyList(), listOf(stop), route, time)
        }
        // The drive takes an hour, with an hour's wait and a 15-minute charge.
        assertEquals(Span(60, 60), total(25))
        assertEquals(Span(75, 75), total(75))
        assertEquals(Span(75, 75), total(25, arriveBy = true))
        assertEquals(Span(60, 60), total(75, arriveBy = true))
        assertNull(total(25, route = drive.copy(legTimesS = listOf(null, 1800.0))))
    }

    @Test
    fun `checks the unrounded time including slower charging past 80 percent`() {
        val stop = ChargingPlace(62_500.0, 0, Charger("bnetza", 200.0), stayMin = 5)
        val car = battery(250, kwh = 50.0).copy(chargeKw = 105.0)
        val plan = chargePlan(emptyList(), steady(225_000.0), car, listOf(stop))
        assertEquals(1, plan.others.single().extraMin)
        assertEquals(0.847, plan.others.single().leave, 0.0005)
        assertTrue(plan.arrive.low < 0.2)
        // The lower-use drive reaches the target. Show the range, not a drop from the higher arrival.
        val line = doubleArrayOf(0.0, 225_000.0)
        val varied = Use(line, doubleArrayOf(0.0, 135_000.0), line)
        val at = chargePlan(emptyList(), varied, car, listOf(stop)).others.single()
        assertTrue(at.arrive.high > at.leave)
        assertEquals(at.arrive.high, at.leaveHigh, 1e-9)
    }

    @Test
    fun `charges what the next leg needs`() {
        val loc = charger("a", 7.0, 150.0)
        // 400 km with 250: 50 left at 200 km, the next 100 km need 20 kWh at 127.5 kW
        // ≈ 9 min; 50 left again at 300 km, 100 km more at 50 kW (42.5 kW) ≈ 28 min
        val plan = chargePlan(listOf(ChargingStop(loc, 200_000.0, 150.0), ChargingStop(loc, 300_000.0, 50.0)), steady(400_000.0), battery(250, kwh = 50.0))
        assertEquals(listOf(Triple(20, 60, 10), Triple(20, 60, 30)), percent(plan))
        assertEquals(0.2, plan.arrive.low, 1e-9)
        // the last stop 8 km short: a short top-up, not a full charge
        assertEquals(listOf(5), chargePlan(listOf(ChargingStop(loc, 195_000.0, 150.0)), steady(208_000.0), battery(250)).minutes)
        // enough left for the rest: nothing to charge
        assertEquals(listOf(Triple(80, 80, 0)), percent(chargePlan(listOf(ChargingStop(loc, 50_000.0, 150.0)), steady(100_000.0), battery(250))))
        // the last 10 km above 80 % are slow: 18 kWh at 127.5 kW and 2 at 42.5
        assertEquals(listOf(Triple(20, 87, 10)), percent(chargePlan(listOf(ChargingStop(loc, 120_000.0, 150.0)), steady(220_000.0), battery(150, kwh = 30.0))))
    }

    @Test
    fun `starts with the charge the car has, keeps the reserve and never goes below empty`() {
        val loc = charger("a", 7.0, 150.0)
        val half = chargePlan(listOf(ChargingStop(loc, 100_000.0, 150.0)), steady(200_000.0), battery(250, 50, 10))
        assertEquals(listOf(Triple(10, 50, 5)), percent(half))
        assertEquals(0.1, half.arrive.low, 1e-9)
        val empty = chargePlan(listOf(ChargingStop(loc, 300_000.0, 150.0)), steady(700_000.0), battery(250))
        assertEquals(Span(0.0, 0.0), empty.stops[0].arrive)
        assertEquals(1.0, empty.stops[0].leave, 0.0)
        assertEquals(Span(0.0, 0.0), empty.arrive)
    }

    @Test
    fun `charges for a drive that uses much, and says what is left after one that doesn't`() {
        val use = Use(doubleArrayOf(0.0, 300_000.0), doubleArrayOf(0.0, 270_000.0), doubleArrayOf(0.0, 330_000.0))
        val plan = chargePlan(listOf(ChargingStop(charger("a", 7.0, 50.0), 150_000.0, 50.0)), use, battery(250))
        val stop = plan.stops.single()
        assertEquals(0.34, stop.arrive.low, 1e-9)
        assertEquals(0.46, stop.arrive.high, 1e-9)
        // 165 km and the reserve
        assertEquals(0.86, stop.leave, 1e-9)
        assertEquals(Span(20, 30), stop.minutes)
        assertEquals(listOf(25), plan.minutes)
        assertEquals(0.2, plan.arrive.low, 1e-9)
        assertEquals(0.32, plan.arrive.high, 1e-9)
    }

    @Test
    fun `the range counts the charge at the start and the reserve`() {
        assertTrue(rangeCovers(200_000.0, battery(250)))
        assertFalse(rangeCovers(200_001.0, battery(250)))
        assertTrue(rangeCovers(100_000.0, battery(250, 60)))
        assertFalse(rangeCovers(100_001.0, battery(250, 60)))
        assertTrue(rangeCovers(225_000.0, battery(250, 100, 10)))
        assertFalse(rangeCovers(26_000.0, battery(250, 30)))
        // a car below the reserve already can't keep it: half of what it has
        assertTrue(rangeCovers(18_000.0, battery(250, 15)))
        assertFalse(rangeCovers(20_000.0, battery(250, 15)))
    }

    private val http = FakeHttp()
    private val charging = ChargingApi(http)

    // 300 km straight east, 250 km range (200 km usable)
    private val long = List(301) { LngLat(6 + it * 0.0142, 50.94) }

    @Test
    fun `charges at stops already on the route instead of suggesting new ones`() = runTest {
        assertEquals(emptyList<ChargingStop>(), planChargingStops(charging, long, flat(long), battery(250), listOf(150_000.0)))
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
            assertEquals("ndw,chargy,ocpdb,bnetza,bfe,ecomovement,irve,fintraffic,vialietuva,tii,yme,hamburg,belib,letel,greenmobility,evolt,chargyuk,indigo", r.param("sources"))
            ok("""{"locations":[{"id":"x","lngLat":[${6 + 0.0142 * 180},50.941],"connectors":[{"plug":"ccs","powerKw":150,"dc":true,"total":4}],"source":"ndw"}],"fetched":{}}""")
        }
        val stops = planChargingStops(charging, long, flat(long), battery(250), server = server)!!
        assertEquals(listOf("x"), stops.map { it.location.id })
        assertEquals(150.0, stops[0].powerKw, 0.0)
        assertTrue(stops[0].alongM in 175_000.0..185_000.0)
    }

    /** The service has chargers at these kilometres. Returns the stretches asked about. */
    private fun chargersAt(vararg kms: Int): MutableList<Pair<Int, Int>> {
        val asked = mutableListOf<Pair<Int, Int>>()
        http.on("/api/places/v1/charging/along") { r ->
            val line = decodePolyline(r.param("line")!!, 5)
            fun km(p: LngLat) = ((p.lon - 6) / 0.0142).roundToInt()
            val stretch = km(line.first()) to km(line.last())
            asked += stretch
            val found = kms.filter { it in stretch.first..stretch.second }.joinToString(",") {
                """{"id":"km$it","lngLat":[${6 + 0.0142 * it},50.941],"connectors":[{"plug":"ccs","powerKw":150,"dc":true,"total":4}],"source":"ndw"}"""
            }
            ok("""{"locations":[$found],"fetched":{}}""")
        }
        return asked
    }

    private suspend fun ids(shape: List<LngLat>, battery: Battery, use: Use = flat(shape)) =
        planChargingStops(charging, shape, use, battery)?.map { it.location.id }

    @Test
    fun `looks where the charge at the start runs out`() = runTest {
        val asked = chargersAt(60, 180)
        assertEquals(listOf("km180"), ids(long, battery(250)))
        assertEquals(listOf(150 to 201), asked)
        asked.clear()
        // half full: 75 km to the first one, where 80 % isn't enough for the other 240
        assertEquals(listOf("km60", "km180"), ids(long, battery(250, 50)))
        assertEquals(46 to 75, asked[0])
    }

    @Test
    fun `stops earlier where the way there takes more`() = runTest {
        // the first 100 km take twice as much: 200 km of range end at km 100
        val asked = chargersAt(90, 180)
        val cum = cumulative(long)
        val uphill = Use(cum, cum, DoubleArray(cum.size) { cum[it] + minOf(cum[it], 100_000.0) })
        assertEquals(listOf("km90", "km180"), ids(long, battery(250), uphill))
        assertEquals(61 to 100, asked[0])
        assertFalse(uphill.coveredBy(battery(250), listOf(180_000.0)))
        assertTrue(uphill.coveredBy(battery(250), listOf(90_000.0, 180_000.0)))
    }

    @Test
    fun `goes on above 80 percent or stops early only where there is no other charger`() = runTest {
        // from km 60: fast charging reaches km 210, a full battery km 260
        chargersAt(60, 250)
        assertEquals(listOf("km60", "km250"), ids(List(401) { LngLat(6 + it * 0.0142, 50.94) }, battery(250, 50)))
        // nothing in the last 40 % of the way it gets: an earlier one
        chargersAt(20, 150)
        assertEquals(listOf("km20", "km150"), ids(long, battery(250, 50)))
        chargersAt(20)
        assertNull(ids(long, battery(250, 50)))
    }

    @Test
    fun `keeps the reserve on the way to the first charger where it can`() = runTest {
        chargersAt(20, 35, 180)
        assertEquals("km20", ids(long, battery(250, 30))?.first())
        chargersAt(10, 35, 180)
        assertEquals("km10", ids(long, battery(250, 30))?.first())
        chargersAt(35)
        assertEquals("km35", ids(long.take(101), battery(250, 30))?.first())
    }

    @Test
    fun `does not charge at the same place again and again`() = runTest {
        val asked = chargersAt(0)
        assertNull(ids(long, battery(250)))
        assertTrue(asked.size < 10)
    }

    @Test
    fun `an added station gives the same charging estimate as a suggestion even without saved minutes`() {
        val use = steady(350_000.0)
        val battery = battery(250, kwh = 50.0)
        for ((kw, minutes) in listOf(50.0 to 40, 150.0 to 15)) {
            val stop = ChargingStop(charger("a", 7.0, kw), 200_000.0, kw)
            val waypoint = stop.waypoint("Charger")
            assertEquals(Charger("bnetza", kw), waypoint.charger)
            val existing = ChargingPlace(stop.alongM, 0, waypoint.charger)
            val charge = chargePlan(emptyList(), use, battery, listOf(existing)).others.single()
            assertEquals(Span(minutes, minutes), charge.minutes)
            assertEquals(chargePlan(listOf(stop), use, battery).stops.single(), charge)
        }
    }

    @Test
    fun `a station that was a stop already counts as charging, its time only when it is known`() {
        val stop = ChargingStop(charger("a", 7.0, 150.0), 300_000.0, 150.0)
        val plan = chargePlan(listOf(stop), steady(500_000.0), battery(250, kwh = 50.0), listOf(ChargingPlace(150_000.0, 0)))
        // 100 km left at 150 km, charged to 200 for the next 150; then the full 250 for the last 200
        assertEquals(listOf(Triple(20, 100, 30)), percent(plan))
        assertEquals(listOf(Triple(40, 80, null)), percent(plan.others))
        assertFalse(plan.below(20))
        assertTrue(plan.below(25))
    }

    @Test
    fun `an accepted charge changes the arrival clock with the battery unless a stay was set`() {
        val line = listOf(0, 100, 200, 350).map { LngLat(0.0, it / 111.195) }
        val use = flat(line)
        val stop = ChargingStop(ChargeLocation("c", listOf(0.0, line[2].lat)), use.cum[2], 150.0)
        val accepted = stop.waypoint("Charger", chargePlan(listOf(stop), use, battery(250)).minutes.single())
        assertEquals(10, accepted.chargingMinutes)
        val drive = Route(
            "drive", TravelMode.CAR, shape = line, maneuvers = emptyList(), lengthM = use.cum.last(),
            timeS = 12_000.0, legTimesS = listOf(3000.0, 4000.0, 5000.0),
        )
        val shop = Place("shop", "Shop", line[1], visit = Visit(stayMin = 5))
        val car = RouteOptions(evRangeKm = 250, evBatteryKwh = 77.0, evMaxKw = 100.0)
        fun checkArrival(minutes: Int, options: RouteOptions, at: Place = accepted) {
            val via = listOf(shop, at)
            val updated = via.withChargingMinutes(chargingPlaces(drive, via), use, options.battery)
            val points = listOf(Place("a", "Start", line.first())) + updated + Place("b", "End", line.last())
            val arrival = 12_000_000L + (minutes + 5) * 60_000L
            assertEquals(arrival, routeTimes(drive, visitsOf(points, true), null, 0)!!.last().arrive)
            assertEquals(arrival, NavState(drive, points, options).arrivesAt(0))
        }
        checkArrival(45, car)
        checkArrival(55, car.copy(evStartPct = 90))
        checkArrival(0, car.copy(evRangeKm = 500))
        val timed = accepted.copy(visit = Visit(stayMin = 15))
        checkArrival(15, car, timed)
        val stations = chargingPlaces(drive, listOf(shop, timed))
        assertTrue(chargePlan(emptyList(), use, car.battery, stations).others.single().extraMin > 0)
        checkArrival(0, car, accepted.copy(charger = null))
    }

    @Test
    fun `no charger is null, no answer from the service is an error of its own`() = runTest {
        http.on("/api/places/v1/charging/along") { ok("""{"locations":[],"fetched":{}}""") }
        assertNull(planChargingStops(charging, long, flat(long), battery(250)))
        http.on("/api/places/v1/charging/along") { org.openwebmap.app.core.api.HttpResponse(502, "") }
        try {
            planChargingStops(charging, long, flat(long), battery(250))
            fail("expected ChargersUnavailableException")
        } catch (_: ChargersUnavailableException) {
        }
    }

    @Test
    fun `a range that covers the trip asks for nothing`() = runTest {
        assertEquals(emptyList<ChargingStop>(), planChargingStops(charging, long, flat(long), battery(500)))
        assertTrue(http.requests.isEmpty())
    }

    @Test
    fun `the chargers on a route cover it only if no leg between them is longer than the range`() {
        // 250 km of range: 200 km usable, 15 % slack to reach a stop
        assertTrue(rangeCovers(150_000.0, battery(250), emptyList()))
        assertFalse(rangeCovers(300_000.0, battery(250), emptyList()))
        assertTrue(rangeCovers(300_000.0, battery(250), listOf(150_000.0)))
        assertTrue(rangeCovers(300_000.0, battery(250), listOf(225_000.0)))
        // the detour made the first leg too long, or the last one is
        assertFalse(rangeCovers(300_000.0, battery(250), listOf(240_000.0)))
        assertFalse(rangeCovers(500_000.0, battery(250), listOf(150_000.0)))
        assertTrue(rangeCovers(500_000.0, battery(250), listOf(330_000.0, 150_000.0)))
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
        val via = listOf(Place("c", "Station", line[6], category = "amenity=charging_station"))
        assertEquals(6_000.0, chargingPlaces(route, via).single().alongM, 50.0)
        // the nearest point of the line is passed at 2 km already
        assertEquals(2_000.0, alongOf(line, line[6]), 50.0)
    }
}

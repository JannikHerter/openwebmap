package org.openwebmap.app.core.outing

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.LegKind
import org.openwebmap.app.core.api.PlannedTime
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.TransitPlan
import org.openwebmap.app.core.api.TransitQuery
import org.openwebmap.app.core.api.TransitStop
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.ElevationProfile
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.roundToInt

/** Port of the web app's outing/outing.test.ts. */
class OutingTest {
    private val h = 3_600_000L
    /** Saturday 08:00 in Germany. */
    private val t0 = Instant.parse("2026-12-12T07:00:00Z").toEpochMilli()

    private fun route(shape: List<LngLat>, timeS: Double, mode: TravelMode = TravelMode.WALK, lengthM: Double = 10_000.0, elevation: ElevationProfile? = null) =
        Route("r", mode, shape = shape, maneuvers = emptyList(), lengthM = lengthM, timeS = timeS, elevation = elevation)

    private val stop = TransitStop("s", LngLat(0.0, 0.0))
    private fun itinerary(start: Long, end: Long, ride: Boolean = true) = TransitItinerary(
        id = "$start", start = start, end = end, durationS = (end - start) / 1000.0, transfers = 0,
        legs = if (ride) listOf(TransitLeg(LegKind.TRANSIT, stop, stop, start, end, false, 0.0, emptyList())) else emptyList(),
        realTime = false, cancelled = false,
    )

    private val home = LngLat(6.9583, 50.9413)
    /** The clock at home. */
    private val berlin = ZoneId.of("Europe/Berlin")
    private val start = LngLat(6.4166, 50.5397)
    private val end = LngLat(6.5, 50.6)
    private val tour = route(listOf(start, end), 3 * 3600.0, lengthM = 12_000.0, elevation = ElevationProfile(emptyList(), emptyList(), 600, 400))

    @Test
    fun `DIN 33466 adds half the shorter of flat and vertical time to the longer`() {
        // 12 km = 3 h flat; 600 m up + 400 m down = 2.8 h; 3 + 1.4 = 4.4 h
        assertEquals((4.4 * 3600).roundToInt().toDouble(), din33466S(12_000.0, 600.0, 400.0), 0.0)
        assertEquals(2 * 3600.0, din33466S(8_000.0, 0.0, 0.0), 0.0)
        // Schierke → Brocken (7.5 km, ~540 m up): ~2 h 47 min
        assertEquals(167, (din33466S(7_510.0, 540.0, 0.0) / 60).roundToInt())
    }

    @Test
    fun `keeps hiking time by default and when a personal pace would shorten it`() {
        val options = RouteOptions(speeds = mapOf(TravelMode.WALK to 4.0))
        assertEquals(15_840.0 to true, tourDuration(tour, options))
        assertEquals(15_840.0 to true, tourDuration(tour.copy(timeS = 6 * 3600.0)))
    }

    @Test
    fun `uses the router's time for bikes and walks without heights`() {
        assertEquals(3 * 3600.0 to false, tourDuration(tour.copy(mode = TravelMode.BIKE)))
        assertEquals(999.0 to false, tourDuration(route(listOf(start, end), 999.0)))
    }

    @Test
    fun `best itinerary arrives first, or leaves last when arriving by a time, and the day ends at 23-59`() {
        val its = listOf(itinerary(t0, t0 + 3 * h), itinerary(t0 + h, t0 + 2 * h), itinerary(t0 + 2 * h, t0 + 4 * h))
        assertEquals(t0 + 2 * h, bestItinerary(its, false)?.end)
        assertEquals(t0 + 2 * h, bestItinerary(its, true)?.start)
        assertNull(bestItinerary(listOf(itinerary(t0, t0 + h).copy(cancelled = true)), false))
        val endOfDay = Instant.ofEpochMilli(endOfDay(t0, berlin)).atZone(berlin)
        assertEquals(listOf(23, 59, 12), listOf(endOfDay.hour, endOfDay.minute, endOfDay.dayOfMonth))
        // 23:30 UTC is already the 13th in Berlin: that day ends then
        val lateNight = Instant.parse("2026-12-12T23:30:00Z").toEpochMilli()
        assertEquals(13, Instant.ofEpochMilli(endOfDay(lateNight, berlin)).atZone(berlin).dayOfMonth)
    }

    /** Fakes: public transport answers by question, the router by the mode and its ends. */
    private class Fakes(val answer: (TransitQuery) -> List<TransitItinerary>, val routes: Map<TravelMode, Route>, val parkingsAt: List<LngLat> = emptyList()) : OutingDeps {
        val asked = mutableListOf<TransitQuery>()
        override suspend fun plan(q: TransitQuery, beforeLongWalk: suspend () -> Unit): TransitPlan {
            synchronized(asked) { asked += q }
            return TransitPlan(answer(q))
        }
        override suspend fun route(waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions, planned: PlannedTime?): List<Route> =
            routes[mode]?.let { listOf(it.copy(shape = listOf(waypoints.first(), waypoints.last()))) }.orEmpty()
        override suspend fun parkings(near: LngLat) = parkingsAt.mapIndexed { i, p -> Place(id = "p$i", name = "P$i", lngLat = p) }
    }

    private fun input(approach: ApproachMode, time: Long, arriveBy: Boolean = false, tour: Route = this.tour) =
        OutingInput(home, tour, approach, time, arriveBy, RouteOptions())

    @Test
    fun `by public transport the Return leaves from the Tour's estimated end, and the last one is known`() = runTest {
        val fakes = Fakes({ q ->
            when {
                q.to == start -> listOf(itinerary(t0 + h / 4, t0 + 2 * h), itinerary(t0 + h, t0 + 5 * h / 2))
                !q.arriveBy -> listOf(itinerary(q.time!! + h / 2, q.time + 5 * h / 2))
                else -> listOf(itinerary(t0 + 10 * h, t0 + 12 * h), itinerary(t0 + 11 * h, t0 + 13 * h))
            }
        }, emptyMap())
        val plan = planOuting(input(ApproachMode.TRANSIT, t0), fakes)
        assertEquals(t0 + 2 * h, plan.approach.end)
        assertEquals(t0 + 2 * h + 15_840_000, plan.tourEnd)
        assertEquals(plan.tourEnd, fakes.asked.first { it.from == end && !it.arriveBy }.time)
        assertEquals(plan.tourEnd + h / 2, plan.ret?.start)
        assertEquals(t0 + 11 * h, plan.lastReturn?.start)
        assertFalse(plan.late)
    }

    @Test
    fun `at 2 km per hour the 12 km walk from 17-00 misses the last train at 22-00`() = runTest {
        val last = itinerary(t0 + 14 * h, t0 + 15 * h)
        val fakes = Fakes({ q ->
            when {
                q.to == start -> listOf(itinerary(t0 + 8 * h, t0 + 9 * h))
                q.arriveBy || q.time!! <= last.start -> listOf(last)
                else -> emptyList()
            }
        }, emptyMap())
        val trip = input(ApproachMode.TRANSIT, t0 + 8 * h, tour = tour.copy(timeS = 6 * 3600.0))
            .copy(options = RouteOptions(speeds = mapOf(TravelMode.WALK to 2.0)))
        val plan = planOuting(trip, fakes)
        assertEquals(t0 + 15 * h, fakes.asked.first { it.from == end && !it.arriveBy }.time)
        assertFalse(plan.tourDin)
        assertNull(plan.ret)
        assertTrue(plan.late)
    }

    @Test
    fun `warns when the Tour ends after the last Return has left`() = runTest {
        val fakes = Fakes({ q ->
            when {
                q.to == start -> listOf(itinerary(t0, t0 + 6 * h))
                !q.arriveBy -> emptyList()
                else -> listOf(itinerary(t0 + 9 * h, t0 + 10 * h))
            }
        }, emptyMap())
        val plan = planOuting(input(ApproachMode.TRANSIT, t0), fakes)
        assertNull(plan.ret)
        assertTrue(plan.late)
    }

    private val morning = LocalDate.of(2026, 10, 24).atTime(8, 0).atZone(berlin)
    private val day = morning.toInstant().toEpochMilli()

    private inner class SlowApproach(val retry: String? = null) : OutingDeps by Fakes({ emptyList() }, emptyMap()) {
        val outward = CompletableDeferred<TransitItinerary?>()
        val firstReturn = CompletableDeferred<Unit>()
        val asked = mutableListOf<TransitQuery>()
        val retries = mutableListOf<TransitQuery>()
        override suspend fun plan(q: TransitQuery, beforeLongWalk: suspend () -> Unit): TransitPlan {
            asked += q
            if (q.from == home) {
                if (retry == "approach") beforeLongWalk()
                return TransitPlan(listOfNotNull(outward.await()))
            }
            val time = requireNotNull(q.time)
            if (!q.arriveBy) {
                if (retry == "return") {
                    firstReturn.await()
                    beforeLongWalk()
                    retries += q
                }
                return TransitPlan(listOf(itinerary(time, time + h)))
            }
            if (retry == "failedLast" && asked.size == 2) error("503")
            beforeLongWalk()
            retries += q
            return TransitPlan(listOf(itinerary(time - h, time)))
        }
    }

    @Test
    fun `overlaps only the last train and lets the two Returns retry longer walks together`() = runTest {
        val deps = SlowApproach(retry = "return")
        val result = async { planOuting(input(ApproachMode.TRANSIT, day), deps) }
        testScheduler.advanceUntilIdle()
        assertEquals(2, deps.asked.size)
        assertEquals(TransitQuery(end, home, endOfDay(day, berlin), true), deps.asked.last())
        assertTrue(deps.retries.isEmpty())
        deps.outward.complete(itinerary(day, day + h))
        testScheduler.advanceUntilIdle()
        assertEquals(3, deps.asked.size)
        assertTrue(deps.retries.isEmpty())
        deps.firstReturn.complete(Unit)
        val plan = result.await()
        assertEquals(plan.tourEnd, deps.asked.last().time)
        assertEquals(2, deps.retries.size)
        assertEquals(endOfDay(day, berlin) - h, plan.lastReturn?.start)
    }

    @Test
    fun `still asks at the usual time if the early last train request already failed`() = runTest {
        val deps = SlowApproach(retry = "failedLast")
        val result = async { planOuting(input(ApproachMode.TRANSIT, day), deps) }
        testScheduler.advanceUntilIdle()
        deps.outward.complete(itinerary(day, day + h))
        assertEquals(endOfDay(day, berlin) - h, result.await().lastReturn?.start)
        assertEquals(2, deps.asked.count { it.arriveBy })
    }

    @Test
    fun `drops the early request and its retry if the first connection leaves tomorrow`() = runTest {
        val deps = SlowApproach()
        val result = async { planOuting(input(ApproachMode.TRANSIT, day), deps) }
        testScheduler.advanceUntilIdle()
        val next = morning.plusDays(1).toInstant().toEpochMilli()
        deps.outward.complete(itinerary(next, next + h))
        val plan = result.await()
        assertEquals(listOf(endOfDay(day, berlin), endOfDay(next, berlin)), deps.asked.filter { it.arriveBy }.map { it.time })
        assertEquals(listOf(endOfDay(next, berlin)), deps.retries.map { it.time })
        assertEquals(endOfDay(next, berlin) - h, plan.lastReturn?.start)
    }

    @Test
    fun `doesn't start a search home while the Approach retries with a longer walk`() = runTest {
        val deps = SlowApproach(retry = "approach")
        val result = async { runCatching { planOuting(input(ApproachMode.TRANSIT, day), deps) } }
        testScheduler.advanceUntilIdle()
        assertEquals(1, deps.asked.size)
        deps.outward.complete(null)
        assertEquals("approach", (result.await().exceptionOrNull() as OutingException).part)
    }

    @Test
    fun `doesn't retry or publish a superseded plan even if the Approach still arrives`() = runTest {
        val deps = SlowApproach()
        val result = async { planOuting(input(ApproachMode.TRANSIT, day), deps) }
        testScheduler.advanceUntilIdle()
        result.cancel()
        deps.outward.complete(itinerary(day, day + h))
        result.join()
        assertTrue(result.isCancelled)
        assertEquals(2, deps.asked.size)
        assertTrue(deps.retries.isEmpty())
    }

    @Test
    fun `never looks ahead for park and ride, arrive by, or a late departure`() = runTest {
        for (trip in listOf(
            input(ApproachMode.PARK_RIDE, day),
            input(ApproachMode.TRANSIT, day, arriveBy = true),
            input(ApproachMode.TRANSIT, endOfDay(day, berlin) - 60_000),
        )) {
            val deps = SlowApproach()
            val result = async { runCatching { planOuting(trip, deps) } }
            testScheduler.advanceUntilIdle()
            assertEquals(1, deps.asked.size)
            deps.outward.complete(null)
            assertEquals("approach", (result.await().exceptionOrNull() as OutingException).part)
        }
    }

    @Test
    fun `no connection the next morning is the way back`() = runTest {
        val fakes = Fakes({ q ->
            when {
                q.to == start -> listOf(itinerary(t0, t0 + 2 * h))
                !q.arriveBy -> listOf(itinerary(t0 + 24 * h, t0 + 26 * h))
                else -> listOf(itinerary(t0 + 9 * h, t0 + 10 * h))
            }
        }, emptyMap())
        val plan = planOuting(input(ApproachMode.TRANSIT, t0), fakes)
        assertNull(plan.ret)
        assertTrue(plan.late)
    }

    @Test
    fun `in a wheelchair the Tour takes the router's time, not a hiker's`() {
        assertEquals(3 * 3600.0 to false, tourDuration(tour, RouteOptions(wheelchair = true)))
    }

    private val carRoutes = mapOf(
        TravelMode.CAR to route(emptyList(), 3600.0, TravelMode.CAR),
        TravelMode.WALK to route(emptyList(), 600.0),
    )

    @Test
    fun `by car to the nearest car park, a walk to the start, and back to the car the quicker way`() = runTest {
        val near = LngLat(6.42, 50.542)
        val fakes = Fakes({ q -> listOf(itinerary(q.time!! + h / 10, q.time + h / 2)) }, carRoutes, listOf(LngLat(6.43, 50.55), near))
        val plan = planOuting(input(ApproachMode.CAR, t0), fakes)
        assertEquals(near, plan.parking?.lngLat)
        assertEquals(near, plan.approach.drive?.shape?.last())
        // drive 1 h, walk 10 min to the start
        assertEquals(t0 + h + 600_000, plan.tourStart)
        // the end is far from the car: walking (10 min in the fake) beats the bus (30 min)
        assertNotNull(plan.ret?.walk)
        assertNull(plan.ret?.itinerary)
        assertEquals(plan.tourEnd + 600_000 + h, plan.ret?.end)
        assertFalse(plan.late)
    }

    @Test
    fun `arriving by a time leaves as much earlier as the drive and the walk take`() = runTest {
        val at = t0 + 3 * h
        val plan = planOuting(input(ApproachMode.CAR, at, arriveBy = true, tour = tour.copy(shape = listOf(start, start))), Fakes({ emptyList() }, carRoutes))
        // no car park nearby: the car route ends at the start, no walk
        assertNull(plan.parking)
        assertEquals(at - h, plan.approach.start)
        assertEquals(at, plan.tourStart)
        // a round Tour ends at the car: drive home at once
        assertEquals(plan.tourEnd + h, plan.ret?.end)
    }

    @Test
    fun `by car the bus back to the car when it is quicker, and the last one is known`() = runTest {
        val fakes = Fakes(
            { q -> if (q.arriveBy) listOf(itinerary(t0 + 12 * h, t0 + 25 * h / 2)) else listOf(itinerary(q.time!! + h / 10, q.time + h / 5)) },
            carRoutes + (TravelMode.WALK to route(emptyList(), 2 * 3600.0)),
        )
        val plan = planOuting(input(ApproachMode.CAR, t0), fakes)
        assertNotNull(plan.ret?.itinerary)
        assertNull(plan.ret?.walk)
        assertEquals(t0 + 12 * h, plan.lastReturn?.start)
        assertFalse(plan.late)
    }

    @Test
    fun `warns of a long walk back to the car after the last bus`() = runTest {
        val fakes = Fakes(
            { q -> if (q.arriveBy) listOf(itinerary(t0 + 3 * h, t0 + 7 * h / 2)) else emptyList() },
            carRoutes + (TravelMode.WALK to route(emptyList(), 4 * 3600.0)),
        )
        val plan = planOuting(input(ApproachMode.CAR, t0), fakes)
        assertNotNull(plan.ret?.walk)
        assertTrue(plan.late)
    }

    @Test
    fun `doesn't warn when the walk back is only a little slower than the missed bus`() = runTest {
        // the last bus (34 min) left before the Tour's end, the walk takes 43 min
        val fakes = Fakes(
            { q -> if (q.arriveBy) listOf(itinerary(t0 + 3 * h, t0 + 3 * h + 34 * 60_000)) else emptyList() },
            carRoutes + (TravelMode.WALK to route(emptyList(), 43 * 60.0)),
        )
        val plan = planOuting(input(ApproachMode.CAR, t0), fakes)
        assertNotNull(plan.ret?.walk)
        assertNotNull(plan.lastReturn)
        assertFalse(plan.late)
    }

    @Test
    fun `a bike Tour takes the bike on public transport, and rides back to the car`() = runTest {
        val modes = mutableListOf<TravelMode>()
        val fakes = object : OutingDeps {
            val asked = mutableListOf<TransitQuery>()
            override suspend fun plan(q: TransitQuery, beforeLongWalk: suspend () -> Unit): TransitPlan {
                synchronized(asked) { asked += q }
                return TransitPlan(listOf(itinerary(q.time!! + h / 10, q.time + h)))
            }
            override suspend fun route(waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions, planned: PlannedTime?): List<Route> {
                synchronized(modes) { modes += mode }
                return listOf(route(listOf(waypoints.first(), waypoints.last()), 600.0, mode))
            }
            override suspend fun parkings(near: LngLat) = listOf(Place(id = "p", name = "P", lngLat = LngLat(near.lon + 0.004, near.lat)))
        }
        val bikeTour = tour.copy(mode = TravelMode.BIKE)
        planOuting(input(ApproachMode.TRANSIT, t0, tour = bikeTour), fakes)
        assertEquals(3, fakes.asked.size)
        assertTrue(fakes.asked.all { it.bike })
        val byCar = planOuting(input(ApproachMode.CAR, t0, tour = bikeTour), fakes)
        // from the car park to the Tour and back to the car: ridden
        assertEquals(TravelMode.BIKE, byCar.approach.walk?.mode)
        assertEquals(TravelMode.BIKE, byCar.ret?.walk?.mode)
        assertFalse(TravelMode.WALK in modes)
        // a hike leaves the bike at home, even when the bike option was last left on
        fakes.asked.clear()
        planOuting(input(ApproachMode.TRANSIT, t0).copy(options = RouteOptions(bikeOnBoard = true)), fakes)
        assertEquals(3, fakes.asked.size)
        assertFalse(fakes.asked.any { it.bike })
    }

    @Test
    fun `by park and ride to the car park the plan chose, and back to it before driving home`() = runTest {
        val carPark = LngLat(6.6, 50.7)
        val asked = mutableListOf<TransitQuery>()
        val deps = object : OutingDeps {
            override suspend fun plan(q: TransitQuery, beforeLongWalk: suspend () -> Unit): TransitPlan {
                synchronized(asked) { asked += q }
                val it = itinerary(q.time!! + h / 10, q.time + h)
                // there: a drive to the car park first (only when asked for park and ride)
                val drive = TransitLeg(LegKind.CAR, stop, TransitStop("P+R Euskirchen", carPark), it.start, it.start, false, 0.0, emptyList())
                return TransitPlan(listOf(if (q.parkRide) it.copy(legs = listOf(drive) + it.legs) else it))
            }
            override suspend fun route(waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions, planned: PlannedTime?) =
                listOf(route(listOf(waypoints.first(), waypoints.last()), 1800.0, mode))
            override suspend fun parkings(near: LngLat) = emptyList<Place>()
        }
        val plan = planOuting(input(ApproachMode.PARK_RIDE, t0), deps)
        // asked once with park and ride (there), twice back to the car park without
        assertEquals(listOf(true, false, false), asked.sortedBy { !it.parkRide }.map { it.parkRide })
        assertTrue(asked.filter { !it.parkRide }.all { it.to == carPark })
        assertEquals("P+R Euskirchen", plan.parking?.name)
        // the Return: public transport to the car park, then 30 min home
        assertEquals(listOf(carPark, home), plan.ret?.drive?.shape)
        assertEquals(plan.ret!!.itinerary!!.end + 1_800_000, plan.ret.end)
    }

    @Test
    fun `by park and ride home by public transport when the plan didn't drive`() = runTest {
        val fakes = Fakes({ q -> listOf(itinerary(q.time!! + h / 10, q.time + h)) }, emptyMap())
        val plan = planOuting(input(ApproachMode.PARK_RIDE, t0), fakes)
        assertTrue(fakes.asked.filter { !it.parkRide }.all { it.to == home })
        assertNull(plan.parking)
        assertNull(plan.ret?.drive)
    }

    @Test
    fun `a car park for hikers over a nearer one, else the nearest`() {
        val near = Place("e", "Edeka", LngLat(6.4167, 50.5398))
        val tagged = Place("t", "Hikers' car park", LngLat(6.42, 50.542), tags = mapOf("hiking" to "yes"))
        val named = Place("n", "Wanderparkplatz Hohe Acht", LngLat(6.425, 50.545))
        assertEquals("Hikers' car park", chooseParking(listOf(near, named, tagged), start)?.name)
        assertEquals("Wanderparkplatz Hohe Acht", chooseParking(listOf(near, named), start)?.name)
        assertEquals("Edeka", chooseParking(listOf(near), start)?.name)
        assertNull(chooseParking(emptyList(), start))
    }
}

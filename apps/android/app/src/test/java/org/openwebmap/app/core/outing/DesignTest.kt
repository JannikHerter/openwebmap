package org.openwebmap.app.core.outing

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.LegKind
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.TransitPlan
import org.openwebmap.app.core.api.TransitQuery
import org.openwebmap.app.core.api.TransitStop
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId

/** Port of the web app's outing/design.test.ts. */
class DesignTest {
    private val h = 3_600_000L
    private val t0 = Instant.parse("2026-12-12T07:00:00Z").toEpochMilli()
    private val home = LngLat(10.0, 52.0)
    private val goal = Place("peak", "Brocken", LngLat(10.6156, 51.7991), category = "natural=peak")
    private val stop = TransitStop("s", LngLat(0.0, 0.0))

    private fun dto(id: String, timeS: Double, lon: Double = 10.6, lat: Double = 51.8) = TourStartDto(id, id, lat, lon, timeS)
    private fun itinerary(start: Long, end: Long) = TransitItinerary(
        id = "$start", start = start, end = end, durationS = (end - start) / 1000.0, transfers = 0,
        legs = listOf(TransitLeg(LegKind.TRANSIT, stop, stop, start, end, false, 0.0, emptyList())),
        realTime = false, cancelled = false,
    )

    private class Deps(val stops: List<TourStartDto>, val carParks: List<TourStartDto>, val answer: (TransitQuery, String) -> List<TransitItinerary>) : DesignDeps {
        val queries = mutableListOf<TransitQuery>()
        override suspend fun starts(goal: LngLat, sac: Int) = TourStartsDto(stops, carParks)
        override suspend fun plan(q: TransitQuery): TransitPlan {
            synchronized(queries) { queries += q }
            val at = if (q.from == HOME) q.to else q.from
            val id = stops.firstOrNull { it.lon == at.lon && it.lat == at.lat }?.id.orEmpty()
            return TransitPlan(answer(q, id))
        }
        override suspend fun drive(from: LngLat, to: LngLat) =
            Route("d", TravelMode.CAR, shape = listOf(from, to), maneuvers = emptyList(), lengthM = 0.0, timeS = if (to.lat > 51.85) 7200.0 else 3600.0)
        companion object { val HOME = LngLat(10.0, 52.0) }
    }

    private fun input(approach: ApproachMode, timeMs: Long? = null, arriveBy: Boolean = false) =
        DesignInput(goal, home, approach, timeMs, arriveBy, RouteOptions(hikeDifficulty = 3, sharing = true, parkRide = true))

    @Test
    fun `a Tour leaves now in the morning, else the next morning at 08-00`() {
        val zone = ZoneId.of("Europe/Berlin")
        fun at(day: Int, hour: Int, min: Int = 0) = LocalDateTime.of(2026, 12, day, hour, min).atZone(zone).toInstant().toEpochMilli()
        assertEquals(at(12, 7, 30), hikingDay(at(12, 7, 30), zone))
        assertEquals(at(13, 8), hikingDay(at(12, 18, 20), zone))
    }

    @Test
    fun `by public transport, every start is paired with every end by the time door to door`() = runTest {
        // A: 1 h there, 2 h hike; B: 2 h there, 1 h hike; the way back from B is quick
        val a = dto("A", 2 * 3600.0, lon = 10.5)
        val b = dto("B", 3600.0, lon = 10.7)
        val summit = dto("S", 5 * 60.0, lon = 10.6)
        val deps = Deps(listOf(summit, a, b), emptyList()) { q, id ->
            if (q.from == home) listOf(itinerary(t0, t0 + (if (id == "A") 1 else 2) * h))
            else listOf(itinerary(q.time!!, q.time!! + if (id == "A") 2 * h else h / 2))
        }
        val found = designTour(input(ApproachMode.TRANSIT), deps, "P", t0)
        assertEquals(
            listOf(Triple("A", "B", 4.5), Triple("B", "B", 4.5), Triple("A", "A", 7.0)),
            found.map { Triple(it.start.place.name, it.end.place.name, it.totalS / 3600) },
        )
        assertEquals(t0, found[0].leave)
        // a stop at the summit is no start; the way back is asked for from the earliest arrival
        assertFalse(deps.queries.any { it.to.lon == 10.6 || it.from.lon == 10.6 })
        assertEquals(t0 + 3 * h + h, deps.queries.first { it.from.lon == 10.7 }.time)
        // no sharing, P+R or bike on a hike's public transport
        assertTrue(deps.queries.all { !it.sharing && !it.parkRide && !it.bike })
    }

    @Test
    fun `by public transport, nothing is offered when no start can be reached`() = runTest {
        val deps = Deps(listOf(dto("A", 2 * 3600.0)), emptyList()) { _, _ -> emptyList() }
        assertEquals(emptyList<TourSuggestion>(), designTour(input(ApproachMode.TRANSIT), deps, "P", t0))
    }

    @Test
    fun `by car, a Tour comes back to the same hikers' car park, the quickest drive and hike first`() = runTest {
        val near = dto("P1", 2 * 3600.0, lat = 51.8)
        val far = dto("P2", 3600.0, lat = 51.9)
        val deps = Deps(emptyList(), listOf(far, near)) { _, _ -> emptyList() }
        val found = designTour(input(ApproachMode.CAR), deps, "P", t0)
        assertEquals(
            listOf(Triple("P2", "P2", 6.0), Triple("P1", "P1", 6.0)),
            found.map { Triple(it.start.place.name, it.end.place.name, it.totalS / 3600) },
        )
        assertEquals("yes", found[0].start.place.tags["hiking"])
        // arriving by a time: leave one drive earlier
        assertEquals(t0 - 2 * h, designTour(input(ApproachMode.CAR, t0, arriveBy = true), deps, "P", t0)[0].leave)
    }

    @Test
    fun `goals are summits, huts and viewpoints`() {
        assertTrue(isTourGoal("natural=peak"))
        assertTrue(isTourGoal("tourism=alpine_hut"))
        assertFalse(isTourGoal("amenity=restaurant"))
        assertFalse(isTourGoal(null))
    }
}

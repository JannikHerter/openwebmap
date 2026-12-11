package org.openwebmap.app.core.outing

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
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

    private open class Deps(
        val stops: List<TourStartDto>,
        val carParks: List<TourStartDto>,
        val hikeS: (String, String) -> Double = { _, _ -> 0.0 },
        val answer: (TransitQuery, String) -> List<TransitItinerary>,
    ) : DesignDeps {
        val queries = mutableListOf<TransitQuery>()
        private fun idAt(p: LngLat) = (stops + carParks).firstOrNull { it.lon == p.lon && it.lat == p.lat }?.id.orEmpty()
        private fun route(mode: TravelMode, timeS: Double) =
            Route("r", mode, shape = emptyList(), maneuvers = emptyList(), lengthM = 0.0, timeS = timeS)
        override suspend fun starts(goal: LngLat, sac: Int) = TourStartsDto(stops, carParks)
        override suspend fun plan(q: TransitQuery): TransitPlan {
            synchronized(queries) { queries += q }
            return TransitPlan(answer(q, idAt(if (q.from == HOME) q.to else q.from)))
        }
        override suspend fun drive(from: LngLat, to: LngLat) = route(TravelMode.CAR, if (to.lat > 51.85) 7200.0 else 3600.0)
        override suspend fun hike(points: List<LngLat>, options: RouteOptions) = route(TravelMode.WALK, hikeS(idAt(points.first()), idAt(points.last())))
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
        assertEquals(at(12, 8), hikingDay(at(12, 0, 30), zone))
    }

    @Test
    fun `the quickest hikes of at least 20 min are candidates, one per place`() {
        val list = listOf(
            dto("summit", 5 * 60.0, lon = 10.6),
            dto("Königswinter Bf", 33 * 60.0, lon = 7.2),
            dto("Königswinter Fähre", 39 * 60.0, lon = 7.201),
            dto("Rhöndorf", 50 * 60.0, lon = 7.22),
        )
        assertEquals(listOf("Königswinter Bf", "Rhöndorf"), spread(list, false, "P").map { it.place.name })
    }

    // A: 1 h there, 2 h hike; B: 2.5 h there, 1 h hike. The ways back are asked for from when
    // the quickest (via A) reaches the goal, 3 h: from A at 5 h (2 h home), from B at 4 h (½ h)
    private val a = dto("A", 2 * 3600.0, lon = 10.5)
    private val b = dto("B", 3600.0, lon = 10.7)
    private val ride = { q: TransitQuery, id: String ->
        val t = q.time!!
        if (q.from == home) listOf(itinerary(t, t + (if (id == "A") 2 else 5) * h / 2))
        else listOf(itinerary(t, t + if (id == "A") 2 * h else h / 2))
    }
    private val flat = { from: String, to: String -> listOf(from, to).sumOf { if (it == "A") 7200.0 else 3600.0 } }
    private fun names(r: DesignResult) = r.suggestions.map { Triple(it.start.place.name, it.end.place.name, it.totalS / 3600) }

    @Test
    fun `by public transport, every start is paired with every end, door to door, waits included`() = runTest {
        val deps = Deps(listOf(dto("S", 5 * 60.0, lon = 10.6), a, b), emptyList(), flat, ride)
        val found = designTour(input(ApproachMode.TRANSIT), deps, "P", t0)
        // B and back misses B's way back priced at 4 h (at the end at 4.5 h): asked again
        assertEquals(listOf(Triple("A", "B", 4.5), Triple("B", "B", 5.0), Triple("A", "A", 7.0)), names(found))
        assertEquals(2, found.starts)
        assertEquals(t0, found.suggestions[0].leave)
        // a stop at the summit is no start
        assertFalse(deps.queries.any { it.to.lon == 10.6 || it.from.lon == 10.6 })
        assertEquals(listOf(t0 + 4 * h, t0 + 9 * h / 2), deps.queries.filter { it.from.lon == 10.7 }.map { it.time })
        // no sharing, P+R or bike on a hike's public transport
        assertTrue(deps.queries.all { !it.sharing && !it.parkRide && !it.bike })
    }

    @Test
    fun `by public transport, the next way back is asked for when the hike with heights is longer`() = runTest {
        // A → B takes 4 h with heights, not 3 h: home from B at 5 h
        val deps = Deps(listOf(a, b), emptyList(), { f, t -> if (f == "A" && t == "B") 4 * 3600.0 else flat(f, t) }, ride)
        val found = designTour(input(ApproachMode.TRANSIT), deps, "P", t0)
        assertEquals(listOf(Triple("B", "B", 5.0), Triple("A", "B", 5.5), Triple("A", "A", 7.0)), names(found))
        assertEquals(4 * 3600.0, found.suggestions[1].hikeS, 0.0)
    }

    @Test
    fun `by public transport, a Tour that falls out makes room for the next best`() = runTest {
        // with heights every hike to B is 2 h longer: B's last bus at 4.5 h is missed, the next is
        // the next morning. A → B and B and back fall out; B → A, fourth, takes their place
        val deps = Deps(listOf(a, b), emptyList(), { f, t -> flat(f, t) + if (t == "B") 7200.0 else 0.0 }) { q, id ->
            if (q.from != home && id == "B" && q.time!! > t0 + 9 * h / 2) listOf(itinerary(t0 + 24 * h, t0 + 25 * h)) else ride(q, id)
        }
        assertEquals(listOf(Triple("A", "A", 7.0), Triple("B", "A", 7.5)), names(designTour(input(ApproachMode.TRANSIT), deps, "P", t0)))
    }

    @Test
    fun `by public transport, nothing is offered when no start is reached or home is only the next day`() = runTest {
        val none = Deps(listOf(a), emptyList(), flat) { _, _ -> emptyList() }
        assertEquals(DesignResult(emptyList(), 1), designTour(input(ApproachMode.TRANSIT), none, "P", t0))
        val nextDay = Deps(listOf(a), emptyList(), flat) { q, id -> if (q.from == home) ride(q, id) else listOf(itinerary(t0 + 24 * h, t0 + 26 * h)) }
        assertEquals(DesignResult(emptyList(), 1), designTour(input(ApproachMode.TRANSIT), nextDay, "P", t0))
    }

    @Test
    fun `by public transport, it fails when the plans there or back failed`() {
        val there = object : Deps(listOf(a), emptyList(), flat, ride) {
            override suspend fun plan(q: TransitQuery): TransitPlan = throw IllegalStateException("429")
        }
        assertThrows(DesignFailed::class.java) { kotlinx.coroutines.runBlocking { designTour(input(ApproachMode.TRANSIT), there, "P", t0) } }
        val back = object : Deps(listOf(a), emptyList(), flat, ride) {
            override suspend fun plan(q: TransitQuery): TransitPlan = if (q.from == home) super.plan(q) else throw IllegalStateException("429")
        }
        assertThrows(DesignFailed::class.java) { kotlinx.coroutines.runBlocking { designTour(input(ApproachMode.TRANSIT), back, "P", t0) } }
    }

    @Test
    fun `by car, a Tour comes back to the same hikers' car park, the quickest drive and hike first`() = runTest {
        val near = dto("P1", 2 * 3600.0, lat = 51.8)
        val far = dto("P2", 3600.0, lat = 51.9)
        val deps = Deps(emptyList(), listOf(far, near), { from, _ -> if (from == "P1") 5 * 3600.0 else 2 * 3600.0 }) { _, _ -> emptyList() }
        val found = designTour(input(ApproachMode.CAR), deps, "P", t0).suggestions
        assertEquals(
            listOf(Triple("P2", "P2", 2 * 2 + 2.0), Triple("P1", "P1", 2 * 1 + 5.0)),
            found.map { Triple(it.start.place.name, it.end.place.name, it.totalS / 3600) },
        )
        assertEquals("yes", found[0].start.place.tags["hiking"])
        // arriving by a time: leave one drive earlier
        assertEquals(t0 - 2 * h, designTour(input(ApproachMode.CAR, t0, arriveBy = true), deps, "P", t0).suggestions[0].leave)
    }

    @Test
    fun `goals are summits, huts and viewpoints`() {
        assertTrue(isTourGoal("natural=peak"))
        assertTrue(isTourGoal("tourism=alpine_hut"))
        assertFalse(isTourGoal("amenity=restaurant"))
        assertFalse(isTourGoal(null))
    }
}

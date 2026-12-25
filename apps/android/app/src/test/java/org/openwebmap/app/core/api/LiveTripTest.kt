package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.fixture
import java.time.Instant

/**
 * Ports apps/web/src/transit/live.test.ts: RB 48 Köln Hbf 17:52 – Köln Messe/Deutz 17:54, a walk of
 * 2 minutes, ICE 17:58 – Düsseldorf 18:24 and 2 more minutes on foot. If the ICE is missed: another
 * one, 18:11 – 18:32.
 */
class LiveTripTest {
    private val plan = lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/plan-koeln-duesseldorf.json")).itineraries
    private val rb = plan[0].legs[1]
    private val ice = plan[0].legs[3]
    private val next = plan[1].legs[1]
    private val wayOn = plan[1].copy(startTime = next.startTime, duration = 1380.0, legs = plan[1].legs.drop(1))
    private val found = parseItinerary(
        plan[0].copy(legs = plan[0].legs.map { if (it === ice) it.copy(ifMissed = MotisIfMissed(itinerary = wayOn)) else it }),
    )

    private fun at(time: String) = Instant.parse("2026-11-20T$time:00Z").toEpochMilli()
    private fun later(iso: String, min: Long) = Instant.parse(iso).plusSeconds(min * 60).toString()
    private fun clock(ms: Long?) = ms?.let { Instant.ofEpochMilli(it).toString().substring(11, 16) }

    /** How `/v6/trip` answers: the whole run, here with a stop before and one after the ride. */
    private fun run(
        leg: MotisLeg, departs: Long = 0, arrives: Long = departs, cancelled: Boolean = false,
        from: (MotisPlace) -> MotisPlace = { it }, to: (MotisPlace) -> MotisPlace = { it },
    ): Pair<String, MotisItinerary> {
        val stops = listOf(from(leg.from.copy(scheduledDeparture = leg.scheduledStartTime, departure = later(leg.startTime, departs)))) +
            leg.intermediateStops.orEmpty() + to(leg.to.copy(scheduledArrival = leg.scheduledEndTime, arrival = later(leg.endTime, arrives)))
        val whole = leg.copy(
            from = MotisPlace("Start", lat = 50.0, lon = 7.0, scheduledDeparture = "2026-11-20T16:00:00Z"),
            to = MotisPlace("End", lat = 52.0, lon = 7.0, scheduledArrival = "2026-11-20T20:00:00Z"),
            intermediateStops = stops, startTime = "2026-11-20T16:00:00Z", endTime = "2026-11-20T20:00:00Z",
            realTime = true, cancelled = cancelled, legGeometry = MotisGeometry(),
        )
        return leg.tripId!! to MotisItinerary(legs = listOf(whole))
    }

    private fun now(vararg runs: Pair<String, MotisItinerary>) = withRuns(found, mapOf(*runs))

    @Test
    fun `the rides get the times of now, and the walks go with them`() {
        val trip = now(run(rb, departs = 3, arrives = 1), run(ice))
        assertEquals(
            listOf("17:53-17:55", "17:55-17:55", "17:55-17:57", "17:58-18:24", "18:24-18:26"),
            trip.legs.map { "${clock(it.start)}-${clock(it.end)}" },
        )
        assertEquals(listOf("17:53", "18:26"), listOf(clock(trip.start), clock(trip.end)))
        assertEquals(1980.0, trip.durationS, 0.0)
        val ride = trip.legs[1]
        assertEquals(listOf(3, 1), listOf(ride.departureDelayMin, ride.arrivalDelayMin))
        assertEquals("RB 48", ride.line)
        assertEquals(found.legs[1].shape, ride.shape)
        assertTrue(trip.realTime)
        assertNull(failureOf(trip))
    }

    @Test
    fun `without an answer, or with one of another run, a ride stays as it was`() {
        assertEquals(found, now())
        // after an import of new timetables an id can be another run's
        assertEquals(found, now(run(ice, from = { it.copy(scheduledDeparture = "2026-11-20T17:59:00Z") })))
        assertEquals(found, now(run(ice, from = { it.copy(stopId = "x", lat = 51.5) })))
    }

    @Test
    fun `a change fails when the train before leaves no time for the walk`() {
        // there at 17:56, 2 minutes on foot: just enough
        assertNull(failureOf(now(run(rb, departs = 2))))
        val failure = failureOf(now(run(rb, departs = 3)))!!
        assertEquals(3 to FailureKind.MISSED, failure.index to failure.why)
        assertEquals("17:59", clock(failure.ready))
        assertEquals(at("18:11"), failure.wayOn!!.legs.first { it.kind == LegKind.TRANSIT }.start)
        // the next train waits long enough
        assertNull(failureOf(now(run(rb, departs = 3), run(ice, departs = 5))))
    }

    @Test
    fun `the way on is only one that can still be taken`() {
        assertNotNull(failureOf(now(run(rb, departs = 14)))!!.wayOn)
        assertNull(failureOf(now(run(rb, departs = 16)))!!.wayOn)
        assertNotNull(failureOf(now(run(rb, departs = 16), run(next, departs = 5)))!!.wayOn)
        assertNull(failureOf(now(run(rb, departs = 3), run(next, cancelled = true)))!!.wayOn)
    }

    @Test
    fun `a cancelled ride, and a stop that is left out`() {
        val cancelled = now(run(ice, cancelled = true))
        assertTrue(cancelled.cancelled)
        val failure = failureOf(cancelled)!!
        assertEquals(3 to FailureKind.CANCELLED, failure.index to failure.why)
        assertNotNull(failure.wayOn)
        val first = failureOf(now(run(rb, cancelled = true)))!!
        assertEquals(1 to FailureKind.CANCELLED, first.index to first.why)
        assertNull(first.wayOn)
        assertEquals(FailureKind.SKIPPED, failureOf(now(run(ice, to = { it.copy(cancelled = true) })))!!.why)
    }

    @Test
    fun `what changed is said for the rides still to come, and nothing after a change that fails`() {
        fun said(now: String, vararg runs: Pair<String, MotisItinerary>) = changesSince(found, now(*runs), at(now)).map {
            when (it) {
                is TripChange.Departure -> "departure ${clock(it.was)} → ${clock(it.at)}"
                is TripChange.Platform -> "${it.leg.line} ${it.was} → ${it.track}"
                is TripChange.Arrival -> "arrival ${clock(it.was)} → ${clock(it.at)}"
            }
        }
        val moved = run(ice, departs = 4, arrives = 6, from = { it.copy(track = "12", scheduledTrack = "94") })
        assertEquals(listOf("departure 17:58 → 18:02", "ICE 118 1 → 12", "arrival 18:26 → 18:32"), said("17:45", run(rb, departs = 1), moved))
        // on board of the ICE only the arrival counts
        assertEquals(listOf("arrival 18:26 → 18:32"), said("18:05", moved))
        val inTime = run(ice, from = { it.copy(track = "12", scheduledTrack = "94") })
        assertEquals(listOf("departure 17:52 → 17:56"), said("17:45", run(rb, departs = 4), inTime))
    }

    @Test
    fun `asks about the rides not over, and about the way on only when it is needed`() {
        fun ask(trip: TransitItinerary, now: String, known: String = now) = runsToAsk(trip, at(now), at(known))
        assertEquals(listOf(rb.tripId, ice.tripId), ask(found, "17:45"))
        assertEquals(listOf(ice.tripId), ask(found, "18:00"))
        assertEquals(emptyList<String>(), ask(found, "18:30"))
        // last known on the train, looked at again later: it may have got late since
        assertEquals(listOf(rb.tripId, ice.tripId), ask(found, "18:01", "17:55"))
        assertEquals(listOf(ice.tripId), ask(found, "21:00", "17:55"))
        assertEquals(listOf(rb.tripId, ice.tripId, next.tripId), ask(now(run(rb, departs = 5)), "17:45"))
        // seldom for a trip of tomorrow
        assertEquals(listOf(60_000L, 600_000L), listOf(refreshMs(found, at("17:00")), refreshMs(found, at("10:00"))))
    }

    @Test
    fun `what isn't answered stays as it was, with the age it had`() = runTest {
        val first = LiveTrip(found, at("17:40"))
        val runs = mapOf(run(rb, departs = 5), run(ice), run(next))
        val asked = mutableListOf<String>()
        val live = refreshTrip(first, at("17:45"), noBoard) { asked += it; Answer(runs[it]) }
        assertEquals(listOf(rb.tripId, ice.tripId, next.tripId), asked)
        assertEquals(listOf(at("17:45"), at("17:45"), false), listOf(live.at, live.askedAt, live.failed))
        assertEquals(FailureKind.MISSED, failureOf(live.trip)!!.why)
        val down = refreshTrip(live, at("17:46"), noBoard) { null }
        assertEquals(LiveTrip(live.trip, at("17:45"), at("17:46"), failed = true), down)
    }

    // ---- after an import of new timetables the ids are other ones ------------------------------

    private val noBoard: AskBoard = { _, _ -> null }

    /** On the board of the ride's stop; `late`: how many minutes it leaves later, that is when the board has it. */
    private fun row(id: String, at: String, line: String? = ice.displayName, number: String? = ice.tripShortName, headsign: String? = ice.headsign, late: Long? = null) = MotisStopTime(
        tripId = id, mode = ice.mode, headsign = headsign.orEmpty(), displayName = line, tripShortName = number, realTime = late != null,
        place = ice.from.copy(scheduledDeparture = "2026-11-20T$at:00Z", departure = later("2026-11-20T$at:00Z", late ?: 0)),
    )

    /** The ICE's run, moved in the timetable by so many minutes. */
    private fun planned(departs: Long = 0, arrives: Long = departs) = run(
        ice, departs, arrives,
        from = { it.copy(scheduledDeparture = later(ice.scheduledStartTime, departs)) },
        to = { it.copy(scheduledArrival = later(ice.scheduledEndTime, arrives)) },
    ).second

    private val regio = run(rb)
    private val questions = mutableListOf<String>()

    /** Asks a service with these rows on the board (null: it doesn't answer) and these runs. It refuses to list more time than `atMostMin`. */
    private suspend fun refreshed(rows: List<MotisStopTime>?, vararg runs: Pair<String, MotisItinerary>, atMostMin: Long = 60, trip: TransitItinerary = found): LiveTrip {
        questions.clear()
        val known = mapOf(regio, *runs)
        return refreshTrip(
            LiveTrip(trip, at("17:40")), at("17:45"),
            board = { _, query ->
                questions += "stoptimes"
                val until = query.time!! + query.windowS!! * 1000
                if (query.windowS > atMostMin * 60) Answer(null)
                else rows?.let { all -> Answer(parseDepartures(MotisStopTimesResponse(all)).filter { it.expected in query.time..until }) }
            },
        ) { questions += "trip"; Answer(known[it]) }
    }

    private fun LiveTrip.ice() = trip.legs[3]
    private fun LiveTrip.why() = failureOf(trip)?.let { it.index to it.why }
    private val gone = 3 to FailureKind.GONE

    @Test
    fun `a ride whose id is no longer its own is found again on the board of its stop, with the delay it has now`() = runTest {
        val live = refreshed(listOf(row("new", "17:58")), "new" to run(ice, departs = 4).second)
        assertEquals(false, live.failed)
        assertEquals(Run("new", at("17:58"), at("18:24"), "118"), live.ice().run)
        assertEquals("18:02", clock(live.ice().start))
        // the two ids, the board, the train on it
        assertEquals(listOf("trip", "trip", "stoptimes", "trip"), questions)
    }

    @Test
    fun `its id may also be another train's, that one isn't taken for it`() = runTest {
        val rows = listOf(row(ice.tripId!!, "17:59", "ICE", "7"), row("new", "17:58"))
        assertEquals("new", refreshed(rows, ice.tripId to planned(1), "new" to planned()).ice().run!!.id)
    }

    @Test
    fun `a train with a number may leave up to an hour earlier or later in the new timetable`() = runTest {
        val live = refreshed(listOf(row("new", "18:28")), "new" to planned(30, 35))
        val changes = changesSince(found, live.trip, at("17:45"))
        assertEquals(listOf(true, true), listOf(changes[0] is TripChange.Departure, changes[1] is TripChange.Arrival))
        assertEquals(listOf("18:28", "19:01"), listOf(clock(live.ice().start), clock(live.trip.end)))
        assertNull(live.why())
        // so early that the train before gets there too late
        assertEquals(3 to FailureKind.MISSED, refreshed(listOf(row("new", "17:50")), "new" to planned(-8)).why())
    }

    @Test
    fun `the number tells it, whatever a file calls the line`() = runTest {
        val rows = listOf(row("a", "17:58", "ICE 7", "7"), row("new", "17:58", "ICE"))
        assertEquals("new", refreshed(rows, "a" to planned(), "new" to planned()).ice().run!!.id)
        val moved = listOf(row("a", "17:59", number = "7"), row("new", "18:20"))
        assertEquals("new", refreshed(moved, "a" to planned(1), "new" to planned(22)).ice().run!!.id)
    }

    @Test
    fun `it is gone when there is no such train, or one that goes elsewhere`() = runTest {
        assertEquals(gone, refreshed(emptyList()).why())
        assertEquals(gone, refreshed(listOf(row("new", "17:58", "ICE 9", "9")), "new" to planned()).why())
        val elsewhere = run(ice, to = { it.copy(stopId = "x", lat = 48.1) }).second
        val live = refreshed(listOf(row("new", "17:58")), "new" to elsewhere)
        assertEquals(gone to false, live.why() to live.failed)
        // the trains before it are as they were
        assertEquals(false, live.trip.legs[1].gone)
    }

    @Test
    fun `nobody guesses between two trains`() = runTest {
        // (their numbers aren't known)
        fun nameless(id: String, at: String, headsign: String? = ice.headsign) = row(id, at, "ICE 118", "x", headsign)
        val elsewhere = listOf(nameless("a", "17:58", "Emden"), nameless("b", "17:58", "Kiel"))
        assertEquals(gone, refreshed(elsewhere, "a" to planned(), "b" to planned()).why())
        // one goes where ours goes, or gets there when ours does
        val signs = listOf(nameless("a", "17:58", "Emden"), nameless("b", "17:58"))
        assertEquals("b", refreshed(signs, "a" to planned(), "b" to planned()).ice().run!!.id)
        val two = listOf(nameless("a", "17:58"), nameless("b", "17:58"))
        assertEquals("b", refreshed(two, "a" to planned(0, 9), "b" to planned()).ice().run!!.id)
        // and at other times there must be only one
        val moved = listOf(nameless("a", "17:50"), nameless("b", "18:06"))
        assertEquals(gone, refreshed(moved, "a" to planned(-8, 0), "b" to planned(8)).why())
    }

    @Test
    fun `one train listed twice is one train, the one with live times`() = runTest {
        val twice = listOf(row("a", "17:58"), row("b", "17:58", late = 3))
        val ride = refreshed(twice, "a" to planned(), "b" to run(ice, departs = 3).second).ice()
        assertEquals("b" to "18:01", ride.run!!.id to clock(ride.start))
    }

    @Test
    fun `a train with another number is another one, unless it has the very same times`() = runTest {
        assertEquals(gone, refreshed(listOf(row("a", "18:06", "ICE 118", "120")), "a" to planned(8)).why())
        val same = listOf(row("a", "17:58", "ICE 118", "120"))
        assertEquals(gone, refreshed(same, "a" to planned(0, 5)).why())
        assertEquals("a", refreshed(same, "a" to planned()).ice().run!!.id)
    }

    @Test
    fun `a late train is found at the time it leaves now, not taken for the next one`() = runTest {
        val rows = listOf(row("new", "17:58", late = 95), row("next", "18:06", "ICE 118", "x"))
        val ride = refreshed(rows, "new" to run(ice, departs = 95).second, "next" to planned(8)).ice()
        assertEquals("new" to "19:33", ride.run!!.id to clock(ride.start))
    }

    @Test
    fun `a late bus has no number, the one the other way is on time and isn't it`() = runTest {
        val bus = found.copy(legs = found.legs.mapIndexed { i, leg -> if (i == 3) leg.copy(run = leg.run!!.copy(number = null)) else leg })
        val rows = listOf(row("new", "17:58", late = 15), row("back", "17:58", headsign = "Elsewhere"))
        val back = run(ice, to = { rb.from }).second
        val ride = refreshed(rows, "new" to run(ice, departs = 15).second, "back" to back, trip = bus).ice()
        assertEquals("new" to "18:13", ride.run!!.id to clock(ride.start))
    }

    @Test
    fun `a big station's board is asked for in smaller parts`() = runTest {
        val rows = listOf(row("new", "18:28"))
        assertEquals("new", refreshed(rows, "new" to planned(30), atMostMin = 20).ice().run!!.id)
        // it never answers: not known, and not gone
        val live = refreshed(rows, "new" to planned(30), atMostMin = 1)
        assertEquals(true to null, live.failed to live.why())
        assertTrue(questions.size < 8)
    }

    @Test
    fun `without an answer nothing is said to be gone`() = runTest {
        val live = refreshed(null)
        assertEquals(true to null, live.failed to live.why())
        // the train is on the board, but can't be asked for
        assertEquals(true, refreshed(listOf(row("new", "17:58"))).failed)
    }
}

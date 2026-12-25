package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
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
        val live = refreshTrip(first, at("17:45")) { asked += it; runs[it] }
        assertEquals(listOf(rb.tripId, ice.tripId, next.tripId), asked)
        assertEquals(listOf(at("17:45"), at("17:45"), false), listOf(live.at, live.askedAt, live.failed))
        assertEquals(FailureKind.MISSED, failureOf(live.trip)!!.why)
        val down = refreshTrip(live, at("17:46")) { null }
        assertEquals(LiveTrip(live.trip, at("17:45"), at("17:46"), failed = true), down)
    }

    /** RB 48 to a stop, [stayMin] there, then the ICE and its walks: what is between them was a change. */
    private fun withStop(stayMin: Int, missing: Boolean = false): TransitItinerary {
        val legs = plan[0].legs
        val second = if (missing) emptyList() else listOf(legs[2], ice.copy(ifMissed = MotisIfMissed(itinerary = wayOn)), legs[4])
        return parseItinerary(
            plan[0].copy(
                legs = legs.take(2) + second,
                sections = listOf(
                    MotisSection(2, "2026-11-20T17:50:00Z", "2026-11-20T17:54:00Z", stayMin),
                    if (missing) MotisSection(0, rb.endTime, "2026-11-20T19:00:00Z", missing = true)
                    else MotisSection(3, rb.endTime, "2026-11-20T18:26:00Z"),
                ),
            ),
        )
    }

    @Test
    fun `with a stop on the way a delay moves only its own section, if the stay takes it in`() {
        val trip = withRuns(withStop(0), mapOf(run(rb, departs = 0, arrives = 1), run(ice)))
        // one leaves the stop a minute later, and its train goes as planned
        assertEquals(listOf("17:50", "17:52", "17:55", "17:58", "18:24"), trip.legs.map { clock(it.start) })
        assertEquals(listOf("17:50-17:55", "17:55-18:26"), trip.sections!!.map { "${clock(it.start)}-${clock(it.end)}" })
        assertNull(failureOf(trip))
    }

    @Test
    fun `the stay belongs to the time one needs to catch the ride after it`() {
        assertNull(failureOf(withRuns(withStop(2), mapOf(run(rb)))))
        val late = failureOf(withRuns(withStop(2), mapOf(run(rb, departs = 0, arrives = 1))))!!
        assertEquals(3 to FailureKind.MISSED, late.index to late.why)
        assertEquals("17:59", clock(late.ready))
        // a way that is missing at the end has no ride to miss
        assertNull(failureOf(withStop(2, missing = true)))
    }
}

package org.openwebmap.app.nav

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.Chances
import org.openwebmap.app.core.api.ChancesToAsk
import org.openwebmap.app.core.api.FollowAnswer
import org.openwebmap.app.core.api.FollowedTrip
import org.openwebmap.app.core.api.LegKind
import org.openwebmap.app.core.api.RideIds
import org.openwebmap.app.core.api.Said
import org.openwebmap.app.core.api.TransitException
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.TransitPlan
import org.openwebmap.app.core.api.TransitStop
import org.openwebmap.app.core.api.TripChances
import org.openwebmap.app.core.geo.LngLat

@OptIn(ExperimentalCoroutinesApi::class)
class TripFollowerTest {
    private val min = 60_000L

    private fun trip(id: String, from: Long, to: Long): TransitItinerary {
        val stop = TransitStop("A", LngLat(7.0, 51.0))
        val ride = TransitLeg(LegKind.TRANSIT, stop, stop, from * min, to * min, realTime = false, durationS = 0.0, shape = emptyList(), line = id, ride = RideIds(id, "A", "", "A", ""))
        return TransitItinerary(id, from * min, to * min, 0.0, 0, listOf(ride), realTime = false, cancelled = false)
    }

    private val asked = mutableListOf<FollowedTrip>()
    private var down = false
    private var otherServer = false
    private var late = 0L
    private var busy = false
    private var cancelled = false
    private var suggested: String? = null
    private var rated = 0

    /** The chances take this long. */
    private var ratingMs = 0L

    private fun TestScope.follower() = TripFollower(
        this,
        object : TripQuestions {
            override suspend fun follow(trip: FollowedTrip): FollowAnswer {
                asked += trip
                if (down) throw TransitException("down")
                if (otherServer) throw kotlinx.coroutines.CancellationException("another server")
                val legs = trip.trip.legs.map { it.copy(start = it.start + late * min, end = it.end + late * min, cancelled = cancelled) }
                val plan = TransitPlan(listOf(trip.trip, trip("other", 100, 200)), chances = ChancesToAsk("c", emptyList()))
                return FollowAnswer(legs, plan, own = trip.said == null, at = testScheduler.currentTime, said = trip.said)
            }

            override suspend fun withChances(trip: FollowedTrip, answer: FollowAnswer): FollowAnswer {
                rated++
                delay(ratingMs)
                return if (busy) answer else answer.copy(known = mapOf((suggested ?: trip.trip.id) to TripChances(Chances(1, sure = 2), true)))
            }
        },
    ) { testScheduler.currentTime }

    @Test
    fun `asks again at once when the train was to leave while a question was under way`() = runTest {
        val follower = follower()
        ratingMs = 5_000
        val own = trip("own", 0, 100)
        follower.start(own.copy(legs = own.legs.map { it.copy(start = 2_000) }), "fromPlace=1&toPlace=2", "server")
        advanceTimeBy(5_500)
        assertEquals(1, asked.size)
        advanceTimeBy(1_000)
        assertEquals(2, asked.size)
        // (and then no more than usual)
        advanceTimeBy(30_000)
        assertEquals(2, asked.size)
    }

    @Test
    fun `asks often near a change and seldom between, until half an hour after the end`() = runTest {
        val follower = follower()
        follower.start(trip("own", 5, 100), "fromPlace=1&toPlace=2", "server")
        runCurrent()
        assertEquals(2L, follower.state.value?.answer?.ownChances?.sure)
        advanceTimeBy(5 * min + 1)
        assertEquals(6, asked.size)
        advanceTimeBy(25 * min)
        val before = asked.size
        advanceTimeBy(30 * min)
        assertEquals(before + 10, asked.size)
        advanceTimeBy(70 * min)
        assertNotNull(follower.state.value)
        advanceTimeBy(5 * min)
        assertNull(follower.state.value)
    }

    @Test
    fun `works the chances out again only for something else or after a while, and keeps them when there are none`() = runTest {
        val follower = follower()
        follower.start(trip("own", 15, 100), "", "server")
        advanceTimeBy(4 * min + 1)
        assertEquals(5 to 1, asked.size to rated)
        busy = true
        late = 1
        advanceTimeBy(min)
        assertEquals(6 to 2, asked.size to rated)
        assertEquals(2L, follower.state.value?.answer?.ownChances?.sure)
        // (they are about other times: asked for again)
        advanceTimeBy(min)
        assertEquals(7 to 3, asked.size to rated)
        follower.stop()
    }

    @Test
    fun `new times are shown at once, and another way only when it is known which one`() = runTest {
        val follower = follower()
        follower.start(trip("own", 15, 100), "", "server")
        advanceTimeBy(min / 2)
        late = 3
        ratingMs = 5_000
        advanceTimeBy(min / 2 + 1)
        val now = follower.state.value!!
        // with what was known of the ways before
        assertEquals(18 * min, now.shown.legs.single().start)
        assertEquals(2L, now.answer?.ownChances?.sure)
        assertEquals(false, now.answer?.pending)
        // something else is wrong: the next best way must not show for a moment
        follower.say(Said(0, aboard = false))
        runCurrent()
        val waiting = follower.state.value?.answer!!
        assertEquals(listOf(true, false, null), listOf(waiting.pending, waiting.none, waiting.otherWay(needed = true, testScheduler.currentTime)))
        advanceTimeBy(5_001)
        assertEquals("own", follower.state.value?.answer?.otherWay(needed = true, testScheduler.currentTime)?.id)
        follower.stop()
    }

    @Test
    fun `a way out is none any more when their own trip works again`() = runTest {
        val follower = follower()
        fun way() = follower.state.value!!.at(testScheduler.currentTime).way?.id
        suggested = "other"
        cancelled = true
        follower.start(trip("own", 15, 100), "", "server")
        runCurrent()
        assertEquals("other", way())
        // (and the chances can't be had: nobody knows that the other way is better)
        cancelled = false
        busy = true
        advanceTimeBy(min + 1)
        assertNull(way())
        // what is better while their trip works stays, also without them
        busy = false
        advanceTimeBy(min)
        assertEquals("other", way())
        busy = true
        late = 1
        advanceTimeBy(min)
        assertEquals("other", way())
        follower.stop()
    }

    @Test
    fun `who waits for a train that is only late goes by the clock again`() = runTest {
        val follower = follower()
        follower.start(trip("own", 0, 100), "", "server")
        advanceTimeBy(min + 1)
        follower.say(Said(0, aboard = false))
        runCurrent()
        assertEquals(Said(0, aboard = false), follower.state.value?.said)
        late = 10
        advanceTimeBy(min + 1)
        assertNull(follower.state.value?.said)
        assertNull(follower.state.value?.at(testScheduler.currentTime)?.lost)
        follower.stop()
    }

    @Test
    fun `keeps the last times without a connection, and goes on another way from where that starts`() = runTest {
        val follower = follower()
        follower.start(trip("own", 5, 100), "fromPlace=1&toPlace=2", "server")
        runCurrent()
        down = true
        advanceTimeBy(min + 1)
        val state = follower.state.value!!
        assertTrue(state.failed && state.answer != null)
        down = false
        otherServer = true
        advanceTimeBy(min)
        assertTrue(follower.state.value!!.failed)
        otherServer = false
        advanceTimeBy(min)
        assertTrue(!follower.state.value!!.failed)
        follower.say(Said(0, aboard = false))
        runCurrent()
        assertEquals(Said(0, aboard = false), asked.last().said)
        follower.take(trip("other", 100, 200))
        runCurrent()
        assertEquals("fromPlace=51.0%2C7.0&toPlace=2", asked.last().query)
        assertNull(asked.last().said)
        follower.stop()
        assertNull(follower.state.value)
    }
}

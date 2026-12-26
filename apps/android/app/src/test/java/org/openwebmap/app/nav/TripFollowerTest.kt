package org.openwebmap.app.nav

import kotlinx.coroutines.ExperimentalCoroutinesApi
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
import org.openwebmap.app.core.api.FollowAnswer
import org.openwebmap.app.core.api.FollowedTrip
import org.openwebmap.app.core.api.LegKind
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
        val ride = TransitLeg(LegKind.TRANSIT, stop, stop, from * min, to * min, realTime = false, durationS = 0.0, shape = emptyList(), line = id)
        return TransitItinerary(id, from * min, to * min, 0.0, 0, listOf(ride), realTime = false, cancelled = false)
    }

    private val asked = mutableListOf<FollowedTrip>()
    private var down = false
    private var otherServer = false

    private fun TestScope.follower() = TripFollower(
        this,
        object : TripQuestions {
            override suspend fun follow(trip: FollowedTrip): FollowAnswer {
                asked += trip
                if (down) throw TransitException("down")
                if (otherServer) throw kotlinx.coroutines.CancellationException("another server")
                return FollowAnswer(trip.trip.legs, TransitPlan(listOf(trip.trip, trip("other", 100, 200))), own = trip.said == null, at = testScheduler.currentTime)
            }

            override suspend fun withChances(trip: FollowedTrip, answer: FollowAnswer) =
                answer.copy(known = mapOf(trip.trip.id to TripChances(Chances(1, sure = 2), true)))
        },
    ) { testScheduler.currentTime }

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

package org.openwebmap.app.core.timeline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RecordingPolicyTest {
    private fun RecordingPolicy.feed(points: List<TimelinePoint>): List<TimelinePoint> = points.filter(::onPosition)

    @Test
    fun `GPS while moving, rare low-power positions once the phone stays put`() {
        val policy = RecordingPolicy()
        assertEquals(LocationAsk(10_000, precise = true, maxDelayMs = 60_000), policy.ask)
        val day = Day(HOME).move(0.0, 1.4, 10)
        policy.feed(day.points)
        assertEquals(Pace.MOVING, policy.pace)
        // standing still (positions every 10 s, a few metres of wobble): still after about 4 min
        val still = Day(day.at, day.t).stay(3, everyS = 10, wobbleM = 5.0)
        policy.feed(still.points)
        assertEquals(Pace.MOVING, policy.pace)
        policy.feed(Day(day.at, still.t).stay(2, everyS = 10, wobbleM = 5.0).points)
        assertEquals(Pace.STILL, policy.pace)
        assertEquals(LocationAsk(180_000, precise = false, maxDelayMs = 0), policy.ask)
    }

    @Test
    fun `leaving the place wakes the recording, by position or by the motion sensor`() {
        val policy = RecordingPolicy()
        val day = Day(HOME).stay(6, everyS = 10, wobbleM = 5.0)
        policy.feed(day.points)
        assertEquals(Pace.STILL, policy.pace)
        // Wi-Fi wobble indoors (60 m off, 40 m error) is no departure
        policy.onPosition(TimelinePoint(day.t + 180_000, offset(HOME, 60.0, 0.0), accuracyM = 40.0))
        assertEquals(Pace.STILL, policy.pace)
        // nor is a far position that is that imprecise
        policy.onPosition(TimelinePoint(day.t + 360_000, offset(HOME, 300.0, 0.0), accuracyM = 200.0))
        assertEquals(Pace.STILL, policy.pace)
        policy.onPosition(TimelinePoint(day.t + 540_000, offset(HOME, 300.0, 0.0), accuracyM = 30.0))
        assertEquals(Pace.MOVING, policy.pace)

        val other = RecordingPolicy()
        other.feed(Day(HOME).stay(6, everyS = 10, wobbleM = 5.0).points)
        assertEquals(Pace.STILL, other.pace)
        other.onMotion()
        assertEquals(Pace.MOVING, other.pace)
        // the motion sensor while moving changes nothing
        other.onMotion()
        assertEquals(Pace.MOVING, other.pace)
    }

    @Test
    fun `no position while moving lets GPS rest, the next one from elsewhere wakes it`() {
        // indoors on a phone without network location: the motion sensor woke the recording,
        // GPS finds nothing
        val policy = RecordingPolicy()
        val day = Day(HOME).stay(6, everyS = 10, wobbleM = 5.0)
        policy.feed(day.points)
        policy.onMotion()
        assertEquals(Pace.MOVING, policy.pace)
        policy.onNoFix()
        assertEquals(Pace.STILL, policy.pace)
        assertEquals(LocationAsk(180_000, precise = false, maxDelayMs = 0), policy.ask)
        policy.onPosition(TimelinePoint(day.t + 600_000, offset(HOME, 500.0, 0.0), accuracyM = 20.0))
        assertEquals(Pace.MOVING, policy.pace)

        // no position at all since the start: still at the first one that comes
        val blind = RecordingPolicy()
        blind.onNoFix()
        assertEquals(Pace.STILL, blind.pace)
        blind.onPosition(TimelinePoint(0, HOME, accuracyM = 30.0))
        assertEquals(Pace.STILL, blind.pace)
        assertEquals(HOME, blind.stillAt)
    }

    @Test
    fun `without a motion sensor the rare positions while still are GPS ones`() {
        val policy = RecordingPolicy(hasMotionSensor = false)
        policy.feed(Day(HOME).stay(6, everyS = 10, wobbleM = 5.0).points)
        assertEquals(Pace.STILL, policy.pace)
        assertTrue(policy.ask.precise)
    }

    @Test
    fun `what is kept - no duplicates, nothing out of order, nothing that imprecise`() {
        val policy = RecordingPolicy()
        val t = Day.T0
        assertTrue(policy.onPosition(TimelinePoint(t, HOME, 10.0)))
        // the same position again a few seconds later (GPS and the passive provider): dropped
        assertFalse(policy.onPosition(TimelinePoint(t + 5_000, offset(HOME, 2.0, 0.0), 10.0)))
        // older than the last kept (a late batch): dropped
        assertFalse(policy.onPosition(TimelinePoint(t - 1_000, offset(HOME, 50.0, 0.0), 10.0)))
        // cell towers only: dropped
        assertFalse(policy.onPosition(TimelinePoint(t + 20_000, offset(HOME, 900.0, 0.0), 2_000.0)))
        // moved: kept
        assertTrue(policy.onPosition(TimelinePoint(t + 10_000, offset(HOME, 14.0, 0.0), 10.0)))
        // standing: one a minute is still kept, so a stay has its positions
        assertTrue(policy.onPosition(TimelinePoint(t + 75_000, offset(HOME, 15.0, 0.0), 10.0)))
    }

    @Test
    fun `a day recorded by the policy still segments into its visits and trips`() {
        val policy = RecordingPolicy()
        val day = Day(HOME).stay(30, everyS = 10).move(90.0, 1.4, 15).stay(30, everyS = 10)
        // the platform delivers a position as often as the policy asks for one; leaving the
        // place shows in the first position after it (or the motion sensor, not simulated here)
        val kept = ArrayList<TimelinePoint>()
        var last = Long.MIN_VALUE / 2
        for (p in day.points) {
            if (p.timeMs - last < policy.ask.intervalMs) continue
            last = p.timeMs
            if (policy.onPosition(p)) kept += p
        }
        assertTrue("kept ${kept.size} of ${day.points.size}", kept.size < day.points.size / 3)
        assertEquals(listOf("Visit", "Trip", "Visit"), segment(kept).map { it::class.simpleName })
    }
}

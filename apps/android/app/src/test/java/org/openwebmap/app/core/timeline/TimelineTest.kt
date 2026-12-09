package org.openwebmap.app.core.timeline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import kotlin.math.cos
import kotlin.math.sin

/** Builds a recorded day: stays (with the wobble of real fixes), trips at a speed, times without positions. */
internal class Day(start: LngLat, var t: Long = T0) {
    var at = start
    val points = ArrayList<TimelinePoint>()
    private var n = 0

    /** At one place for `minutes`, a position every `everyS` seconds that wobbles by up to `wobbleM`. */
    fun stay(minutes: Int, everyS: Int = 120, wobbleM: Double = 15.0, accuracyM: Double = 20.0): Day {
        val end = t + minutes * 60_000L
        while (t < end) {
            n++
            points += TimelinePoint(t, offset(at, wobbleM * sin(n * 1.7), wobbleM * cos(n * 2.3)), accuracyM)
            t += everyS * 1000L
        }
        return this
    }

    /** Moves `bearing` (degrees) at `speedMps` for `minutes`, a position every `everyS` seconds. */
    fun move(bearing: Double, speedMps: Double, minutes: Int, everyS: Int = 10, accuracyM: Double = 8.0): Day {
        val end = t + minutes * 60_000L
        val step = speedMps * everyS
        val rad = Math.toRadians(bearing)
        while (t < end) {
            at = offset(at, step * cos(rad), step * sin(rad))
            t += everyS * 1000L
            points += TimelinePoint(t, at, accuracyM, speedMps)
        }
        return this
    }

    /** Nothing recorded for `minutes` (recording off, phone off); the phone may have moved meanwhile. */
    fun off(minutes: Int, to: LngLat = at): Day {
        t += minutes * 60_000L
        at = to
        return this
    }

    fun fix(p: LngLat, accuracyM: Double = 20.0, afterS: Int = 120): Day {
        t += afterS * 1000L
        points += TimelinePoint(t, p, accuracyM)
        return this
    }

    companion object {
        /** 2026-12-07 00:00 UTC. */
        const val T0 = 1_796_601_600_000L
    }
}

/** `north`/`east` metres from a point. */
internal fun offset(p: LngLat, north: Double, east: Double) =
    LngLat(p.lon + east / (111_320.0 * cos(Math.toRadians(p.lat))), p.lat + north / 111_320.0)

internal val HOME = LngLat(9.0565, 48.5216)

class TimelineTest {
    private fun kinds(s: List<Segment>) = s.map { it::class.simpleName }

    @Test
    fun `a usual day is home, a walk, work, a drive and home again`() {
        val day = Day(HOME, Day.T0 + 7 * 3_600_000L)
            .stay(60)
            .move(bearing = 45.0, speedMps = 1.4, minutes = 15)
        val work = day.at
        day.stay(8 * 60)
            .move(bearing = 225.0, speedMps = 14.0, minutes = 20)
            .stay(90)
        val s = segment(day.points)
        assertEquals(listOf("Visit", "Trip", "Visit", "Trip", "Visit"), kinds(s))
        val (home, walk, office, drive) = s
        home as Visit; walk as Trip; office as Visit; drive as Trip
        assertTrue(distanceM(home.center, HOME) < 15)
        assertTrue(distanceM(office.center, work) < 15)
        assertEquals(TripMode.WALK, walk.mode)
        assertEquals(TripMode.VEHICLE, drive.mode)
        // 15 min at 1.4 m/s: about 1.26 km
        assertEquals(1260.0, walk.distanceM, 100.0)
        // the trip ends where the next visit begins: nothing in between, nothing twice
        assertEquals(walk.endMs, office.startMs)
        assertEquals(home.endMs, walk.startMs)
        assertEquals(8 * 3_600_000.0, office.durationMs.toDouble(), 5 * 60_000.0)
    }

    @Test
    fun `a fix that jumps away indoors does not split the visit`() {
        val day = Day(HOME).stay(60).fix(offset(HOME, 400.0, 0.0), accuracyM = 60.0).stay(60)
        val s = segment(day.points)
        assertEquals(listOf("Visit"), kinds(s))
        assertEquals(2 * 3_600_000.0, s.single().durationMs.toDouble(), 5 * 60_000.0)
    }

    @Test
    fun `positions too imprecise to place anyone are left out`() {
        val day = Day(HOME).stay(60)
        day.fix(offset(HOME, 3_000.0, 0.0), accuracyM = 1_500.0).stay(60)
        assertEquals(listOf("Visit"), kinds(segment(day.points)))
    }

    @Test
    fun `the phone off for the night at home is one visit`() {
        val day = Day(HOME).stay(30).off(8 * 60).stay(30)
        val s = segment(day.points)
        assertEquals(listOf("Visit"), kinds(s))
        assertTrue(s.single().durationMs > 8 * 3_600_000L)
    }

    @Test
    fun `recording off on the way is a gap, not a straight trip`() {
        val elsewhere = offset(HOME, 40_000.0, 0.0)
        val day = Day(HOME).stay(30).move(0.0, 15.0, 5).off(60, to = elsewhere).move(0.0, 15.0, 5).stay(30)
        val s = segment(day.points)
        assertEquals(listOf("Visit", "Trip", "Gap", "Trip", "Visit"), kinds(s))
        val gap = s[2] as Gap
        assertEquals(60 * 60_000.0, gap.durationMs.toDouble(), 20_000.0)
    }

    @Test
    fun `a short stop at a traffic light is no visit`() {
        val day = Day(HOME).stay(20).move(90.0, 12.0, 10).stay(2, everyS = 10, wobbleM = 3.0).move(90.0, 12.0, 10).stay(20)
        assertEquals(listOf("Visit", "Trip", "Visit"), kinds(segment(day.points)))
    }

    @Test
    fun `no positions, no timeline - moving all the time, one trip`() {
        assertEquals(emptyList<Segment>(), segment(emptyList()))
        val s = segment(Day(HOME).move(0.0, 4.0, 30).points)
        assertEquals(listOf("Trip"), kinds(s))
        assertEquals(TripMode.BIKE, (s.single() as Trip).mode)
    }

    @Test
    fun `points in any order give the same timeline`() {
        val day = Day(HOME).stay(30).move(0.0, 1.4, 10).stay(30)
        assertEquals(segment(day.points), segment(day.points.shuffled(java.util.Random(4))))
    }

    @Test
    fun `modes from speeds`() {
        fun mode(speed: Double, sprint: Double? = null): TripMode {
            val d = Day(HOME).move(0.0, speed, 10)
            if (sprint != null) d.move(0.0, sprint, 1)
            return guessMode(d.points)
        }
        assertEquals(TripMode.WALK, mode(1.3))
        // running for the bus a moment: still a walk
        assertEquals(TripMode.WALK, mode(1.3, sprint = 3.5))
        assertEquals(TripMode.BIKE, mode(5.0))
        assertEquals(TripMode.VEHICLE, mode(25.0))
        // a high-speed train at 300 km/h is no flight
        assertEquals(TripMode.VEHICLE, mode(83.0))
        assertEquals(TripMode.PLANE, mode(200.0))
        assertEquals(TripMode.UNKNOWN, guessMode(listOf(TimelinePoint(0, HOME))))
        // the recording woke 6 min after leaving (no motion sensor): one long jump, then the
        // wobble at the place reached, whose speeds are a walker's; the way itself is unknown
        val late = Day(HOME).fix(HOME, afterS = 0).fix(offset(HOME, 0.0, 2_400.0), accuracyM = 5.0, afterS = 366)
        late.stay(3, everyS = 10, wobbleM = 8.0)
        assertEquals(TripMode.UNKNOWN, guessMode(late.points))
    }

    @Test
    fun `a night at home is cut at midnight`() {
        val midnight = Day.T0 + 24 * 3_600_000L
        val day = Day(HOME, midnight - 3 * 3_600_000L).stay(6 * 60)
        val clipped = clip(segment(day.points), midnight, midnight + 24 * 3_600_000L)
        val visit = clipped.single() as Visit
        assertEquals(midnight, visit.startMs)
        assertEquals(midnight + 3 * 3_600_000.0, visit.endMs.toDouble(), 3 * 60_000.0)
    }

    @Test
    fun `a trip across midnight is cut at the edge`() {
        val midnight = Day.T0 + 24 * 3_600_000L
        val day = Day(HOME, midnight - 20 * 60_000L).stay(10).move(0.0, 15.0, 20).stay(10)
        val trip = clip(segment(day.points), midnight, midnight + 24 * 3_600_000L).filterIsInstance<Trip>().single()
        assertEquals(midnight, trip.startMs)
        // it begins where the phone was at midnight, no position of the day before
        assertEquals(midnight, trip.points.first().timeMs)
        // half of 20 min at 15 m/s
        assertEquals(9_000.0, trip.distanceM, 500.0)
    }

    @Test
    fun `the day before ends the same trip at midnight`() {
        val midnight = Day.T0 + 24 * 3_600_000L
        val day = Day(HOME, midnight - 20 * 60_000L).stay(10).move(0.0, 15.0, 20).stay(10)
        val trip = clip(segment(day.points), Day.T0, midnight).filterIsInstance<Trip>().single()
        assertEquals(midnight, trip.endMs)
        assertEquals(midnight, trip.points.last().timeMs)
        // the other half
        assertEquals(9_000.0, trip.distanceM, 500.0)
    }

    @Test
    fun `the day adds up`() {
        val day = Day(HOME).stay(30).move(0.0, 1.4, 10).stay(30).move(180.0, 14.0, 10).stay(30)
        val summary = summarize(segment(day.points))
        assertEquals(3, summary.visits)
        assertEquals(840.0, summary.distanceM.getValue(TripMode.WALK), 100.0)
        assertEquals(8_400.0, summary.distanceM.getValue(TripMode.VEHICLE), 300.0)
        // a trip begins at the last position of the place left: up to one still interval (2 min here) early
        assertEquals(20 * 60_000.0, summary.movingMs.toDouble(), 2 * 2 * 60_000.0)
    }
}

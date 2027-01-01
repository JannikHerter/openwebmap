package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode

/** Ports apps/web/src/nav/progress.test.ts. */
class ProgressTest {
    private fun at(lon: Double, name: String = "p$lon") = Place(id = name, name = name, lngLat = LngLat(lon, 52.0))

    // a straight route east along 52° N, about 685 m per 0.01°
    private val shape = List(11) { LngLat(13 + it * 0.01, 52.0) }

    @Test
    fun `counts the stops behind the position`() {
        val trip = listOf(at(13.0), at(13.02, "via1"), at(13.08, "via2"), at(13.1))
        assertEquals(listOf(1), passedStops(shape, trip, 2000.0))
        assertEquals(emptyList<Int>(), passedStops(shape, trip, 100.0))
    }

    @Test
    fun `counts a stop as reached from 40 m before it`() {
        val trip = listOf(at(13.0), at(13.02, "via"), at(13.1))
        // the stop is 1369 m along the route
        assertEquals(emptyList<Int>(), passedStops(shape, trip, 1320.0))
        assertEquals(listOf(1), passedStops(shape, trip, 1335.0))
    }

    @Test
    fun `a stop visited twice is passed once at each visit`() {
        // east to C and back the same road: A, B, C, B again, D
        val outAndBack = List(7) { LngLat(13 + it * 0.01, 52.0) } + List(6) { LngLat(13.05 - it * 0.01, 52.0) }
        val trip = listOf(at(13.0, "A"), at(13.03, "B"), at(13.06, "C"), at(13.03, "B"), at(13.0, "D"))
        // just after the first visit of B: only that one, and a reroute keeps C, B, D
        assertEquals(listOf(1), passedStops(outAndBack, trip, 2_300.0))
        assertEquals(listOf("here", "C", "B", "D"), rerouteWaypoints(at(13.035, "here"), outAndBack, trip, 2_300.0).map { it.name })
        assertEquals(listOf(1, 2), passedStops(outAndBack, trip, 4_300.0))
        assertEquals(listOf(1, 2, 3), passedStops(outAndBack, trip, 6_400.0))
    }

    @Test
    fun `a stop visited twice a few metres apart is placed by the router's legs`() {
        // B 100 m from A, C 20 m further, back past B to D 10 m beyond it: by where the
        // stops lie on the line alone, the second B can't be told from the first
        val m = 1 / 68_500.0 // about 1 m in degrees of longitude here
        val line = listOf(LngLat(13.0, 52.0), LngLat(13.0 + 100 * m, 52.0), LngLat(13.0 + 120 * m, 52.0), LngLat(13.0 + 100 * m, 52.0), LngLat(13.0 + 90 * m, 52.0))
        fun arrive(stop: Int, at: Int) = Maneuver(type = 4, instruction = "", lengthM = 0.0, timeS = 0.0, beginShapeIndex = at, endShapeIndex = at, stop = stop)
        val legs = Route(
            id = "r", mode = TravelMode.CAR, shape = line,
            maneuvers = listOf(arrive(1, 1), arrive(2, 2), arrive(3, 3), Maneuver(type = 4, instruction = "", lengthM = 0.0, timeS = 0.0, beginShapeIndex = 4, endShapeIndex = 4)),
            lengthM = 150.0, timeS = 30.0,
        )
        val trip = listOf(at(13.0, "A"), at(13.0 + 100 * m, "B"), at(13.0 + 120 * m, "C"), at(13.0 + 100 * m, "B"), at(13.0 + 90 * m, "D"))
        // the first B is 100 m along, C 120 m, the second B 140 m: before C, it is still ahead
        // 40 m before the first B: reached (told, and left out of a reroute)
        assertEquals(listOf(1), passedStops(legs, trip, 60.0))
        assertEquals(listOf("here", "C", "B", "D"), rerouteWaypoints(at(13.0 + 60 * m, "here"), legs, trip, 60.0).map { it.name })
        // at the first B: C and the second B, 20 and 40 m on, are still ahead
        assertEquals(listOf(1), passedStops(legs, trip, 100.0))
        assertEquals(listOf("here", "C", "B", "D"), rerouteWaypoints(at(13.0 + 100 * m, "here"), legs, trip, 100.0).map { it.name })
        assertEquals(listOf(1, 2, 3), passedStops(legs, trip, 140.0))
        // a route of other stops (after a reroute): by the line, as before
        assertEquals(passedStops(line, trip, 60.0), passedStops(legs.copy(maneuvers = emptyList()), trip, 60.0))
    }

    @Test
    fun `a stop told as reached is left out of a reroute`() {
        // 30 m short of the stop (its car park's entrance): reached, and not driven back to
        val trip = listOf(at(13.0), at(13.02, "via"), at(13.1, "goal"))
        val stopAt = 1369.0
        assertEquals(listOf(1), passedStops(shape, trip, stopAt - 30))
        assertEquals(listOf("here", "goal"), rerouteWaypoints(at(13.019, "here"), shape, trip, stopAt - 30).map { it.name })
        // 60 m short: still ahead
        assertEquals(listOf("here", "via", "goal"), rerouteWaypoints(at(13.019, "here"), shape, trip, stopAt - 60).map { it.name })
    }

    @Test
    fun `stops are reached in order, on the route or close to them`() {
        val m = 1 / 68_500.0
        val line = List(11) { LngLat(13 + it * 0.01, 52.0) }
        val route = Route(id = "r", mode = TravelMode.CAR, shape = line, maneuvers = emptyList(), lengthM = 6850.0, timeS = 600.0)
        val trip = listOf(at(13.0, "A"), at(13.02, "B"), at(13.025, "C"), at(13.1, "D"))
        // on the route up to 30 m before B: B (reached from 40 m before it)
        assertEquals(1, stopsReached(route, trip, 0, 1369.0 - 30, null))
        // beside the route (a car park) 30 m from B: B, but not C 340 m on
        assertEquals(1, stopsReached(route, trip, 0, null, LngLat(13.02, 52.0 + 30 / 110_540.0)))
        // 300 m beside the route level with C: nothing (a road beside it)
        assertEquals(0, stopsReached(route, trip, 0, null, LngLat(13.025, 52.0 + 300 / 110_540.0)))
        // C is only reached after B: close to C with B not reached is not C
        assertEquals(0, stopsReached(route, listOf(at(13.0, "A"), at(13.08, "B"), at(13.02, "C"), at(13.1, "D")), 0, null, LngLat(13.02, 52.0)))
        // reached stays reached
        assertEquals(1, stopsReached(route, trip, 1, 100.0, null))
        assertEquals(listOf("here", "C", "D"), tripFrom(at(13.03, "here"), trip, 1).map { it.name })
        // on the route 500 m before B, on a stretch 30 m beside it (the other carriageway,
        // before the turning loop back): not B
        assertEquals(0, stopsReached(route, trip, 0, 1369.0 - 500, LngLat(13.02, 52.0 + 30 / 110_540.0)))
        // … also while a new route is asked (no progress counted then): on a stretch of the
        // route 500 m before B, close to it, is not B
        assertEquals(0, stopsReached(route, trip, 0, null, LngLat(13.02, 52.0 + 30 / 110_540.0), onRouteM = 1369.0 - 500))
        // … from 100 m before it along the route: B
        assertEquals(1, stopsReached(route, trip, 0, 1369.0 - 100, LngLat(13.02, 52.0 + 30 / 110_540.0)))
        // after a reroute the trip starts where the car was: the first stop's radius is the full 40 m
        val fromHere = listOf(Place(id = "here", name = "here", lngLat = LngLat(13.02 - 50 * m, 52.0)), at(13.02, "B"), at(13.1, "D"))
        assertEquals(1, stopsReached(route, fromHere, 0, null, LngLat(13.02 + 30 * m, 52.0), fromHere = true))
        // … but on the planned trip a shop 35 m from its start is not reached before the car moves
        val shop = listOf(at(13.0, "A"), at(13.0 + 35 * m, "shop"), at(13.1, "D"))
        assertEquals(0, stopsReached(route, shop, 0, 0.0, LngLat(13.0, 52.0)))
        // the furthest stop behind a point, for rejoining
        assertEquals(1, lastStopBehind(route, trip, 1400.0))
        assertEquals(0, lastStopBehind(route, trip, 1300.0))
        // two stops 20 m apart: one after the other, not together
        val close = listOf(at(13.0, "A"), at(13.0 + 100 * m, "B"), at(13.0 + 120 * m, "C"), at(13.1, "D"))
        assertEquals(1, stopsReached(route, close, 0, null, LngLat(13.0 + 100 * m, 52.0)))
    }

    @Test
    fun `never counts the start or the destination as a stop`() {
        assertEquals(emptyList<Int>(), passedStops(shape, listOf(at(13.0), at(13.1)), 99_999.0))
    }

    @Test
    fun `drops the stops already passed and keeps the destination`() {
        val trip = listOf(at(13.0), at(13.02, "via1"), at(13.08, "via2"), at(13.1, "goal"))
        val here = at(13.03, "here")
        assertEquals(listOf("here", "via2", "goal"), rerouteWaypoints(here, shape, trip, 2100.0).map { it.name })
    }

    @Test
    fun `keeps every stop that is still ahead`() {
        val trip = listOf(at(13.0), at(13.02, "via1"), at(13.08, "via2"), at(13.1, "goal"))
        val here = at(13.001, "here")
        assertEquals(listOf("here", "via1", "via2", "goal"), rerouteWaypoints(here, shape, trip, 70.0).map { it.name })
    }

    @Test
    fun `reroutes a trip without stops from here to the destination`() {
        val here = at(13.03, "here")
        assertEquals(
            listOf("here", "goal"),
            rerouteWaypoints(here, shape, listOf(at(13.0), at(13.1, "goal")), 2100.0).map { it.name },
        )
    }

    // out and back on the same street: the way back runs 10 m north of the way out
    // (~686 m per 0.01° of longitude here; the turn is at ~1372 m)
    private val outAndBack = listOf(
        LngLat(13.0, 52.0),
        LngLat(13.01, 52.0),
        LngLat(13.02, 52.0),
        LngLat(13.02, 52.0001),
        LngLat(13.01, 52.0001),
        LngLat(13.0, 52.0001),
    )

    @Test
    fun `stays on the way back, though the way out is closer`() {
        val snap = snapAhead(outAndBack, LngLat(13.0105, 52.00004), 1500.0, 50.0)!!
        assertEquals(3, snap.index)
        // the same spot as the web app's snapAhead
        assertEquals(6.6717, snap.distanceM, 0.0001)
        assertEquals(2030.6446, snap.alongM, 0.0001)
    }

    @Test
    fun `stays on the way out, though the way back is closer`() {
        assertEquals(1, snapAhead(outAndBack, LngLat(13.0105, 52.00007), 700.0, 50.0)?.index)
    }

    @Test
    fun `after turning round at a stop on the same road, the way back is followed`() {
        // to a stop at the end of a road and back the same way (Valhalla's line both ways)
        val turn = listOf(LngLat(13.0, 52.0), LngLat(13.01, 52.0), LngLat(13.0, 52.0))
        var last: Double? = null
        val fixes = (0..10).map { LngLat(13.0 + it * 0.001, 52.0) } + (9 downTo 0).map { LngLat(13.0 + it * 0.001, 52.0) }
        // (the stop at the turn)
        val stop = listOf(cumulative(turn)[1])
        for (p in fixes) last = snapAhead(turn, p, last, 50.0, turnsAlongM = stop)!!.alongM
        // at the end of the way back, not at its start
        assertEquals(cumulative(turn).last(), last!!, 1.0)
    }

    @Test
    fun `turning round just past the first of two stops on one road does not pass the second`() {
        // out past a stop at 200 m to one at 260 m, and back; turned round at 218 m
        val turn = listOf(LngLat(13.0, 52.0), LngLat(13.0 + 260 / 68_640.0, 52.0), LngLat(13.0, 52.0))
        fun at(m: Double) = LngLat(13.0 + m / 68_640.0, 52.0)
        val stops = listOf(200.0, 260.0)
        for (heading in listOf(270.0, null)) {
            val back = snapAhead(turn, at(195.0), 218.0, 50.0, heading, stops)!!
            // behind on the way out, not on the way back beyond the second stop
            assertEquals("heading $heading", 195.0, back.alongM, 1.5)
        }
    }

    @Test
    fun `stops close together are driven through, and a dead end after them is turned at`() {
        fun at(m: Double) = LngLat(13.0 + m / 68_640.0, 52.0)
        fun drive(shape: List<LngLat>, stops: List<Double>, fixes: List<Double>, heading: (Int) -> Double?): Double {
            var last: Double? = null
            fixes.forEachIndexed { i, m -> last = snapAhead(shape, at(m), last, 50.0, heading(i), stops)!!.alongM }
            return last!!
        }
        // a straight road with stops at 200 m and 230 m (and two at the same spot): on to 280 m
        val straight = listOf(at(0.0), at(400.0))
        val on = (0..28).map { it * 10.0 }
        assertEquals(280.0, drive(straight, listOf(200.0, 230.0), on) { 90.0 }, 1.5)
        assertEquals(280.0, drive(straight, listOf(200.0, 200.0), on) { 90.0 }, 1.5)
        // a stop at 200 m, one 30 m on at the end of a dead end, and back the same road
        val deadEnd = listOf(at(0.0), at(230.0), at(0.0))
        val outAndBack = (0..23).map { it * 10.0 } + (22 downTo 5).map { it * 10.0 }
        for (heading in listOf<(Int) -> Double?>({ i -> if (i <= 23) 90.0 else 270.0 }, { null })) {
            assertEquals(410.0, drive(deadEnd, listOf(200.0, 230.0), outAndBack, heading), 1.5)
        }
    }

    @Test
    fun `turning back between two close stops at a dead end does not reach the second`() {
        // stops at 200 m and 224 m (the end of the road); turned back at 210 m
        val turn = listOf(LngLat(13.0, 52.0), LngLat(13.0 + 224 / 68_640.0, 52.0), LngLat(13.0, 52.0))
        fun at(m: Double) = LngLat(13.0 + m / 68_640.0, 52.0)
        for (heading in listOf(270.0, null)) {
            val back = snapAhead(turn, at(199.0), 210.0, 50.0, heading, listOf(200.0, 224.0))!!
            assertTrue("heading $heading: ${back.alongM}", back.alongM < 212.0)
        }
    }

    @Test
    fun `stops out of order along the route (a fallback position) are driven through`() {
        fun at(m: Double) = LngLat(13.0 + m / 68_640.0, 52.0)
        val straight = listOf(at(0.0), at(400.0))
        var last: Double? = null
        for (m in (0..28).map { it * 10.0 }) last = snapAhead(straight, at(m), last, 50.0, 90.0, listOf(200.0, 150.0))!!.alongM
        assertEquals(280.0, last!!, 1.5)
    }

    @Test
    fun `on a long route the position is as far along as its stops and turns are`() {
        // 200 km to the north-east, in 2 km steps: the stops are measured along it (cumulative)
        val long = (0..100).map { LngLat(6.0 + it * 0.014, 50.0 + it * 0.009) }
        val cum = cumulative(long)
        val snap = snapAhead(long, long[80], cum[80] - 20, 50.0)!!
        assertEquals(cum[80], snap.alongM, 2.0)
        // … also for the first position, and after a gap (the whole line is searched then)
        assertEquals(cum[80], snapToLine(long, long[80])!!.alongM, 2.0)
        assertEquals(cum[90], snapAhead(long, long[90], cum[50], 50.0)!!.alongM, 2.0)
        assertEquals(cum[90], snapAhead(long, long[90], null, 50.0)!!.alongM, 2.0)
    }

    @Test
    fun `after a gap, a car turned round early is not matched past the next stop`() {
        // out past stops at 200 m and 300 m to 400 m, back on a road 15 m beside it
        fun at(m: Double, side: Double = 0.0) = LngLat(13.0 + m / 68_640.0, 52.0 + side / 110_540.0)
        val road = listOf(at(0.0), at(400.0), at(400.0, 15.0), at(0.0, 15.0))
        // at the first stop; the next fix 170 m back, on the road beside (a gap between)
        val snap = snapAhead(road, at(30.0, 15.0), 200.0, 50.0, null, listOf(200.0, 300.0))!!
        // off the route (a new route to the second stop), not beyond it on the way back
        assertTrue("${snap.alongM}", snap.alongM < 300.0)
    }

    @Test
    fun `a car that turns round 45 m short of its stop is behind on the way out`() {
        // 200 m out to the stop and back; the last fix out 45 m short of it, the next 30 m back
        val turn = listOf(LngLat(13.0, 52.0), LngLat(13.0 + 200 / 68_640.0, 52.0), LngLat(13.0, 52.0))
        fun at(m: Double) = LngLat(13.0 + m / 68_640.0, 52.0)
        val back = snapAhead(turn, at(125.0), 155.0, 50.0, turnsAlongM = listOf(200.0))!!
        assertEquals(125.0, back.alongM, 1.5)
    }

    @Test
    fun `after turning round at a stop with no position at the turn, the way back is followed`() {
        // 100 m out and back; positions up to 70 m out, then from 68 m back (none at the turn)
        val turn = listOf(LngLat(13.0, 52.0), LngLat(13.0 + 100 / 68_640.0, 52.0), LngLat(13.0, 52.0))
        fun at(m: Double) = LngLat(13.0 + m / 68_640.0, 52.0)
        var last: Double? = null
        // (the stop at the turn, 100 m along)
        val stop = listOf(100.0)
        for (m in listOf(0.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0)) last = snapAhead(turn, at(m), last, 50.0, 90.0, stop)!!.alongM
        for (m in listOf(68.0, 60.0, 52.0, 40.0, 30.0, 20.0, 10.0, 0.0)) last = snapAhead(turn, at(m), last, 50.0, 270.0, stop)!!.alongM
        assertEquals(200.0, last!!, 1.5)
        // without a direction it can't be told: the way out, behind (a wrong way)
        var blind: Double? = 70.0
        for (m in listOf(68.0, 60.0)) blind = snapAhead(turn, at(m), blind, 50.0)!!.alongM
        assertEquals(60.0, blind!!, 1.5)
    }

    @Test
    fun `pulling away the other way from the start does not reach a stop 35 m ahead`() {
        val turn = listOf(LngLat(13.0, 52.0), LngLat(13.0 + 35 / 68_640.0, 52.0), LngLat(13.0, 52.0))
        fun at(m: Double) = LngLat(13.0 + m / 68_640.0, 52.0)
        val first = snapAhead(turn, at(0.0), null, 50.0, 270.0, listOf(35.0))!!.alongM
        // 10 m the other way (behind the start, beside the route's line)
        val next = snapAhead(turn, at(-10.0), first, 50.0, 270.0, listOf(35.0))!!
        assertTrue(next.alongM < 35.0)
    }

    @Test
    fun `with no position within reach of the stop, the way back is not guessed`() {
        // the last position 55 m short of the stop, the next one 55 m back from it (a gap at the
        // turn): the stop was not reached, the car stays on the way out (a new route to the stop)
        val turn = listOf(LngLat(13.0, 52.0), LngLat(13.0 + 100 / 68_640.0, 52.0), LngLat(13.0, 52.0))
        fun at(m: Double) = LngLat(13.0 + m / 68_640.0, 52.0)
        val back = snapAhead(turn, at(45.0), 45.0, 50.0, 270.0, listOf(100.0))!!
        assertEquals(45.0, back.alongM, 1.5)
    }

    @Test
    fun `a car that turns round long before its stop stays on the way out`() {
        // 200 m out to the stop and back; turned round at 120 m, 80 m short of it
        val turn = listOf(LngLat(13.0, 52.0), LngLat(13.0 + 200 / 68_640.0, 52.0), LngLat(13.0, 52.0))
        fun at(m: Double) = LngLat(13.0 + m / 68_640.0, 52.0)
        var last: Double? = null
        for (m in listOf(0.0, 40.0, 80.0, 120.0)) last = snapAhead(turn, at(m), last, 50.0, 90.0, listOf(200.0))!!.alongM
        val back = snapAhead(turn, at(105.0), last, 50.0, 270.0, listOf(200.0))!!
        // behind on the way out (a wrong way, to be rerouted to the stop), not beyond the stop
        assertEquals(105.0, back.alongM, 1.5)
    }

    @Test
    fun `keeps the stop ahead when a loop starts backwards but accepts a return after a gap`() {
        fun xy(x: Int, y: Int) = LngLat(13 + x / 68_457.0, 52 + y / 111_195.0)
        val home = xy(0, 0)
        val stop = xy(300, 300)
        val loop = listOf(home, xy(300, 0), stop, xy(0, 300), home)
        val route = Route(id = "r", mode = TravelMode.CAR, shape = loop, maneuvers = emptyList(), lengthM = 1200.0, timeS = 120.0)
        val cum = cumulative(loop)
        val stops = listOf(cum[2])
        val trip = listOf(at(13.0), at(13.0, "via").copy(lngLat = stop), at(13.0))
        val last = firstSnap(loop, home, 50.0, 5.0, 0.0)!!.snap.alongM
        fun check(p: LngLat, heading: Double?, expected: Double, reached: Int) {
            val along = snapAhead(loop, p, last, 50.0, heading, stops, cum)!!.alongM
            assertEquals(reached, stopsReached(route, trip, 0, along, p, positions = stops))
            assertEquals(expected, along, 0.5)
        }
        check(xy(0, 40), 0.0, 0.0, 0)
        check(xy(0, 45), 180.0, 0.0, 0) // correcting the wrong start
        check(xy(0, 150), null, 0.0, 0)
        // No fix at the stop. Far along the next street, or heading home on the last one.
        check(xy(150, 300), null, 750.0, 1)
        check(xy(0, 150), 180.0, 1050.0, 1)
    }

    @Test
    fun `a car that drives away from its stop is not matched beyond it on the way back`() {
        fun at(m: Double, side: Double = 0.0) = LngLat(13.0 + m / 68_640.0, 52.0 + side / 110_540.0)
        // a new route: 200 m to the stop and back past where it was asked for
        val turn = listOf(at(0.0), at(200.0), at(-3000.0))
        fun behind(m: Double, reached: Int = 0) = snapAhead(turn, at(-m), 0.0, 50.0, 270.0, listOf(200.0), reached = reached)!!
        assertEquals(0.0, behind(30.0).alongM, 1.5)
        // further on it is off the route (and gets a new one)
        assertEquals(0.0, behind(80.0).alongM, 1.5)
        assertEquals(80.0, behind(80.0).distanceM, 1.5)
        // … but once the stop is reached the way back is the car's
        assertEquals(480.0, behind(80.0, reached = 1).alongM, 1.5)
        // turned round 150 m short of the stop, the way back being the other carriageway
        val divided = listOf(at(0.0), at(400.0), at(400.0, 15.0), at(0.0, 15.0))
        assertEquals(240.0, snapAhead(divided, at(240.0, 15.0), 250.0, 50.0, 270.0, listOf(400.0))!!.alongM, 1.5)
        // a stop passed in a gap between two positions, on a road straight on
        assertEquals(300.0, snapAhead(listOf(at(0.0), at(1000.0)), at(300.0), 100.0, 50.0, 90.0, listOf(200.0))!!.alongM, 1.5)
    }

    @Test
    fun `after a gap of kilometres it is not beyond a stop still ahead, unless the car drives back`() {
        // 12 km out to the stop and back on the same road, the way back 3 m beside the way out
        val road = listOf(onRoad(0.0), onRoad(12_000.0), onRoad(12_000.0, 3.0), onRoad(0.0, 3.0))
        fun after(p: LngLat, heading: Double? = null, last: Double = 7000.0, reached: Int = 0) =
            snapAhead(road, p, last, 50.0, heading, listOf(12_000.0), reached = reached, accuracyM = 8.0)!!.alongM
        // no position for 3 km; GPS puts the car nearer to the way back
        assertEquals(10_000.0, after(onRoad(10_000.0, 4.0)), 5.0)
        assertEquals(10_000.0, after(onRoad(10_000.0, 4.0), 90.0), 5.0)
        // it was at the stop meanwhile
        assertEquals(14_003.0, after(onRoad(10_000.0, -1.0), 270.0), 5.0)
        // on the way back from the stop it goes on there, though the way out is nearer
        assertEquals(18_003.0, after(onRoad(6000.0, -1.0), last = 14_003.0, reached = 1), 5.0)
        // turned back before the stop, past where the signal was lost: not beyond the stop
        assertTrue(after(onRoad(4000.0, 4.0), 270.0) < 12_000)
        // the last position was at a stop before that one
        fun both(p: LngLat, heading: Double? = null) =
            snapAhead(road, p, 7000.0, 50.0, heading, listOf(7000.0, 12_000.0), reached = 1, accuracyM = 8.0)!!
        assertEquals(14_003.0, both(onRoad(10_000.0, -1.0), 270.0).alongM, 5.0)
        // a guess without a direction along the road (a bend), but not where only one part fits
        assertTrue(both(onRoad(10_000.0)).unsure)
        assertTrue(both(onRoad(10_000.0), 0.0).unsure)
        assertFalse(both(onRoad(12_000.0)).unsure)
    }

    @Test
    fun `it does not go back to a street the route used before a stop it has reached`() {
        // 3 km east, 500 m north and back west to the stop, then on north
        fun xy(x: Int, y: Int) = LngLat(13 + x / 68_457.0, 52 + y / 111_195.0)
        val route = listOf(xy(0, 0), xy(3000, 0), xy(3000, 500), xy(1000, 500), xy(1000, 4000))
        val stop = cumulative(route)[3]
        // a wrong turn after the stop, onto the street of the way there
        fun wrong(reached: Int) = snapAhead(route, xy(700, 0), stop + 200, 50.0, 90.0, listOf(stop), reached = reached)!!
        // off the route, for a new one to what is still ahead
        assertTrue(wrong(1).distanceM > 50)
        assertTrue(wrong(1).alongM > stop - 100)
        // (without a stop in between it is a way back like any other)
        assertEquals(700.0, wrong(0).alongM, 1.0)
        // nor little by little: turned round after it, and back the way it came
        var snap = snapAhead(route, xy(1000, 520), stop, 50.0, 0.0, listOf(stop), reached = 1)!!
        for (x in 1020..1200 step 20) snap = snapAhead(route, xy(x, 500), snap.alongM, 50.0, 90.0, listOf(stop), reached = 1)!!
        assertEquals(200.0, snap.distanceM, 1.0)
        // (at the stop, but on the way on from it: what comes next isn't the stop)
        assertEquals(3, snap.index)
    }

    @Test
    fun `searches the whole route when nothing near the last spot fits`() {
        assertEquals(0, snapAhead(outAndBack, LngLat(13.005, 52.0), 2700.0, 50.0)?.index)
    }

    // 3 km out and back on one road, to a door 10 m short of the start
    private fun onRoad(m: Double, side: Double = 0.0) = LngLat(13.0 + m / 68_460, 52.0 + side / 111_195)
    private val road = listOf(onRoad(0.0), onRoad(3000.0), onRoad(-10.0))

    private fun assertFirst(alongM: Double, unsure: Boolean, p: LngLat, accuracyM: Double = 0.0, headingDeg: Double? = null) {
        val first = firstSnap(road, p, 50.0, accuracyM, headingDeg)!!
        assertEquals(alongM, first.snap.alongM, 5.0)
        assertEquals(unsure, first.unsure)
    }

    @Test
    fun `the first position is at the start, though the way back is nearer`() {
        assertFirst(0.0, false, onRoad(-6.0))
        // … also when the car pulls away the other way
        assertFirst(0.0, false, onRoad(-6.0), 8.0, 270.0)
    }

    @Test
    fun `the first position further along goes by the direction, and is unsure without one`() {
        assertFirst(1000.0, true, onRoad(1000.0, 5.0))
        assertFirst(1000.0, false, onRoad(1000.0, 5.0), 5.0, 90.0)
        assertFirst(5000.0, false, onRoad(1000.0, 5.0), 5.0, 270.0)
        // still pulling out of a car park beside the road
        assertFirst(1000.0, true, onRoad(1000.0, 5.0), 5.0, 0.0)
    }

    @Test
    fun `the first position is the nearest spot where only one part of the route fits, and off the route`() {
        val loop = listOf(onRoad(0.0), onRoad(3000.0), onRoad(3000.0, 40.0), onRoad(0.0, 40.0))
        assertEquals(2, firstSnap(loop, onRoad(1000.0, 35.0), 50.0, 8.0)!!.snap.index)
        val far = firstSnap(loop, onRoad(1000.0, 900.0), 50.0, 2000.0)!!
        assertEquals(2, far.snap.index)
        assertEquals(false, far.unsure)
    }

    // 10 km of motorway in 5 min, then 2 km of town in 6 min
    private fun maneuver(lengthM: Double, timeS: Double) =
        Maneuver(type = 10, instruction = "", lengthM = lengthM, timeS = timeS, beginShapeIndex = 0, endShapeIndex = 0)

    private val route = Route(
        id = "r0",
        mode = TravelMode.CAR,
        shape = emptyList(),
        maneuvers = listOf(maneuver(10_000.0, 300.0), maneuver(2_000.0, 360.0), maneuver(0.0, 0.0)),
        lengthM = 12_000.0,
        timeS = 660.0,
    )

    @Test
    fun `uses each stretch's own time for the time left`() {
        // half way down the motorway: 2.5 min left of it, plus the town; by distance it would
        // have said 385 s
        assertEquals(510.0, remainingTime(route, 1, 5_000.0, 7_000.0, 12_000.0), 1e-9)
    }

    @Test
    fun `falls back to the distance share before the first maneuver`() {
        assertEquals(660.0, remainingTime(route, 0, 0.0, 12_000.0, 12_000.0), 1e-9)
    }

    @Test
    fun `falls back to the distance share after the last maneuver`() {
        // navigation passes -1 when no maneuver begins ahead any more
        assertEquals(55.0, remainingTime(route, -1, 0.0, 1_000.0, 12_000.0), 1e-9)
    }

    @Test
    fun `never counts more than the whole of the current stretch`() {
        // further from the next turn than the stretch is long (GPS before the start)
        assertEquals(660.0, remainingTime(route, 1, 11_000.0, 12_000.0, 12_000.0), 1e-9)
    }

    @Test
    fun `the way driven runs from the start of the route to the position on it`() {
        val snap = snapAhead(shape, LngLat(13.025, 52.001), null, 50.0)!!
        assertEquals(2, snap.index)
        val part = traveledPart(shape, snap)
        assertEquals(shape.take(3), part.dropLast(1))
        assertEquals(13.025, part.last().lon, 1e-9)
        assertEquals(52.0, part.last().lat, 1e-9)
        // at the start: only the start point
        assertEquals(listOf(shape[0], shape[0]), traveledPart(shape, org.openwebmap.app.core.geo.Snap(0, shape[0], 0.0, 0.0)))
    }
}

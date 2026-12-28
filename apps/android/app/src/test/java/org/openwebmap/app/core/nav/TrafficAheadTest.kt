package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind

/** Ports apps/web/src/nav/traffic.test.ts. */
class TrafficAheadTest {
    // a straight road east along 50.9° N, ~70 m per 0.001°
    private val road = List(201) { LngLat(6.9 + it * 0.001, 50.9) }
    private val detour = listOf(LngLat(6.9, 50.9), LngLat(6.9, 50.92), LngLat(7.1, 50.92), LngLat(7.1, 50.9))

    private fun event(id: String, from: Int, to: Int, blocking: Boolean = false) = TrafficEvent(
        id = id,
        source = "autobahn",
        kind = TrafficEventKind.JAM,
        title = "A4 – Stau",
        blocking = blocking,
        geometry = EventGeometry.Line(listOf(road[from], road[to])),
        updatedAt = "2026-11-27T12:00:00Z",
    )

    private fun bridge(id: String, at: LngLat) =
        event(id, 0, 0, blocking = true).copy(geometry = EventGeometry.Point(at))

    /** At point 50 of the road. */
    private val along = 50 * 70.2

    @Test
    fun `lists reports ahead, nearest first, and drops those behind`() {
        val out = eventsAhead(listOf(event("far", 150, 160), event("near", 80, 90), event("behind", 10, 20)), road, along)
        assertEquals(listOf("near", "far"), out.map { it.event.id })
        assertTrue(out[0].aheadM > 2000)
        assertTrue(out[0].aheadM < 2200)
    }

    @Test
    fun `keeps a report we are in at 0 m`() {
        val out = eventsAhead(listOf(event("in", 40, 60)), road, along)
        assertEquals(0.0, out[0].aheadM, 0.0)
    }

    @Test
    fun `leaves out reports that are not on the route or more than 30 km ahead`() {
        val longRoad = List(601) { LngLat(6.9 + it * 0.001, 50.9) }
        val farAhead = event("far", 0, 0).copy(geometry = EventGeometry.Line(listOf(longRoad[500], longRoad[510])))
        val elsewhere = event("elsewhere", 0, 0).copy(
            geometry = EventGeometry.Line(listOf(LngLat(6.95, 50.91), LngLat(6.96, 50.91))),
        )
        assertEquals(emptyList<EventAhead>(), eventsAhead(listOf(farAhead, elsewhere), longRoad, along))
        // 30 km further on it is within reach
        assertEquals(listOf("far"), eventsAhead(listOf(farAhead), longRoad, 100 * 70.2).map { it.event.id })
    }

    // closed: 2 points (~140 m) in the middle of the 14 km road
    private val closure = event("bridge", 100, 102)
    private val around = road.subList(0, 99) + listOf(LngLat(6.999, 50.901), LngLat(7.003, 50.901)) + road.subList(104, road.size)

    @Test
    fun `takes a way round a short closure on a long route, not one through it`() {
        // the way round shares nearly all of the road
        assertTrue(overlapShare(around, road) > 0.9)
        assertTrue(avoidsClosures(listOf(closure), around, road))
        assertFalse(avoidsClosures(listOf(closure), road, road))
    }

    @Test
    fun `does not count a closure of the other carriageway, drawn the other way`() {
        val opposite = closure.copy(geometry = EventGeometry.Line(listOf(road[102], road[100])))
        assertTrue(avoidsClosures(listOf(opposite), road, road))
        // unless our direction is closed too
        val ours = road.subList(100, 103)
        val both = opposite.copy(closedRoads = listOf(ours, ours.reversed()).map { encodePolyline(it, 6) })
        assertFalse(avoidsClosures(listOf(both), road, road))
    }

    @Test
    fun `measures to the closed road, however far off and whichever way the line is drawn`() {
        val closed = road.subList(80, 91)
        val roads = listOf(closed.reversed(), closed).map { encodePolyline(it, 6) }
        val drawn = listOf(road[90], road[80]).map { LngLat(it.lon, 50.901) }
        val against = event("two-way", 90, 80).copy(geometry = EventGeometry.Line(drawn), closedRoads = roads)
        assertEquals(30 * 70.2, eventsAhead(listOf(against), road, along)[0].aheadM, 30.0)
        // in it, and past it
        assertEquals(0.0, eventsAhead(listOf(against), road, 85 * 70.2)[0].aheadM, 0.0)
        assertEquals(emptyList<EventAhead>(), eventsAhead(listOf(against), road, 95 * 70.2))
        // there and back on one road, and only the way back is closed
        val thereAndBack = road.subList(0, 121) + road.subList(0, 120).reversed()
        val back = eventsAhead(listOf(against.copy(closedRoads = roads.take(1))), thereAndBack, 0.0).single()
        assertEquals(150 * 70.2, back.aheadM, 50.0)
    }

    @Test
    fun `lets the router tell an open bridge on our road from one beside it`() {
        // reported 15 m from our road at its point 101: our road's other carriageway or another
        // road, at the same distance
        val open = bridge("bridge", LngLat(7.001, 50.90013))
        // our carriageway is closed: the router goes round, and that counts
        assertTrue(avoidsClosures(listOf(open), around, road))
        // another road's bridge: the router keeps our road, nothing to switch to
        assertFalse(avoidsClosures(listOf(open), road, road))
        // on an alternative the driver chose, an uncertain bridge doesn't make the switch
        assertFalse(avoidsClosures(listOf(open), around, road, uncertainOk = false))
    }

    @Test
    fun `does not let a bridge beside the road stop the way round a real closure`() {
        // a closure on our road at point 101, and another road's bridge 15 m beside point 150
        // that the way round passes by too
        val beside = bridge("n7", LngLat(7.05, 50.90013))
        assertTrue(avoidsClosures(listOf(closure, beside), around, road))
        assertFalse(avoidsClosures(listOf(closure, beside), road, road))
    }

    @Test
    fun `leaves out closures we are in, and shows open bridges only on the road`() {
        val inIt = event("in", 40, 60, blocking = true)
        val later = event("later", 80, 90, blocking = true)
        // a bridge 25 m beside the road, and one on it
        val beside = bridge("beside", LngLat(6.99, 50.90023))
        val onIt = bridge("on", LngLat(6.99, 50.9))
        val ahead = eventsAhead(listOf(inIt, later, beside, onIt), road, along)
        // both bridges are checked for a way round (the router decides), the closure we're in isn't
        assertEquals(listOf("beside", "later", "on"), closuresAhead(ahead).map { it.id }.sorted())
        // the one 25 m away isn't shown or announced
        assertEquals(listOf("in", "later", "on"), shownAhead(ahead, road).map { it.event.id }.sorted())
    }

    @Test
    fun `counts only blocking reports as closures`() {
        val jam = event("jam", 80, 90)
        assertEquals(emptyList<TrafficEvent>(), closuresAhead(eventsAhead(listOf(jam), road, along)))
    }

    @Test
    fun `measures how much of a route runs along another`() {
        assertEquals(1.0, overlapShare(road, road), 0.0)
        assertTrue(overlapShare(detour, road) < 0.5)
        assertEquals(0.0, overlapShare(listOf(road[0]), road), 0.0)
        assertEquals(0.0, overlapShare(road, emptyList()), 0.0)
    }

    @Test
    fun `asks for at least three minutes or a tenth of the time left`() {
        assertEquals(360.0, minSavingS(3600.0), 0.0)
        assertEquals(180.0, minSavingS(600.0), 0.0)
    }

    @Test
    fun `switches to another way that saves enough`() {
        // 10 min faster
        assertEquals(600.0, worthSwitching(3600.0, road, 3000.0, detour, 0.0)!!, 0.0)
    }

    @Test
    fun `keeps the route when the other way saves too little`() {
        // only 2 min faster
        assertNull(worthSwitching(3600.0, road, 3480.0, detour, 0.0))
    }

    @Test
    fun `keeps the route when the faster one is the same road with lighter traffic`() {
        assertNull(worthSwitching(3600.0, road, 3000.0, road, 0.0))
    }

    @Test
    fun `keeps an alternative the driver chose until the gain is beyond its own extra time`() {
        // chosen though it was 8 min slower: 10 min isn't enough, 15 min is
        assertNull(worthSwitching(3600.0, road, 3000.0, detour, 480.0))
        assertEquals(900.0, worthSwitching(3600.0, road, 2700.0, detour, 480.0)!!, 0.0)
    }

    // leaves the road to the north at its 10th point (~700 m from the start)
    private val turnsOff = road.take(11) + LngLat(6.91, 50.91) + LngLat(7.1, 50.91)

    // a ramp: leaves at the 10th point and then runs 30 m beside the road
    private val ramp = road.take(11) + List(20) { LngLat(6.911 + it * 0.001, 50.90027) }

    @Test
    fun `another way can be followed while its turn-off is further ahead than the lead`() {
        // 350 m into the road, the turn-off 350 m ahead
        assertTrue(canStillFollow(turnsOff, road, road[5], 200.0))
        // the same way from where the car is now (the usual case: the answer starts there)
        assertTrue(canStillFollow(turnsOff.drop(5), road, road[5], 200.0))
    }

    @Test
    fun `another way is missed when its turn-off is closer than the lead, or behind the car`() {
        assertFalse(canStillFollow(turnsOff, road, road[5], 400.0))
        assertFalse(canStillFollow(turnsOff, road, road[9], 100.0))
        // past the turn-off: the car is not on the other way at all
        assertFalse(canStillFollow(turnsOff, road, road[14], 100.0))
    }

    @Test
    fun `a ramp that stays close to the road is not a way the car is on`() {
        // 200 m past the exit the ramp is 30 m to the side: near, but not the car's road
        assertFalse(canStillFollow(ramp, road, road[13], 100.0))
        // well before the exit it can still be taken
        assertTrue(canStillFollow(ramp, road, road[4], 200.0))
    }

    @Test
    fun `a lane that runs 8 m beside the road is not the road`() {
        // behind a barrier: its entrance is behind the car
        val lane = road.map { LngLat(it.lon, it.lat + 0.000072) }
        assertFalse(canStillFollow(lane, road, road[10], 200.0))
    }

    @Test
    fun `a way that starts back the way the car came is not one it can follow`() {
        // from the car at point 10 west along the same road for 350 m, then off it
        val back = road.subList(5, 11).reversed() + LngLat(6.905, 50.91) + LngLat(7.1, 50.91)
        assertFalse(canStillFollow(back, road, road[10], 200.0))
    }

    @Test
    fun `a fork on a long straight piece without points in between is seen`() {
        // the driven road bends north-east for 800 m and comes back; the other way goes
        // straight on from the fork 20 m ahead of the car and meets it again
        val fork = LngLat(6.91, 50.9)
        val meet = LngLat(6.9214, 50.9)
        val bent = listOf(LngLat(6.9, 50.9), fork, LngLat(6.9157, 50.9015), meet, LngLat(6.95, 50.9))
        val straight = listOf(LngLat(6.9, 50.9), fork, meet, LngLat(6.95, 50.9))
        assertFalse(canStillFollow(straight, bent, LngLat(6.9097, 50.9), 625.0))
        // the same way far before the fork: nothing to miss within the lead
        assertTrue(canStillFollow(straight, bent, LngLat(6.9, 50.9), 400.0))
    }

    @Test
    fun `the same road to the end can be followed, and a way that ends within the lead`() {
        assertTrue(canStillFollow(road, road, road[100], 300.0))
        assertTrue(canStillFollow(road.take(12), road, road[10], 300.0))
    }
}

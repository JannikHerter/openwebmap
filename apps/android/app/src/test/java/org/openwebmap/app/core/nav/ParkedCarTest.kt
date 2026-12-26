package org.openwebmap.app.core.nav

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import java.time.LocalDateTime
import java.time.ZoneId

/** Where the car is parked (web: nav/Navigation.tsx, the `parking` it stores). */
class ParkedCarTest {
    private val end = LngLat(6.95, 50.94)
    private fun state(costing: String, at: LngLat, remainingM: Double, arrived: Boolean = false): NavState {
        val route = Route(id = "r", mode = TravelMode.CAR, costing = costing, shape = listOf(LngLat(6.9, 50.94), end), maneuvers = emptyList(), lengthM = 3500.0, timeS = 300.0)
        val progress = Progress(Snap(0, at, 0.0, 3500 - remainingM), null, 0, null, remainingM, remainingM, 10.0, 90.0)
        return NavState(route, listOf(Place("a", "A", route.shape.first()), Place("b", "B", end)), RouteOptions(), fix = Fix(at), progress = progress, arrived = arrived)
    }

    @Test
    fun `arrived by car or motorbike - parked where the car is, not by truck`() {
        val at = LngLat(6.9499, 50.94)
        assertEquals(ParkedCar(at.lon, at.lat, 42), parkedOnArrival(state("auto", at, 5.0, arrived = true), 42))
        assertEquals(at, parkedOnArrival(state("motorcycle", at, 5.0, arrived = true), 42)?.lngLat)
        assertNull(parkedOnArrival(state("truck", at, 5.0, arrived = true), 42))
        assertNull(parkedOnArrival(state("auto", at, 5.0), 42))
    }

    @Test
    fun `ended close to the destination - parked, further away not`() {
        // ~140 m before the end
        assertEquals(LngLat(6.948, 50.94), parkedOnEnd(state("auto", LngLat(6.948, 50.94), 140.0), 1)?.lngLat)
        // 700 m to go
        assertNull(parkedOnEnd(state("auto", LngLat(6.94, 50.94), 700.0), 1))
        // close along the route's end, but far from the destination itself (a fix snapped from the other bank)
        assertNull(parkedOnEnd(state("auto", LngLat(6.948, 50.946), 140.0), 1))
        assertNull(parkedOnEnd(state("bicycle", LngLat(6.948, 50.94), 140.0), 1))
    }

    @Test
    fun `the reminder leaves time for the walk back and the spare time`() {
        val car = ParkedCar(6.95, 50.94, 0)
        assertNull(car.remindAtMs)
        val until = 100 * 60_000L
        assertEquals(90 * 60_000L, car.copy(untilMs = until).remindAtMs)
        assertEquals(58 * 60_000L, car.copy(untilMs = until, spareMin = 30, walkMin = 12).remindAtMs)
    }

    @Test
    fun `the walk back is estimated on the phone, not for a car in another town`() {
        // at the car, which is not the same as "not known"
        assertEquals(1, walkBackMin(end, end))
        // 700 m as the crow flies
        assertEquals(15, walkBackMin(LngLat(6.94, 50.94), end))
        assertEquals(0, walkBackMin(LngLat(7.05, 50.94), end))
    }

    @Test
    fun `a time that has passed today is tomorrow's`() {
        val berlin = ZoneId.of("Europe/Berlin")
        fun at(text: String) = LocalDateTime.parse(text).atZone(berlin).toInstant().toEpochMilli()
        fun next(picked: String, now: String) = nextTime(at(picked), at(now), berlin)
        assertEquals(at("2026-03-10T20:00"), next("2026-03-10T20:00", "2026-03-10T19:00"))
        assertEquals(at("2026-03-11T02:00"), next("2026-03-10T02:00", "2026-03-10T23:00"))
        assertEquals(at("2026-03-11T19:00"), next("2026-03-10T19:00", "2026-03-10T19:00"))
        // the night the clocks go forward: 7:00 stays 7:00
        assertEquals(at("2026-03-29T07:00"), next("2026-03-28T07:00", "2026-03-28T22:00"))

        // the clock shows the end so far: 4:00 by mistake was tomorrow's, its correction is today's
        fun corrected(picked: String, until: String) = endOnClock(at(picked), at(until), at("2026-03-10T15:00"), berlin)
        assertEquals(at("2026-03-10T16:00"), corrected("2026-03-11T16:00", "2026-03-11T04:00"))
        // a day picked on the calendar stays
        assertEquals(at("2026-03-13T16:00"), corrected("2026-03-13T16:00", "2026-03-13T04:00"))
    }

    @Test
    fun `a car remembered by an older version is read, and a trip that arrives starts afresh`() {
        val old = Json.decodeFromString<ParkedCar>("""{"lon":6.95,"lat":50.94,"atMs":42}""")
        assertEquals(ParkedCar(6.95, 50.94, 42), old)
        val noted = old.copy(note = "Level 3", untilMs = 99, spareMin = 30, walkMin = 4)
        assertEquals(noted, Json.decodeFromString<ParkedCar>(Json.encodeToString(noted)))
        assertNull(parkedOnArrival(state("auto", end, 5.0, arrived = true), 43)?.untilMs)
    }
}

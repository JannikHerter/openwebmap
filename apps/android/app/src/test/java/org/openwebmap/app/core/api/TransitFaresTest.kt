package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** Port of apps/web/src/transit/fares.test.ts (fares and frequencies). */
class TransitFaresTest {
    /** A day the 2026 fares apply. */
    private val T0 = java.time.OffsetDateTime.parse("2026-12-09T08:00:00+01:00").toInstant().toEpochMilli()

    private fun stop(name: String, lon: Double, lat: Double, stopId: String? = null) = TransitStop(name, LngLat(lon, lat), stopId)

    private val vehicles = mapOf("BUS" to VehicleKind.BUS, "TRAM" to VehicleKind.TRAM, "SUBWAY" to VehicleKind.SUBWAY, "FERRY" to VehicleKind.FERRY, "COACH" to VehicleKind.BUS)

    private fun ride(
        mode: String,
        from: TransitStop,
        to: TransitStop,
        start: Long = T0,
        end: Long = T0 + 10 * MIN,
        agency: String? = null,
        line: String? = null,
        delay: Int? = null,
    ) = TransitLeg(
        kind = LegKind.TRANSIT,
        mode = mode,
        vehicle = vehicles[mode] ?: VehicleKind.TRAIN,
        from = from,
        to = to,
        start = start,
        end = end,
        realTime = false,
        durationS = 600.0,
        shape = listOf(from.lngLat, to.lngLat),
        agency = agency,
        line = line,
        departureDelayMin = delay,
    )

    private fun walk(from: TransitStop, to: TransitStop) = ride("BUS", from, to).copy(kind = LegKind.WALK)

    private fun trip(legs: List<TransitLeg>, id: String = "x") =
        TransitItinerary(id, legs.first().start, legs.last().end, 600.0, 0, legs, realTime = false, cancelled = false)

    private val berlinHbf = stop("Berlin Hbf", 13.369, 52.525, "de_de:11000:900003201")
    private val potsdamHbf = stop("Potsdam Hbf", 13.067, 52.392, "de_de:12054:900230999")
    private val koeln = stop("Köln Hbf", 6.959, 50.943, "de_de:05315:11201")
    private val schiphol = stop("Schiphol Airport", 4.762, 52.309, "nl_2420001")
    private val amsterdam = stop("Amsterdam Centraal", 4.9, 52.379, "nl_2992190")
    private val luxGare = stop("Luxembourg, Gare Centrale", 6.134, 49.6, "lu_000200405060")
    private val kirchberg = stop("Luxexpo", 6.177, 49.632, "lu_000200403003")

    // (the rules and prices have their tests in engine/crates/owm-core/src/fares/tests.rs)
    private fun fare(vararg legs: TransitLeg) = itineraryFare(trip(legs.asList()))

    @Test
    fun `every kind of fare`() {
        assertEquals(Fare.Free, fare(ride("TRAM", luxGare, kirchberg)))
        assertEquals(Fare.Deutschlandticket, fare(ride("REGIONAL_RAIL", koeln, berlinHbf)))
        val (muenchen, marienplatz) = listOf("de_de:09162:100", "de_de:09162:2").map { stop("", 11.56, 48.14, it) }
        assertEquals(
            Fare.Single(420, "München Zone M"),
            fare(walk(berlinHbf, muenchen), ride("SUBWAY", muenchen, marienplatz), walk(koeln, koeln)),
        )
        assertEquals(Fare.Estimate(440), fare(ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "NS", line = "IC 1")))
        assertNull(fare(ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "NS", line = "Intercity direct")))
        assertNull(fare(ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "GoVolta")))
    }

    @Test
    fun `the Dutch base fare again from 35 minutes after the last tram's end`() {
        val north = stop("", 4.9, 52.389, "nl_3")
        fun local(mode: String, start: Long, end: Long) = ride(mode, amsterdam, north, T0 + start * MIN, T0 + end * MIN)
        // 2 × 1.11 km × €0.20, and €1.16 once or twice
        assertEquals(Fare.Estimate(160), fare(local("TRAM", 0, 20), local("BUS", 50, 70)))
        assertEquals(Fare.Estimate(280), fare(local("TRAM", 0, 20), local("BUS", 56, 70)))
    }

    @Test
    fun `nothing for a shared bike in it or no ride at all`() {
        assertNull(fare(walk(luxGare, kirchberg).copy(kind = LegKind.RENTAL), ride("TRAM", luxGare, kirchberg)))
        assertNull(fare(walk(luxGare, kirchberg)))
    }

    private fun s7(at: Long, id: String, delay: Int? = null) =
        trip(listOf(ride("SUBURBAN", berlinHbf, potsdamHbf, (at + (delay ?: 0)) * MIN, (at + 35) * MIN, line = "S 7", delay = delay)), id)

    private fun re1(at: Long, id: String) = trip(listOf(ride("REGIONAL_RAIL", berlinHbf, potsdamHbf, at * MIN, (at + 25) * MIN, line = "RE 1")), id)

    @Test
    fun `only direct rides between the same stations offer one another as departures`() {
        val s = s7(5, "s").legs.single()
        val direct = trip(listOf(s))
        val others = listOf(
            trip(listOf(s.copy(from = berlinHbf.copy(stopId = "another")))),
            trip(listOf(s.copy(to = potsdamHbf.copy(stopId = null)))),
            trip(listOf(s.copy(from = potsdamHbf, to = berlinHbf))),
            trip(listOf(s.copy(to = potsdamHbf.copy(cancelled = true)))),
            direct.copy(cancelled = true),
            trip(listOf(s, s.copy(stayOn = true))),
            trip(listOf(s, s)).copy(transfers = 1),
            trip(listOf(walk(berlinHbf, berlinHbf).copy(kind = LegKind.RENTAL), s)),
            trip(listOf(walk(berlinHbf, berlinHbf).copy(stepsUnchecked = true), s)),
            trip(listOf(s.copy(mode = "HIGHSPEED_RAIL"))),
            trip(listOf(ride("SUBWAY", berlinHbf, potsdamHbf, line = "U 5"))),
        )
        val later = re1(10, "r")
        val groups = departureGroups(listOf(direct) + others + later)
        assertEquals(listOf(direct, later), groups.first())
        assertEquals(others, groups.drop(1).map { it.single() })
        val paged = groups.first() + re1(20, "too late")
        assertEquals(direct, paged.preferredTrip(null))
        assertEquals(later, paged.preferredTrip(40 * MIN))
    }

    @Test
    fun `preferring trains after paging keeps the requested minute first in a group`() {
        val early = s7(5, "early")
        val onTime = re1(10, "on time")
        val plan = TransitPlan(listOf(onTime)).withPage(TransitPlan(listOf(early)), earlier = true)
        val search = TransitSearch(plan, 10 * MIN + 45_000, arriveBy = false, fewerTransfers = false)
        val trains = search.copy(preferredModes = setOf(VehicleKind.TRAIN))
        val group = trains.results.groups.single()
        assertEquals("on time", group.preferredTrip(null).id)
        assertEquals(listOf(onTime, early), group)
        assertFalse(trains.preferredModesMissing)
        assertEquals(onTime, trains.copy(preferredModes = emptySet()).suggested)
        // If only the early train matches, keep the timetable order but show the bus on the map.
        val bus = trip(listOf(ride("BUS", berlinHbf, potsdamHbf, 12 * MIN, 30 * MIN, line = "B")), "bus")
        val alternatives = trains.copy(plan = TransitPlan(listOf(early, bus)))
        assertTrue(alternatives.preferredModesMissing)
        assertEquals(alternatives.plan, alternatives.results)
        assertEquals(bus, alternatives.suggested)
    }

    @Test
    fun `fewer transfers leads with the direct departures that are in time`() {
        val change = trip(listOf(s7(0, "x").legs.single()), "change").copy(transfers = 1)
        val (early, late) = s7(5, "early") to re1(20, "late")
        val search = TransitSearch(TransitPlan(listOf(change, early, late)), 10 * MIN, arriveBy = false, fewerTransfers = true)
        assertEquals(listOf(listOf(late, early), listOf(change)), search.results.groups)
        val arrive = search.copy(time = 45 * MIN, arriveBy = true)
        assertEquals(late, arrive.results.groups.first().preferredTrip(arrive.time))
        assertEquals(listOf(listOf(change), listOf(early, late)), search.copy(fewerTransfers = false).results.groups)
    }

    @Test
    fun `every 10 min from three or more departures of the same connection`() {
        val f = frequencies(listOf(s7(0, "a"), re1(5, "r"), s7(10, "b", 3), s7(20, "c"), s7(30, "d")))
        assertEquals(10, f["a"])
        assertEquals(10, f["d"])
        assertNull(f["r"])
    }

    @Test
    fun `no interval from two departures or irregular ones, a minute off is fine`() {
        assertEquals(0, frequencies(listOf(s7(0, "a"), s7(10, "b"))).size)
        assertEquals(0, frequencies(listOf(s7(0, "a"), s7(7, "b"), s7(45, "c"))).size)
        assertEquals(10, frequencies(listOf(s7(0, "a"), s7(9, "b"), s7(20, "c"), s7(30, "d")))["b"])
    }

    private companion object {
        const val MIN = 60_000L
    }
}

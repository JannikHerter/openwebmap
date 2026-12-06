package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** Port of apps/web/src/transit/fares.test.ts (fares and frequencies). */
class TransitFaresTest {
    private fun stop(name: String, lon: Double, lat: Double, stopId: String? = null) = TransitStop(name, LngLat(lon, lat), stopId)

    private val vehicles = mapOf("BUS" to VehicleKind.BUS, "TRAM" to VehicleKind.TRAM, "SUBWAY" to VehicleKind.SUBWAY, "FERRY" to VehicleKind.FERRY, "COACH" to VehicleKind.BUS)

    private fun ride(
        mode: String,
        from: TransitStop,
        to: TransitStop,
        start: Long = 0,
        end: Long = 10 * MIN,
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
    private val venlo = stop("Venlo", 6.17, 51.364, "de_NL:12345")
    private val schiphol = stop("Schiphol Airport", 4.762, 52.309, "nl_2420001")
    private val amsterdam = stop("Amsterdam Centraal", 4.9, 52.379, "nl_2992190")
    private val utrecht = stop("Utrecht Centraal", 5.11, 52.089, "nl_2994000")
    private val emmerich = stop("Emmerich", 6.242, 51.83, "nl_9999")
    private val luxGare = stop("Luxembourg, Gare Centrale", 6.134, 49.6, "lu_200405035")
    private val kirchberg = stop("Luxexpo", 6.177, 49.632, "lu_200403003")
    private val trier = stop("Trier Hbf", 6.652, 49.757, "lu_300000001")

    @Test
    fun `stopCountry from IFOPT ids, outlines, and no guess of Germany`() {
        assertEquals("de", stopCountry(berlinHbf))
        assertEquals("nl", stopCountry(venlo))
        assertNull(stopCountry(stop("Poznań", 14.5, 52.3, "de_pl:02:123")))
        assertEquals("nl", stopCountry(amsterdam))
        assertEquals("lu", stopCountry(luxGare))
        assertNull(stopCountry(emmerich))
        assertNull(stopCountry(trier))
        assertNull(stopCountry(stop("Thionville", 6.17, 49.36, "lu_1")))
    }

    @Test
    fun `NS table at km + 1_5 fare units`() {
        assertEquals(300, nsFareCents(2.0))
        assertEquals(550, nsFareCents(17.1))
        assertEquals(780, nsFareCents(27.2))
        assertEquals(1110, nsFareCents(42.4))
        assertEquals(1160, nsFareCents(44.5))
        assertEquals(3330, nsFareCents(198.5))
        assertEquals(3330, nsFareCents(400.0))
    }

    @Test
    fun `Luxembourg free, not across the border`() {
        assertEquals(Fare.Free, itineraryFare(trip(listOf(ride("TRAM", luxGare, kirchberg)))))
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", luxGare, trier)))))
    }

    @Test
    fun `Germany local and regional only is the Deutschlandticket`() {
        assertEquals(Fare.Deutschlandticket, itineraryFare(trip(listOf(ride("SUBURBAN", berlinHbf, potsdamHbf)))))
        assertEquals(Fare.Deutschlandticket, itineraryFare(trip(listOf(ride("SUBURBAN", berlinHbf, potsdamHbf), ride("BUS", potsdamHbf, potsdamHbf)))))
        assertNull(itineraryFare(trip(listOf(ride("HIGHSPEED_RAIL", koeln, berlinHbf)))))
        assertNull(itineraryFare(trip(listOf(ride("FERRY", koeln, koeln)))))
        assertNull(itineraryFare(trip(listOf(ride("COACH", koeln, berlinHbf)))))
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", koeln, venlo)))))
    }

    @Test
    fun `Netherlands trains by the NS table, one journey for a run of trains`() {
        assertEquals(Fare.Estimate(440), itineraryFare(trip(listOf(ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "NS")))))
        val two = trip(
            listOf(
                ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "NS"),
                walk(amsterdam, amsterdam),
                ride("REGIONAL_RAIL", amsterdam, utrecht, agency = "NS"),
            ),
        )
        assertEquals(Fare.Estimate(1220), itineraryFare(two))
    }

    @Test
    fun `Netherlands bus tram metro - base fare once within 35 min, plus km`() {
        val a = stop("A", 4.9, 52.37, "nl_1")
        val b = stop("B", 4.9, 52.38, "nl_2")
        val c = stop("C", 4.9, 52.39, "nl_3")
        val changing = trip(listOf(ride("TRAM", a, b, 0, 5 * MIN), ride("BUS", b, c, 20 * MIN, 25 * MIN)))
        assertEquals(Fare.Estimate(160), itineraryFare(changing))
        val later = trip(listOf(ride("TRAM", a, b, 0, 5 * MIN), ride("BUS", b, c, 50 * MIN, 55 * MIN)))
        assertEquals(Fare.Estimate(280), itineraryFare(later))
    }

    @Test
    fun `Netherlands open-access trains, ferries, shared bikes, no ride - nothing`() {
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "GoVolta")))))
        assertNull(itineraryFare(trip(listOf(ride("FERRY", schiphol, amsterdam)))))
        val rental = walk(luxGare, kirchberg).copy(kind = LegKind.RENTAL)
        assertNull(itineraryFare(trip(listOf(rental, ride("TRAM", luxGare, kirchberg)))))
        assertNull(itineraryFare(trip(listOf(walk(luxGare, kirchberg)))))
    }

    private fun s7(at: Long, id: String, delay: Int? = null) =
        trip(listOf(ride("SUBURBAN", berlinHbf, potsdamHbf, (at + (delay ?: 0)) * MIN, (at + 35) * MIN, line = "S 7", delay = delay)), id)

    private fun re1(at: Long, id: String) = trip(listOf(ride("REGIONAL_RAIL", berlinHbf, potsdamHbf, at * MIN, (at + 25) * MIN, line = "RE 1")), id)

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

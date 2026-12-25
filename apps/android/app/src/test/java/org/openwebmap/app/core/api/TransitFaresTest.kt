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
    private val venlo = stop("Venlo", 6.17, 51.364, "de_NL:12345")
    private val schiphol = stop("Schiphol Airport", 4.762, 52.309, "nl_2420001")
    private val amsterdam = stop("Amsterdam Centraal", 4.9, 52.379, "nl_2992190")
    private val utrecht = stop("Utrecht Centraal", 5.11, 52.089, "nl_2994000")
    private val emmerich = stop("Emmerich", 6.242, 51.83, "nl_9999")
    private val luxGare = stop("Luxembourg, Gare Centrale", 6.134, 49.6, "lu_000200405060")
    private val kirchberg = stop("Luxexpo", 6.177, 49.632, "lu_000200403003")
    private val trier = stop("Trier Hbf", 6.652, 49.757, "lu_000500000001")
    // across the Moselle from Grevenmacher, at Luxembourg's border
    private val oberbillig = stop("Oberbillig, Kirche", 6.505, 49.71, "lu_000500000053")

    @Test
    fun `stopCountry from IFOPT ids, else where it stands, but no German fare from that`() {
        assertEquals("de", stopCountry(berlinHbf))
        assertEquals("nl", stopCountry(venlo))
        assertNull(stopCountry(stop("Poznań", 14.5, 52.3, "de_pl:02:123")))
        assertEquals("nl", stopCountry(amsterdam))
        assertEquals("lu", stopCountry(luxGare))
        assertNull(stopCountry(emmerich))
        assertNull(stopCountry(trier))
        assertEquals("fr", stopCountry(stop("Thionville", 6.17, 49.36, "lu_1")))
        assertNull(stopCountry(oberbillig))
        assertNull(stopCountry(stop("Thionville, Gare", 6.17, 49.354, "lu_000400000098")))
        assertEquals("lu", stopCountry(stop("Colmar-Berg", 6.09, 49.8, "lu_000100000001")))
        // the Swiss feed's stations abroad by UIC number (the Swiss copy of the S62 Konstanz–Singen)
        assertEquals("de", stopCountry(stop("Konstanz", 9.177, 47.659, "ch_8014586")))
        assertEquals("de", stopCountry(stop("Singen", 8.84, 47.758, "ch_8014558_gen:missingSLOID_pf:1")))
        assertEquals("de", stopCountry(stop("Schönau, Zentrum", 7.894, 47.786, "ch_ch:1:sloid:1100018")))
        assertEquals("de", stopCountry(stop("Schönau, Zentrum", 7.894, 47.786, "ch_ch:1:sloid:1100018:0:1")))
        assertEquals(
            "de",
            stopCountry(stop("Überlingen, Busbahnhof", 9.163, 47.769, "ch_ch:1:sloid:1102158_gen:missingSLOID_pf:10")),
        )
        assertNull(stopCountry(stop("Zürich HB", 8.54, 47.378, "ch_8503000")))
        assertNull(stopCountry(stop("Basel SBB", 7.589, 47.547, "ch_ch:1:sloid:7000:3:5")))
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
        val grevenmacher = stop("Grevenmacher, Bus Terminus", 6.44, 49.68, "lu_000100000060")
        assertNull(itineraryFare(trip(listOf(ride("BUS", grevenmacher, oberbillig)))))
    }

    @Test
    fun `Germany local and regional only is the Deutschlandticket`() {
        val duesseldorf = stop("Düsseldorf Hbf", 6.794, 51.22, "de_de:05111:18235")
        assertEquals(Fare.Deutschlandticket, itineraryFare(trip(listOf(ride("REGIONAL_RAIL", koeln, duesseldorf)))))
        assertEquals(Fare.Deutschlandticket, itineraryFare(trip(listOf(ride("REGIONAL_RAIL", koeln, duesseldorf), ride("BUS", duesseldorf, duesseldorf)))))
        assertTrue(deutschlandticketCovers(trip(listOf(ride("REGIONAL_RAIL", koeln, duesseldorf)))))
        assertFalse(deutschlandticketCovers(trip(listOf(ride("HIGHSPEED_RAIL", koeln, duesseldorf)))))
        // railways the Deutschlandticket doesn't cover; Eurobahn is excluded in the Netherlands only
        val garmisch = stop("Garmisch-Partenkirchen", 11.096, 47.491, "de_de:09180:1")
        val eibsee = stop("Eibsee", 10.99, 47.457, "de_de:09180:2")
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", garmisch, eibsee, agency = "Bayerische Zugspitzbahn", line = "RB64")))))
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", koeln, berlinHbf, agency = "SDG Sächsische Dampfeisenbahngesellschaft mbH")))))
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", koeln, berlinHbf, agency = "DB-Nahverkehr", line = "Lößnitzgrundbahn")))))
        assertNull(itineraryFare(trip(listOf(ride("BUS", koeln, koeln, agency = "DSW21", line = "AirportExpress")))))
        assertEquals(Fare.Deutschlandticket, itineraryFare(trip(listOf(ride("REGIONAL_RAIL", koeln, berlinHbf, agency = "eurobahn", line = "RE 13")))))
        assertNull(itineraryFare(trip(listOf(ride("HIGHSPEED_RAIL", koeln, berlinHbf)))))
        assertNull(itineraryFare(trip(listOf(ride("FERRY", koeln, koeln)))))
        assertNull(itineraryFare(trip(listOf(ride("COACH", koeln, berlinHbf)))))
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", koeln, venlo)))))
    }

    private fun at(date: String) = java.time.OffsetDateTime.parse("${date}T12:00:00+01:00").toInstant().toEpochMilli()

    @Test
    fun `Berlin, Potsdam, Hamburg, Munich - the single ticket at that day's price`() {
        val zoo = stop("Zoologischer Garten", 13.332, 52.507, "de_de:11000:900023201")
        val potsdamBus = stop("Potsdam, Platz der Einheit", 13.06, 52.399, "de_de:12054:900230")
        val hamburg = stop("Hamburg Hbf", 10.006, 53.553, "de_de:02000:10950")
        val altona = stop("Hamburg-Altona", 9.935, 53.552, "de_de:02000:10901")
        val marienplatz = stop("Marienplatz", 11.575, 48.137, "de_de:09162:2")
        val muenchenHbf = stop("München Hbf", 11.56, 48.14, "de_de:09162:100")
        fun fare(mode: String, from: TransitStop, to: TransitStop, date: String = "2026-12-09") =
            itineraryFare(trip(listOf(ride(mode, from, to, start = at(date), end = at(date) + 10 * MIN))))
        assertEquals(Fare.Single(400, "Berlin AB"), fare("SUBURBAN", berlinHbf, zoo))
        assertEquals(Fare.Single(500, "Berlin ABC"), fare("SUBURBAN", berlinHbf, potsdamHbf))
        assertEquals(Fare.Single(520, "Berlin ABC"), fare("SUBURBAN", berlinHbf, potsdamHbf, "2027-01-01"))
        assertEquals(Fare.Single(400, "Berlin AB"), fare("SUBURBAN", berlinHbf, zoo, "2027-06-01"))
        assertEquals(Fare.Single(410, "Hamburg AB"), fare("SUBURBAN", hamburg, altona))
        assertEquals(Fare.Single(420, "München Zone M"), fare("SUBWAY", muenchenHbf, marienplatz))
        // within Potsdam, beyond the districts, no stop id, outside the known prices
        assertEquals(Fare.Deutschlandticket, fare("BUS", potsdamHbf, potsdamBus))
        assertEquals(Fare.Deutschlandticket, fare("REGIONAL_RAIL", berlinHbf, koeln))
        assertEquals(Fare.Deutschlandticket, fare("BUS", berlinHbf, stop("?", 13.4, 52.5)))
        assertEquals(Fare.Deutschlandticket, fare("SUBURBAN", berlinHbf, zoo, "2028-01-01"))
        assertEquals(Fare.Deutschlandticket, fare("SUBURBAN", berlinHbf, zoo, "2025-12-31"))
        // a walk before midnight: the price of the day the train leaves
        val newYear = java.time.OffsetDateTime.parse("2027-01-01T00:07:00+01:00").toInstant().toEpochMilli()
        val beforeMidnight = walk(berlinHbf, berlinHbf).copy(start = newYear - 9 * MIN, end = newYear)
        val s7 = ride("SUBURBAN", berlinHbf, potsdamHbf, start = newYear, end = newYear + 35 * MIN)
        assertEquals(Fare.Single(520, "Berlin ABC"), itineraryFare(trip(listOf(beforeMidnight, s7))))
    }

    @Test
    fun `Netherlands from June 2027 (NS' next table) - no estimate`() {
        val start = java.time.OffsetDateTime.parse("2027-06-01T00:00:00+02:00").toInstant().toEpochMilli()
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", schiphol, amsterdam, start = start, end = start + 10 * MIN, agency = "NS")))))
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
        val changing = trip(listOf(ride("TRAM", a, b, T0, T0 + 5 * MIN), ride("BUS", b, c, T0 + 20 * MIN, T0 + 25 * MIN)))
        assertEquals(Fare.Estimate(160), itineraryFare(changing))
        val later = trip(listOf(ride("TRAM", a, b, T0, T0 + 5 * MIN), ride("BUS", b, c, T0 + 50 * MIN, T0 + 55 * MIN)))
        assertEquals(Fare.Estimate(280), itineraryFare(later))
        // 2027: base fare €1.21, 21 ct/km
        val in2027 = at("2027-01-05")
        assertEquals(Fare.Estimate(170), itineraryFare(trip(listOf(ride("TRAM", a, c, in2027, in2027 + 5 * MIN)))))
    }

    @Test
    fun `Netherlands open-access trains, ferries, shared bikes, no ride - nothing`() {
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "GoVolta")))))
        assertNull(itineraryFare(trip(listOf(ride("FERRY", schiphol, amsterdam)))))
        // the Intercity direct costs a supplement between Schiphol and Rotterdam
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "NS", line = "Intercity direct")))))
        // night buses have flat fares
        assertNull(itineraryFare(trip(listOf(ride("BUS", amsterdam, amsterdam, agency = "GVB", line = "N 85")))))
        // heritage railways; "ICD7", as OpenOV names the routes
        assertNull(itineraryFare(trip(listOf(ride("BUS", schiphol, amsterdam, agency = "NS", line = "Snelbus ipv trein")))))
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "Miljoenenlijn", line = "MS1")))))
        assertNull(itineraryFare(trip(listOf(ride("REGIONAL_RAIL", schiphol, amsterdam, agency = "NS", line = "ICD7")))))
        val rental = walk(luxGare, kirchberg).copy(kind = LegKind.RENTAL)
        assertNull(itineraryFare(trip(listOf(rental, ride("TRAM", luxGare, kirchberg)))))
        assertNull(itineraryFare(trip(listOf(walk(luxGare, kirchberg)))))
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

    /** Stops on the way between `parts`; `missing`: the second way has no connection. */
    private fun chain(vararg parts: List<TransitLeg>, missing: Boolean = false) = trip(parts.toList().flatten()).copy(
        sections = parts.mapIndexed { k, _ -> TransitSection(parts.take(k).sumOf { it.size }, T0, T0, missing = missing && k == 1) },
    )

    @Test
    fun `with stops on the way the tickets of the sections are added`() {
        val there = ride("REGIONAL_RAIL", amsterdam, utrecht)
        val back = ride("REGIONAL_RAIL", utrecht, amsterdam)
        val both = Fare.Estimate(2 * (itineraryFare(trip(listOf(there))) as Fare.Estimate).cents)
        assertEquals(both, itineraryFare(chain(listOf(there), listOf(back))))
        // a way on foot costs nothing
        assertEquals(both, itineraryFare(chain(listOf(there), listOf(walk(utrecht, utrecht)), listOf(back))))
        // nothing is said when a section has no connection or its fare isn't known
        assertNull(itineraryFare(chain(listOf(there), emptyList(), missing = true)))
        assertNull(itineraryFare(chain(listOf(there), listOf(ride("COACH", utrecht, amsterdam)))))
    }

    @Test
    fun `with stops on the way the Deutschlandticket covers it, but no price of a single ticket is said`() {
        val local = listOf(ride("REGIONAL_RAIL", berlinHbf, potsdamHbf))
        assertEquals(Fare.Deutschlandticket, itineraryFare(chain(local, listOf(ride("REGIONAL_RAIL", potsdamHbf, berlinHbf)))))
        assertNull(itineraryFare(chain(local, listOf(ride("REGIONAL_RAIL", amsterdam, utrecht)))))
    }

    @Test
    fun `trips with stops on the way aren't grouped by their only ride`() {
        val there = listOf(ride("REGIONAL_RAIL", amsterdam, utrecht, line = "IC"))
        val trips = listOf(chain(there, listOf(walk(utrecht, utrecht))), chain(there, emptyList()))
        assertEquals(2, departureGroups(trips).size)
    }

    private companion object {
        const val MIN = 60_000L
    }
}

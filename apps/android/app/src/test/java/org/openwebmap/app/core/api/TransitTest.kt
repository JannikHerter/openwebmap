package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.geo.BUILT_IN_REGION
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.setServedRegion
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import java.time.Instant
import java.time.LocalDate

/** Ports apps/web/src/transit/motis.test.ts (the fixtures are the web app's). */
class TransitTest {
    private fun plan(name: String) = parsePlan(lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/$name.json")))
    private fun departures(name: String) = parseDepartures(lenientJson.decodeFromString<MotisStopTimesResponse>(fixture("transit/$name.json")))
    private fun ms(iso: String) = Instant.parse(iso).toEpochMilli()

    @Test
    fun `fewer transfers puts both direct trains first but keeps the earlier arrival and restores planner order`() {
        val plan = plan("plan-koeln-duesseldorf")
        val (change, direct, later) = plan.itineraries
        val search = TransitSearch(plan, change.start, arriveBy = false, fewerTransfers = true)
        assertEquals(plan.copy(itineraries = listOf(direct, later, change)), search.results)
        // Leaving partway through the first direct train's minute still puts it ahead of the next one.
        assertEquals(direct, search.copy(time = direct.start + 45_000).results.itineraries.first())
        assertEquals(plan, search.copy(fewerTransfers = false).results)
        // A later page's direct trains would miss the deadline.
        assertEquals(plan, search.copy(time = change.end, arriveBy = true).results)
    }

    @Test
    fun `a cancelled train or a rental alone cannot beat a working connection on transfers`() {
        val (change, direct, later) = plan("plan-koeln-duesseldorf").itineraries
        val rental = later.copy(legs = listOf(later.legs.first().copy(kind = LegKind.RENTAL)))
        val plan = TransitPlan(listOf(direct.copy(cancelled = true), rental, change))
        val search = TransitSearch(plan, change.start, arriveBy = false, fewerTransfers = true)
        assertEquals(change, search.results.itineraries.first())
    }

    @Test
    fun `the way on after a missed change, and the suggested trip unless the user prefers another`() {
        val raw = lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/plan-koeln-duesseldorf.json"))
        val (change, direct, later) = raw.itineraries
        val ice = change.legs.last { it.tripId != null }
        val missed = parseLeg(ice.copy(ifMissed = MotisIfMissed(risky = true, itinerary = later)))
        assertEquals(IfMissed(risky = true, trip = parseItinerary(later)), missed.ifMissed)
        assertEquals(IfMissed(risky = false, trip = null), parseLeg(ice.copy(ifMissed = MotisIfMissed())).ifMissed)
        assertNull(parseLeg(ice).ifMissed)
        val stranded = listOf("midnight", "night", "something new").map { parseLeg(ice.copy(ifMissed = MotisIfMissed(stranded = it))).ifMissed?.stranded }
        assertEquals(listOf(Stranded.MIDNIGHT, Stranded.NIGHT, null), stranded)

        val plan = parsePlan(raw.copy(itineraries = listOf(change, direct, later.copy(recommended = true))))
        val search = TransitSearch(plan, plan.itineraries.first().start, arriveBy = false, fewerTransfers = false)
        assertEquals(plan.itineraries[2], search.suggested)
        assertNull(search.copy(fewerTransfers = true).suggested)
        assertNull(TransitSearch(parsePlan(raw), 0, arriveBy = false, fewerTransfers = false).suggested)
        // the departures of one connection share a card: it shows the suggested one
        assertEquals(plan.itineraries[2], plan.itineraries.drop(1).preferredTrip(null))
    }

    // port of connections.app.test.ts "how sure the arrival is"
    @Test
    fun `how sure the arrivals are comes after the plan, for its trips by their order`() = runTest {
        val http = FakeHttp()
        http.on("/api/transit/v6/plan") { ok(fixture("transit/plan-koeln-duesseldorf.json").replaceFirst("{", """{"chancesId":"c1",""")) }
        http.on("/api/transit/v6/chances") {
            ok(
                """{"trips":[
                    {"chances":{"likely":"2026-11-20T18:28:00Z","sure":"2026-11-20T18:51:00Z"}},
                    {"chances":{"likely":"2026-11-20T18:35:00Z","guessed":true},"recommended":true},
                    {}]}""",
            )
        }
        val api = TransitApi(http) { "en" }
        val query = TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199))
        assertNull(planQuery(query, "en").toMap()["chances"])
        val plan = api.plan(query.copy(chances = true))
        assertEquals("true", http.requests.last().query.toMap()["chances"])
        assertTrue(plan.itineraries.all { it.chancesAsked == "c1" && it.chances == null })

        val asked = plan.chances!!
        val now = plan.withChances(asked, api.chances(asked))
        assertEquals("c1", http.requests.last().query.toMap()["id"])
        assertEquals(
            listOf(
                Chances(likely = ms("2026-11-20T18:28:00Z"), sure = ms("2026-11-20T18:51:00Z")),
                Chances(likely = ms("2026-11-20T18:35:00Z"), guessed = true),
                null,
            ),
            now.itineraries.map { it.chances },
        )
        assertTrue(now.itineraries.all { it.chancesAsked == null })
        assertEquals(listOf(false, true, false), now.itineraries.map { it.recommended })
        // no answer: the connections stay as they were
        assertEquals(plan.itineraries.map { it.copy(chancesAsked = null) }, plan.withChances(asked, emptyMap()).itineraries)
        // the answer for an older search: the same trains, but another time, or the option is off
        val other = ChancesToAsk("c0", asked.trips)
        assertEquals(plan, plan.withChances(other, api.chances(asked)))
    }

    @Test
    fun `to be there by a time, the last sure one to leave is suggested, over all pages`() {
        val trips = plan("plan-koeln-duesseldorf").itineraries
        val asked = ChancesToAsk("c1", trips.map { it.id })
        fun with(vararg inTime: Double, walk: TransitItinerary? = null) = TransitPlan(trips.map { it.copy(chancesAsked = "c1") }, walk, "EARLIER", chances = asked)
            .withChances(asked, trips.zip(inTime.toList()).associate { (trip, chance) -> trip.id to TripChances(Chances(trip.end, inTime = chance), false) })
        fun suggested(plan: TransitPlan) = plan.itineraries.map { it.recommended }

        assertEquals(listOf(false, true, false), suggested(with(0.99, 0.96, 0.6)))
        assertFalse(with(0.99, 0.96, 0.6).noneInTime)
        // none is sure: the surest, and a hint to look at earlier ones
        assertEquals(listOf(true, false, false), suggested(with(0.8, 0.5, 0.0)))
        assertTrue(with(0.8, 0.5, 0.0).noneInTime)
        assertFalse(with(0.8, 0.5, 0.0).copy(earlierCursor = null).noneInTime)

        // no connection is suggested where walking is as quick, as the service does
        val walk = trips[0].copy(durationS = 60.0)
        assertEquals(listOf(false, false, false), suggested(with(0.8, 0.5, 0.0, walk = walk)))
        assertFalse(with(0.8, 0.5, 0.0, walk = walk).noneInTime)

        // the first page's suggestion gives way to a later page's
        val first = TransitPlan(trips.take(1).map { it.copy(chances = Chances(it.end, inTime = 0.97), recommended = true) } + trips.drop(1).map { it.copy(chancesAsked = "c2") })
        val next = ChancesToAsk("c2", trips.drop(1).map { it.id })
        val both = first.withChances(next, mapOf(trips[2].id to TripChances(Chances(trips[2].end, inTime = 0.95), true)))
        assertEquals(listOf(false, false, true), suggested(both))
    }

    @Test
    fun `notices of a ride and its stops, else the headlines an older service sends`() {
        val here = """{"title":"Tram 26 stopt hier niet.","text":"Stroomstoring","from":"2026-12-24T19:57:00.000Z","until":"2026-12-24T21:57:00.000Z"}"""
        val ride = lenientJson.decodeFromString<MotisLeg>(
            """{"mode":"TRAM","from":{"notices":[$here]},"notices":[{"title":"Staking","general":true}],"alerts":[{"headerText":"for released apps"}]}""",
        )
        val leg = parseLeg(ride)
        val notice = TransitNotice("Tram 26 stopt hier niet.", "Stroomstoring", ms("2026-12-24T19:57:00Z"), ms("2026-12-24T21:57:00Z"))
        assertEquals(listOf(notice), leg.from.notices)
        assertEquals(emptyList<TransitNotice>(), leg.to.notices)
        assertEquals(listOf(TransitNotice("Staking", general = true)), leg.notices)
        assertEquals(emptyList<TransitNotice>(), parseLeg(ride.copy(notices = emptyList())).notices)
        val old = ride.copy(notices = null, alerts = listOf(MotisAlert("Umleitung"), MotisAlert("Umleitung"), MotisAlert("", "Ohne Titel"), MotisAlert()))
        assertEquals(listOf(TransitNotice("Umleitung"), TransitNotice("Ohne Titel")), parseLeg(old).notices)

        val board = lenientJson.decodeFromString<MotisStopTimesResponse>("""{"stopTimes":[{"notices":[$here]},{}]}""")
        assertEquals(listOf(listOf(notice), emptyList()), parseDepartures(board).map { it.notices })
    }

    @Test
    fun `only known second class forecasts on running rides`() {
        val ride = lenientJson.decodeFromString<MotisLeg>(
            """{"mode":"LONG_DISTANCE","secondClassDepartureForecast":"manySeatsAvailable"}""",
        )
        assertEquals(SeatForecast.MANY_SEATS, parseLeg(ride).secondClassDepartureForecast)
        assertEquals(SeatForecast.FEW_SEATS, parseLeg(ride.copy(secondClassDepartureForecast = "fewSeatsAvailable")).secondClassDepartureForecast)
        assertEquals(SeatForecast.STANDING_ONLY, parseLeg(ride.copy(secondClassDepartureForecast = "standingRoomOnly")).secondClassDepartureForecast)
        assertNull(parseLeg(ride.copy(secondClassDepartureForecast = "unknown")).secondClassDepartureForecast)
        assertNull(parseLeg(ride.copy(cancelled = true)).secondClassDepartureForecast)
        assertNull(parseLeg(ride.copy(from = MotisPlace(cancelled = true))).secondClassDepartureForecast)
        assertNull(parseLeg(ride.copy(mode = "WALK")).secondClassDepartureForecast)
    }

    @Test
    fun `Köln Hbf to Düsseldorf Hbf, lines, colours, platforms, walks`() {
        val plan = plan("plan-koeln-duesseldorf")
        assertEquals(3, plan.itineraries.size)
        assertTrue(plan.laterCursor!!.startsWith("LATER|"))
        assertTrue(plan.earlierCursor!!.startsWith("EARLIER|"))

        // RB 48 to Köln Messe/Deutz, then ICE 118 to Düsseldorf
        val first = plan.itineraries.first()
        val transit = first.legs.filter { it.kind == LegKind.TRANSIT }
        assertEquals(1, first.transfers)
        assertEquals(listOf("RB 48", "ICE 118"), transit.map { it.line })
        assertEquals(VehicleKind.TRAIN, transit[0].vehicle)
        assertEquals("#ffc82e", transit[0].color)
        assertEquals("#000000", transit[0].textColor)
        assertEquals("Wuppertal Oberbarmen Bf", transit[0].headsign)
        assertEquals("National Express", transit[0].agency)
        // DELFI's platform_code "85" is internal; the description says "Bahnsteig Gleis 1"
        assertEquals("Köln Messe/Deutz Bf", transit[0].to.name)
        assertEquals("1", transit[0].to.track)
        // ICE without a GTFS colour gets the default train colour, readable text
        assertEquals("#475569", transit[1].color)
        assertEquals("#ffffff", transit[1].textColor)
        assertTrue(transit[1].to.name.startsWith("Düsseldorf"))
        // times and geometry
        assertEquals(ms("2026-11-20T17:50:00Z"), first.start)
        assertEquals(2160.0, first.durationS, 0.0)
        for (leg in first.legs) assertTrue(leg.shape.size >= 2)
        assertEquals(LegKind.WALK, first.legs.first().kind)
        assertFalse(first.realTime)
    }

    @Test
    fun `Amsterdam Centraal to Utrecht Centraal, NS realtime delay and platform`() {
        val ic = plan("plan-amsterdam-utrecht").itineraries.first().legs.first { it.kind == LegKind.TRANSIT }
        assertEquals("Intercity", ic.line)
        assertEquals("Nijmegen", ic.headsign)
        assertEquals("NS", ic.agency)
        assertTrue(ic.realTime)
        assertEquals(3, ic.departureDelayMin)
        assertEquals("5", ic.from.track)
        assertTrue(ic.intermediateStops.isNotEmpty())
    }

    @Test
    fun `drops 0-minute walks between two legs at the same stop`() {
        val res = lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/plan-koeln-duesseldorf.json"))
        val legs = res.itineraries.first().legs
        val withZeroWalk = res.copy(
            itineraries = listOf(
                res.itineraries.first().copy(legs = legs.take(2) + legs[2].copy(mode = "WALK", duration = 0.0) + legs.drop(3)),
            ),
        )
        assertEquals(legs.size - 1, parsePlan(withZeroWalk).itineraries.first().legs.size)
    }

    @Test
    fun `keeps a real short walk between two stops`() {
        val res = lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/plan-koeln-duesseldorf.json"))
        val first = res.itineraries.first()
        val legs = first.legs
        // a 45 s walk across the road from the station to the bus station (two stops)
        val busStation = legs[3].from.copy(name = "Köln Messe/Deutz Busbahnhof", stopId = "de_de:bus", lat = legs[3].from.lat + 0.0005)
        val across = legs[2].copy(mode = "WALK", duration = 45.0, from = legs[1].to, to = busStation)
        val kept = parsePlan(res.copy(itineraries = listOf(first.copy(legs = legs.take(2) + across + legs.drop(3))))).itineraries.first().legs
        assertEquals(legs.size, kept.size)
        // a walk between two platforms of one station: left out
        val placeholder = across.copy(to = legs[3].from)
        val dropped = parsePlan(res.copy(itineraries = listOf(first.copy(legs = legs.take(2) + placeholder + legs.drop(3))))).itineraries.first().legs
        assertEquals(legs.size - 1, dropped.size)
        // two stops of one name across the street (other ids, 40 m walked along a line): kept
        val sameName = across.copy(
            to = busStation.copy(name = legs[1].to.name),
            distance = 40.0,
            legGeometry = MotisGeometry(points = "_ibE_seK_seK_seK", precision = 5),
        )
        val bothKept = parsePlan(res.copy(itineraries = listOf(first.copy(legs = legs.take(2) + sameName + legs.drop(3))))).itineraries.first().legs
        assertEquals(legs.size, bothKept.size)
        // two platforms 8 m apart, 45 s walked along a line between them: kept too
        val near = sameName.copy(to = busStation.copy(lat = legs[1].to.lat + 8 / 110_540.0, lon = legs[1].to.lon))
        val nearKept = parsePlan(res.copy(itineraries = listOf(first.copy(legs = legs.take(2) + near + legs.drop(3))))).itineraries.first().legs
        assertEquals(legs.size, nearKept.size)
        // to a stop as the destination: the transit service's walk of 0 m to it, left out
        val toEnd = legs.last().copy(
            duration = 0.0, from = legs[legs.size - 2].to, distance = 0.0,
            to = legs[legs.size - 2].to.copy(name = "END", stopId = null, lat = legs[legs.size - 2].to.lat + 3 / 110_540.0),
        )
        val ending = parsePlan(res.copy(itineraries = listOf(first.copy(legs = legs.dropLast(1) + toEnd)))).itineraries.first().legs
        assertEquals(legs.size - 1, ending.size)
    }

    @Test
    fun `keeps a short walk that has steps, or that nobody could check`() {
        val res = lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/plan-koeln-duesseldorf.json"))
        val legs = res.itineraries.first().legs
        // 45 seconds from the platform to the street, by stairs
        fun plan(steps: Boolean?, unchecked: Boolean?) = parsePlan(
            res.copy(
                itineraries = listOf(
                    res.itineraries.first().copy(legs = legs.dropLast(1) + legs.last().copy(mode = "WALK", duration = 45.0, steps = steps, stepsUnchecked = unchecked)),
                ),
            ),
        ).itineraries.first().legs
        // (unflagged it is kept too: a real walk from the last stop to the door)
        assertEquals(legs.size, plan(null, null).size)
        assertTrue(plan(true, null).last().steps)
        assertEquals(legs.size, plan(true, null).size)
        assertTrue(plan(null, true).last().stepsUnchecked)
        assertEquals(legs.size, plan(null, true).size)
    }

    @Test
    fun `Köln Hbf, trains and trams of the station and its tram stop`() {
        val deps = departures("stoptimes-koeln-hbf")
        assertEquals(8, deps.size)
        val tram = deps.first { it.vehicle == VehicleKind.TRAM }
        assertEquals("Köln Dom/Hbf", tram.stopName)
        assertTrue(tram.track in listOf("1", "2"))
        assertTrue("S 12" in deps.map { it.line })
        // DELFI: line "55", train number 002440 → "IC 2440"
        assertEquals("IC 2440", deps.first { it.line.startsWith("IC") }.line)
    }

    @Test
    fun `Amsterdam Centraal, realtime and cancellations`() {
        val deps = departures("stoptimes-amsterdam-centraal")
        assertTrue(deps.any { it.realTime })
        assertTrue(deps.any { it.cancelled })
        assertEquals("F 2", deps.first { it.vehicle == VehicleKind.FERRY }.line)
    }

    @Test
    fun `labels lines`() {
        assertEquals("RE 5", lineLabel("RE5", null, null, "REGIONAL_RAIL"))
        assertEquals("S 6", lineLabel("S6", null, null, "SUBURBAN"))
        assertEquals("ICE 104", lineLabel("43", null, "000104", "HIGHSPEED_RAIL"))
        assertEquals("IC 55", lineLabel("55", null, "", "LONG_DISTANCE"))
        assertEquals("THA", lineLabel("THA", null, null, "HIGHSPEED_RAIL"))
        assertEquals("132", lineLabel("132", null, null, "BUS"))
        assertEquals("Intercity", lineLabel("Intercity", null, null, "REGIONAL_RAIL"))
        assertEquals("", lineLabel("?", "?", "?", "OTHER"))
    }

    @Test
    fun `replaces vague headsigns with the trip's last stop`() {
        assertEquals("Mainz, Hauptbahnhof", headsignOf("Hauptbahnhof", "Mainz, Hauptbahnhof"))
        assertEquals("Nijmegen", headsignOf("Nijmegen", "Nijmegen"))
        assertEquals("Gein", headsignOf("", "Gein"))
        assertEquals("Hbf", headsignOf("Hbf", null))
    }

    @Test
    fun `picks the platform people see`() {
        assertEquals("1", platformOf("85", null, "Bahnsteig Gleis 1"))
        assertEquals("4/5", platformOf("87", null, "Bahnsteig Gleis 4+5"))
        assertEquals("18", platformOf("18", null, "Gleis 17+18"))
        // moved from platform 1 to 2: the new one, not the description's planned one
        assertEquals("2", platformOf("2", "1", "Bahnsteig Gleis 1"))
        assertEquals("4b", platformOf(null, "4b", null))
        assertNull(platformOf(null, null, null))
    }

    @Test
    fun `leaves out the platform word the label adds`() {
        fun shown(track: String) = platformOf(track, null, null)
        for (track in listOf(
            "Gl. 3", "Gl.3", "Gl 3", "Gl3", "GL. 3", "Gleis 3", "Bstg. 3", "BStg. 3",
            "Pos. 3", "Stg.3", "Steig3", "Pl. 3", "Plattform 3",
        )) assertEquals(track, "3", shown(track))
        assertEquals("1a", shown("Gl.1a"))
        assertEquals("8+9", shown("Pos. 8+9"))
        assertEquals("O", shown("Gl. O"))
        assertEquals("B", shown("Bussteig B"))
        assertEquals("A", shown("Quai A"))
        // other texts stay as they are
        for (track in listOf("Gleis", "Gl-ZB", "Post", "PARKPL", "H.1", "Mast1", "SEV 2", "2 (U3)")) {
            assertEquals(track, shown(track))
        }
        assertEquals("2", platformOf("Gl. 2", null, "Gleis 2+3"))
        assertEquals("4", platformOf("Gl. 4", "Gl. 3", null))
    }

    @Test
    fun `validates GTFS colours and picks readable text`() {
        assertEquals("#ffc82e", cssColor("FFC82E"))
        assertNull(cssColor("#00a"))
        assertNull(cssColor("red;background:url(x)"))
        assertEquals("#000000", contrastText("#fff200"))
        assertEquals("#ffffff", contrastText("#1d4ed8"))
        // white on an orange badge can't be read: black instead; a readable feed colour stays
        assertEquals("#000000", lineTextColor("#f39200", "#ffffff"))
        assertEquals("#ffff00", lineTextColor("#1d4ed8", "#ffff00"))
    }

    @Test
    fun `maps MOTIS modes to vehicle classes`() {
        assertEquals(VehicleKind.TRAIN, vehicleKind("SUBURBAN"))
        assertEquals(VehicleKind.SUBWAY, vehicleKind("SUBWAY"))
        assertEquals(VehicleKind.BUS, vehicleKind("COACH"))
        assertEquals(VehicleKind.CABLE, vehicleKind("AERIAL_LIFT"))
    }

    @Test
    fun `preferred modes promote mixed trips without hiding alternatives or promoting unusable trips`() {
        val (change, direct, later) = plan("plan-koeln-duesseldorf").itineraries
        val ride = change.legs.first { it.kind == LegKind.TRANSIT }
        val metro = change.copy(legs = listOf(ride, ride.copy(vehicle = VehicleKind.SUBWAY)))
        val bus = later.copy(legs = listOf(ride.copy(vehicle = VehicleKind.BUS)))
        val cancelled = metro.copy(cancelled = true)
        val plan = TransitPlan(listOf(direct, cancelled, metro, bus))
        val modes = setOf(VehicleKind.SUBWAY, VehicleKind.BUS)
        val search = TransitSearch(plan, change.start, arriveBy = false, fewerTransfers = false, preferredModes = modes)
        assertEquals(listOf(metro, bus, direct, cancelled), search.results.itineraries)
        assertEquals(listOf(metro, direct, cancelled, bus), search.copy(time = metro.end, arriveBy = true).results.itineraries)
        assertFalse(search.preferredModesMissing)
        val tram = search.copy(preferredModes = setOf(VehicleKind.TRAM))
        assertEquals(plan, tram.results)
        assertTrue(tram.preferredModesMissing)
        assertEquals(plan, search.copy(preferredModes = emptySet()).results)
        // With "fewer transfers" on too, it orders the trips within both groups.
        assertEquals(listOf(bus, metro, direct, cancelled), search.copy(fewerTransfers = true).results.itineraries)
    }

    @Test
    fun `asks the gateway for a plan`() {
        val q = planQuery(
            TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199), time = ms("2026-11-23T07:30:00Z"), arriveBy = true),
            "de",
        ).toMap()
        assertEquals("50.943000,6.958300", q["fromPlace"])
        assertEquals("true", q["arriveBy"])
        assertEquals("2026-11-23T07:30:00Z", q["time"])
        assertEquals("900", q["maxPreTransitTime"])
        assertEquals("de", q["language"])
        assertNull(q["pedestrianProfile"])
        assertEquals("WHEELCHAIR", planQuery(TransitQuery(LngLat(6.9, 50.9), LngLat(6.8, 51.2), wheelchair = true), "en").toMap()["pedestrianProfile"])
    }

    @Test
    fun `local and regional transport only leaves out long-distance trains and coaches`() {
        val trip = TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199))
        assertNull(planQuery(trip, "en").toMap()["transitModes"])
        val modes = planQuery(trip.copy(regionalOnly = true), "en").toMap()["transitModes"]!!.split(",")
        assertTrue("REGIONAL_RAIL" in modes && "SUBURBAN" in modes && "BUS" in modes && "TRAM" in modes)
        for (m in listOf("HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL", "COACH", "AIRPLANE", "RAIL", "TRANSIT")) assertFalse(m, m in modes)
        // a page of the plan keeps it
        assertEquals(modes.joinToString(","), planQuery(trip.copy(regionalOnly = true, cursor = "abc"), "en").toMap()["transitModes"])
    }

    @Test
    fun `keeps the long walks of a retried plan when paging`() {
        val from = LngLat(13.4, 52.47)
        val to = LngLat(13.32, 52.45)
        assertEquals("2700", planQuery(TransitQuery(from, to, longWalk = true), "en").toMap()["maxPostTransitTime"])
        val page = planQuery(TransitQuery(from, to, cursor = "long:abc"), "en").toMap()
        assertEquals("abc", page["pageCursor"])
        assertEquals("2700", page["maxPreTransitTime"])
    }

    @Test
    fun `a plan without connections is asked for again with longer walks, and its pages keep them`() = runTest {
        val http = FakeHttp()
        http.on("/api/transit/v6/plan") { request ->
            val long = request.query.toMap()["maxPreTransitTime"] == "2700"
            if (long) ok(fixture("transit/plan-koeln-duesseldorf.json")) else ok("""{"itineraries":[],"direct":[]}""")
        }
        val trip = TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199), filters = TransitFilters(excludedModes = setOf(VehicleKind.BUS)))
        val api = TransitApi(http) { "en" }
        val plan = api.plan(trip)
        assertEquals(2, http.to("/api/transit/v6/plan").size)
        assertEquals(3, plan.itineraries.size)
        assertTrue(plan.laterCursor!!.startsWith("long:LATER|"))
        // the page after it is asked with the long walks, and so is the one after that
        val second = api.plan(trip.copy(cursor = plan.laterCursor))
        assertEquals("2700", http.requests.last().query.toMap()["maxPreTransitTime"])
        assertTrue(second.laterCursor!!.startsWith("long:LATER|"))
        assertTrue(second.earlierCursor!!.startsWith("long:EARLIER|"))
        api.plan(trip.copy(cursor = second.laterCursor))
        assertEquals("2700", http.requests.last().query.toMap()["maxPreTransitTime"])
        for (request in http.requests) {
            val modes = request.query.toMap().getValue("transitModes")
            assertTrue("REGIONAL_RAIL" in modes && "BUS" !in modes && "COACH" !in modes)
        }
        // … while the pages of an ordinary plan keep their cursors as they come
        val server = FakeHttp()
        server.on("/api/transit/v6/plan") { ok(fixture("transit/plan-koeln-duesseldorf.json")) }
        val plain = TransitApi(server) { "en" }.plan(TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199), cursor = "LATER|x"))
        assertTrue(plain.laterCursor!!.startsWith("LATER|"))
        assertEquals("900", server.requests.last().query.toMap()["maxPreTransitTime"])
    }

    @Test
    fun `no walk between two stops in a closed area`() = runTest {
        val http = FakeHttp()
        setServedRegion(BUILT_IN_REGION.copy(countries = setOf("am")))
        try {
            TransitApi(http) { "en" }.plan(TransitQuery(LngLat(44.955, 39.79), LngLat(44.956, 39.791)))
            fail("a walk in the enclave")
        } catch (e: TransitException) {
            assertTrue(e.noRoute)
        } finally {
            setServedRegion(BUILT_IN_REGION)
        }
        assertEquals(0, http.requests.size)
    }

    // port of motis.test.ts "shared bikes and scooters"
    @Test
    fun `the transit tab's time asks for one connection in the next half hour`() {
        val quick = planQuery(TransitQuery(LngLat(6.9, 50.9), LngLat(6.8, 51.2), quick = true), "en").toMap()
        assertEquals("1", quick["numItineraries"])
        assertEquals("1800", quick["searchWindow"])
        assertEquals("5", planQuery(TransitQuery(LngLat(6.9, 50.9), LngLat(6.8, 51.2)), "en").toMap()["numItineraries"])
    }

    @Test
    fun `direct rentals keep each operator and both walks without asking for connections`() = runTest {
        val http = FakeHttp()
        http.on("/api/transit/v6/plan") {
            ok(
                """{"direct":[
                    {"duration":1662,"legs":[{"mode":"WALK","duration":253},
                        {"mode":"RENTAL","duration":1193,"rental":{"providerId":"a","systemName":"A","formFactor":"BICYCLE","propulsionType":"ELECTRIC_ASSIST"}},
                        {"mode":"WALK","duration":216}]},
                    {"duration":1300,"legs":[{"mode":"WALK"},{"mode":"RENTAL","rental":{"providerId":"b","systemName":"B","formFactor":"SCOOTER_STANDING"}},{"mode":"WALK"}]},
                    {"legs":[{"mode":"RENTAL","rental":{"formFactor":"CAR"}}]},
                    {"legs":[{"mode":"WALK"}]}]}""",
            )
        }
        val rides = TransitApi(http) { "en" }.directRentals(LngLat(11.56, 48.14), LngLat(11.5564, 48.1768)).itineraries
        val params = http.requests.single().query.toMap()
        assertEquals("48.140000,11.560000", params["fromPlace"])
        assertEquals("48.176800,11.556400", params["toPlace"])
        assertEquals("", params["preTransitModes"])
        assertEquals("", params["postTransitModes"])
        assertEquals("RENTAL", params["directModes"])
        assertEquals("3600", params["maxDirectTime"])
        assertEquals("1", params["credits"])
        assertEquals(listOf("B", "A"), rides.map { it.legs[1].rentalSystem })
        assertEquals(2, rides.distinctBy { it.id }.size)
        assertEquals(listOf(253.0, 1193.0, 216.0), rides.last().legs.map { it.durationS })
        assertTrue(rides.last().legs[1].rentalElectric)
        assertNull(itineraryFare(rides.last()))
    }

    @Test
    fun `asks MOTIS for rental legs only when wanted, never in a wheelchair`() {
        val from = LngLat(13.41, 52.52)
        val to = LngLat(13.39, 52.5)
        val shared = planQuery(TransitQuery(from, to, sharing = true), "en").toMap()
        assertEquals("WALK,RENTAL", shared["preTransitModes"])
        assertEquals("WALK,RENTAL", shared["postTransitModes"])
        assertEquals("WALK,RENTAL", shared["directModes"])
        assertEquals("1200", shared["maxDirectTime"])
        assertEquals("1", shared["credits"])
        val plain = planQuery(TransitQuery(from, to), "en").toMap()
        assertNull(plain["preTransitModes"])
        assertNull(plain["credits"])
        assertEquals("WALK", plain["directModes"])
        val wheelchair = planQuery(TransitQuery(from, to, sharing = true, wheelchair = true), "en").toMap()
        assertNull(wheelchair["preTransitModes"])
        assertEquals("WHEELCHAIR", wheelchair["pedestrianProfile"])
    }

    @Test
    fun `drives to a park-and-ride car park first, but not in a wheelchair`() {
        val from = LngLat(6.9583, 50.943)
        val to = LngLat(7.0982, 50.7323)
        assertEquals("WALK,CAR", planQuery(TransitQuery(from, to, parkRide = true), "en").toMap()["preTransitModes"])
        // shared vehicles stay possible, the transit service leaves them out at the start
        val shared = planQuery(TransitQuery(from, to, parkRide = true, sharing = true), "en").toMap()
        assertEquals("WALK,RENTAL,CAR", shared["preTransitModes"])
        assertEquals("WALK,RENTAL", shared["postTransitModes"])
        assertNull(planQuery(TransitQuery(from, to, parkRide = true, wheelchair = true), "en").toMap()["preTransitModes"])
    }

    @Test
    fun `asks only for trips that carry bikes with a bike along, and then no shared ones`() {
        val from = LngLat(6.9583, 50.943)
        val to = LngLat(7.0982, 50.7323)
        assertNull(planQuery(TransitQuery(from, to, sharing = true), "en").toMap()["requireBikeTransport"])
        val bike = planQuery(TransitQuery(from, to, sharing = true, bike = true), "en").toMap()
        assertEquals("true", bike["requireBikeTransport"])
        assertNull(bike["preTransitModes"])
        assertEquals("WALK", bike["directModes"])
    }

    @Test
    fun `reads the system, station and the operator's page of a rental leg`() {
        val leg = parseLeg(
            lenientJson.decodeFromString<MotisLeg>(
                """{"mode":"RENTAL","from":{"name":"Alexanderplatz","lat":52.52,"lon":13.41},"to":{"name":"Ziel","lat":52.5,"lon":13.39},
                "duration":720,"startTime":"2026-11-25T13:00:00Z","endTime":"2026-11-25T13:12:00Z","distance":2400,
                "legGeometry":{"points":"","precision":6},
                "rental":{"systemName":"nextbike Berlin","formFactor":"BICYCLE","fromStationName":"Alexanderplatz","rentalUriWeb":"https://nxtb.it/p/1"}}""",
            ),
        )
        assertEquals(LegKind.RENTAL, leg.kind)
        assertEquals("nextbike Berlin", leg.rentalSystem)
        assertEquals("Alexanderplatz", leg.rentalStation)
        assertEquals("https://nxtb.it/p/1", leg.rentalUrl)
        assertEquals(RentalKind.BIKE, rentalKind(leg.rentalFormFactor))
        assertEquals(RentalKind.SCOOTER, rentalKind("SCOOTER_STANDING"))
        assertEquals(RentalKind.SCOOTER, rentalKind("MOPED"))
        assertEquals(RentalKind.CAR, rentalKind("CAR"))
        // an operator's page only over https
        val plain = parseLeg(
            lenientJson.decodeFromString<MotisLeg>(
                """{"mode":"RENTAL","from":{"name":"A","lat":52.52,"lon":13.41},"to":{"name":"B","lat":52.5,"lon":13.39},
                "duration":60,"startTime":"2026-11-25T13:00:00Z","endTime":"2026-11-25T13:01:00Z","legGeometry":{"points":"","precision":6},
                "rental":{"systemName":"X","rentalUriWeb":"http://x","url":"intent://y"}}""",
            ),
        )
        assertNull(plain.rentalUrl)
    }

    @Test
    fun `the exit is a hint on the walk, separate from the platform and any steps warning`() {
        val walk = parseLeg(
            lenientJson.decodeFromString<MotisLeg>(
                """{"mode":"WALK","from":{"description":"S-Bahnsteig Gleis 3"},"nearbyExit":"Alexanderplatz · U5/U8","steps":true}""",
            ),
        )
        assertEquals("3", walk.from.track)
        assertEquals("Alexanderplatz · U5/U8", walk.nearbyExit)
        assertTrue(walk.steps)
        assertNull(parseLeg(MotisLeg(mode = "WALK")).nearbyExit)
    }

    @Test
    fun `a walk of a step-free plan says when it has steps, or when nobody could tell`() {
        fun walk(more: String) = parseLeg(
            lenientJson.decodeFromString<MotisLeg>(
                """{"mode":"WALK","from":{"name":"A","lat":50.94,"lon":6.95},"to":{"name":"B","lat":50.941,"lon":6.951},
                "duration":120,"startTime":"2026-11-28T10:00:00Z","endTime":"2026-11-28T10:02:00Z","legGeometry":{"points":"","precision":6}$more}""",
            ),
        )
        assertTrue(walk(""","steps":true""").steps)
        assertFalse(walk(""","steps":true""").stepsUnchecked)
        assertTrue(walk(""","stepsUnchecked":true""").stepsUnchecked)
        assertFalse(walk(""","stepsUnchecked":true""").steps)
        // known to have steps says more than "unchecked"
        assertFalse(walk(""","steps":true,"stepsUnchecked":true""").stepsUnchecked)
        assertFalse(walk("").steps || walk("").stepsUnchecked)
    }

    @Test
    fun `the walk of the first answer stays when the retry with long walks fails`() = runTest {
        val res = lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/plan-koeln-duesseldorf.json"))
        val first = res.itineraries.first()
        // no connection, but a way on foot
        val walkOnly = res.copy(itineraries = emptyList(), direct = listOf(first.copy(legs = first.legs.take(1))))
        val http = FakeHttp()
        http.on("/api/transit/v6/plan") { request ->
            if (request.query.toMap()["maxPreTransitTime"] == "2700") HttpResponse(503, "")
            else ok(lenientJson.encodeToString(MotisPlanResponse.serializer(), walkOnly))
        }
        val plan = TransitApi(http) { "en" }.plan(TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199)))
        assertTrue(plan.itineraries.isEmpty())
        assertNotNull(plan.walk)
        // without a walk the failure is the answer
        http.on("/api/transit/v6/plan") { request ->
            if (request.query.toMap()["maxPreTransitTime"] == "2700") HttpResponse(503, "")
            else ok("""{"itineraries":[],"direct":[]}""")
        }
        try {
            TransitApi(http) { "en" }.plan(TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199)))
            fail("expected a TransitException")
        } catch (_: TransitException) {
        }
    }

    @Test
    fun `the server names the timetables' publishers, also ones the app wasn't built with`() = runTest {
        val http = FakeHttp()
        val api = TransitApi(http) { "en" }
        val at = LngLat(2.3732, 48.8443)
        // too many publishers for a line: the server's page names them
        assertEquals("", api.credits.value.timetables.line())
        assertEquals("/api/transit/v1/credits", api.credits.value.page)
        assertEquals("", api.credits.value.realtime.line())
        val named = """"timetables":[{"name":"SNCF","licence":"ODbL","url":"https://example.org"},{"licence":"?"}],"realtime":[],"sharing":[{"name":"Vélib","licence":"ODbL"}]"""
        http.on("/api/transit/v6/stoptimes") { ok("""{"stopTimes":[],"credits":{$named,"page":"/api/transit/v1/credits"}}""") }
        http.on("/api/transit/v6/plan") { ok("""{"itineraries":[],"direct":[],"credits":{$named,"page":"//elsewhere.example"}}""") }
        api.board(Place("stop", "Stop", at), BoardQuery())
        assertEquals(TransitCredits(listOf(Credit("SNCF", "ODbL")), emptyList(), listOf(Credit("Vélib", "ODbL")), "/api/transit/v1/credits"), api.credits.value)
        // only a page of the server itself is linked
        api.directRentals(at, at)
        assertEquals(TransitCredits(listOf(Credit("SNCF", "ODbL")), emptyList(), listOf(Credit("Vélib", "ODbL"))), api.credits.value)
        // another server, that doesn't name them yet
        http.on("/api/transit/v6/plan") { ok("""{"itineraries":[],"direct":[]}""") }
        api.planOnce(TransitQuery(at, at))
        assertEquals(TRANSIT_CREDITS, api.credits.value)
    }

    @Test
    fun `shared vehicles are credited to the publishers of those shown`() = runTest {
        val http = FakeHttp()
        val api = TransitApi(http) { "en" }
        val at = LngLat(2.3732, 48.8443)
        fun ride(id: String, credit: String) = """{"legs":[{"mode":"WALK"},{"mode":"RENTAL","rental":{"providerId":"$id","formFactor":"BICYCLE"$credit}}]}"""
        val nextbike = ""","credit":{"name":"nextbike","licence":"CC0","url":"https://www.nextbike.de"}"""
        val paris = ""","credit":{"name":"Ville de Paris","licence":"ODbL 1.0"}"""
        http.on("/api/transit/v6/plan") { ok("""{"direct":[${ride("a", nextbike)},${ride("b", paris)},${ride("c", nextbike)}]}""") }
        val rides = api.directRentals(at, at).itineraries
        val credits = api.credits.value
        assertEquals("nextbike (CC0) · Ville de Paris (ODbL 1.0)", credits.sharingOf(rides).line())
        assertEquals(listOf(Credit("Ville de Paris", "ODbL 1.0")), credits.sharingOf(rides.subList(1, 2)))
        assertEquals(emptyList<Credit>(), credits.sharingOf(emptyList()))
        // a server that doesn't say it on the leg: those of the whole answer
        for (none in listOf("", ""","credit":7""", ""","credit":{"name":" "}""")) {
            http.on("/api/transit/v6/plan") { ok("""{"direct":[${ride("a", nextbike)},${ride("b", none)}]}""") }
            assertEquals(credits.sharing, credits.sharingOf(api.directRentals(at, at).itineraries))
        }
    }

    @Test
    fun `credits this app can't read don't cost the plan`() = runTest {
        val http = FakeHttp()
        val api = TransitApi(http) { "en" }
        val plan = fixture("transit/plan-koeln-duesseldorf.json")
        suspend fun creditsWith(sent: String): TransitCredits {
            http.on("/api/transit/v6/plan") { ok(plan.replaceFirst("{", """{"credits":$sent,""")) }
            assertEquals(3, api.planOnce(TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199))).itineraries.size)
            return api.credits.value
        }
        for (sent in listOf("null", "[]", "7", """{"timetables":["SNCF"]}""", """{"timetables":{"name":"SNCF"}}""", """{"timetables":[null,{"name":{"a":1}},{"name":" "}]}""")) {
            assertEquals(sent, TRANSIT_CREDITS, creditsWith(sent))
        }
        // the name counts, whatever became of the licence; without realtime and vehicles' feeds the app's own
        val named = creditsWith("""{"timetables":[{"name":"SNCF","licence":{"name":"ODbL"}}],"page":7}""")
        assertEquals(TransitCredits(listOf(Credit("SNCF", "")), TRANSIT_CREDITS.realtime, TRANSIT_CREDITS.sharing), named)
        assertEquals("SNCF", named.timetables.line())
    }

    @Test
    fun `an answer of the 400s is no connection, a rate limit and anything else a failure to try again`() = runTest {
        val http = FakeHttp()
        val api = TransitApi(http) { "en" }
        val q = TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199))
        http.on("/api/transit/v6/plan") { HttpResponse(422, "{}") }
        try {
            api.plan(q)
            fail("expected a TransitException")
        } catch (e: TransitException) {
            assertTrue(e.noRoute)
        }
        // the transit service's own "too many plans, try later": of this phone, and of everyone
        http.on("/api/transit/v6/plan") { HttpResponse(429, "{}") }
        try {
            api.plan(q)
            fail("expected a TransitException")
        } catch (e: TransitException) {
            assertFalse(e.noRoute)
            assertTrue(e.tooManyRequests)
        }
        http.on("/api/transit/v6/plan") { HttpResponse(503, "{}") }
        try {
            api.plan(q)
            fail("expected a TransitException")
        } catch (e: TransitException) {
            assertFalse(e.noRoute)
            assertTrue(e.busy)
        }
        http.on("/api/transit/v6/plan") { HttpResponse(502, "") }
        try {
            api.plan(q)
            fail("expected a TransitException")
        } catch (e: TransitException) {
            assertFalse(e.noRoute)
            assertFalse(e.busy)
        }
        http.on("/api/transit/v6/plan") { throw ApiException("no connection") }
        try {
            api.plan(q)
            fail("expected a TransitException")
        } catch (e: TransitException) {
            assertFalse(e.noRoute)
        }
    }

    @Test
    fun `selected departure uses the raw trip id and matches the scheduled call on a loop`() = runTest {
        val http = FakeHttp()
        val row = departures("stoptimes-koeln-hbf").first().copy(expected = ms("2026-11-20T17:55:00Z"))
        http.on("/api/transit/v6/trip") {
            ok(
                """{"legs":[{"tripId":"earlier-through-service","realTime":true,
                  "from":{"name":"Köln Hbf","stopId":"de_de:05315:11201","scheduledDeparture":"2026-11-20T17:10:00Z"},
                  "intermediateStops":[
                    {"name":"Skipped","cancelled":true},
                    {"name":"Köln Hbf","stopId":"platform-3","parentId":"de_de:05315:11201","scheduledTrack":"2","track":"3",
                     "scheduledArrival":"2026-11-20T17:49:00Z","arrival":"2026-11-20T17:53:00Z","arrivalTimestampReason":"OBSERVED",
                     "scheduledDeparture":"2026-11-20T17:50:00Z","departure":"2026-11-20T17:55:00Z","departureTimestampReason":"PREDICTED"}],
                  "to":{"name":"Hennef Bf","arrival":"2026-11-20T18:20:00Z","scheduledArrival":"2026-11-20T18:20:00Z","arrivalTimestampReason":"NO_RT_DATA"}
                }]}""",
            )
        }
        val api = TransitApi(http) { "de" }
        val trip = requireNotNull(api.trip(row))
        assertEquals(mapOf("tripId" to "20261120_18:29_de_3485715792", "language" to "de"), http.to("/api/transit/v6/trip").single().query.toMap())
        assertEquals(listOf("Köln Hbf", "Skipped", "Köln Hbf", "Hennef Bf"), trip.calls.map { it.stop.name })
        assertEquals(2, trip.boarding)
        assertTrue(trip.calls[1].stop.cancelled)
        val boarding = trip.calls[trip.boarding]
        assertTrue(boarding.stop.trackChanged)
        assertEquals(CallTime(ms("2026-11-20T17:49:00Z"), ms("2026-11-20T17:53:00Z"), true), boarding.arrival)
        assertEquals(CallTime(row.scheduled, row.expected, false), boarding.departure)
        assertEquals(CallTime(ms("2026-11-20T18:20:00Z"), null, false), trip.calls.last().arrival)
        assertNull(api.trip(row.copy(stationId = "other-station")))
        assertNull(api.trip(row.copy(scheduled = row.expected)))
    }

    @Test
    fun `knows from which day on a timetable is missing`() = runTest {
        val http = FakeHttp()
        val api = TransitApi(http) { "en" }
        val at = LngLat(9.19, 45.46)
        val day = LocalDate.parse("2027-01-01")
        http.on("/api/transit/v6/stoptimes") { ok("""{"stopTimes":[],"noTimetable":{"from":"2027-01-01","partly":true}}""") }
        val stop = Place("stop", "Duomo", at)
        assertEquals(NoTimetable(day, partly = true), api.board(stop, BoardQuery()).noTimetable)
        // a day this app can't read costs only the note
        http.on("/api/transit/v6/stoptimes") { ok("""{"stopTimes":[],"noTimetable":{"from":"soon"}}""") }
        assertNull(api.board(stop, BoardQuery()).noTimetable)
        // a station whose own stops have none, but trains further out
        val trains = fixture("transit/stoptimes-koeln-hbf.json")
        http.on("/api/transit/v6/stoptimes") {
            ok(if ("radius" to "150" in it.query) """{"stopTimes":[],"noTimetable":{"from":"2027-01-01"}}""" else trains)
        }
        val station = Place("stop", "Köln Hbf", LngLat(6.9589, 50.9432), category = "railway=station")
        assertEquals(NoTimetable(day, partly = true), api.board(station, BoardQuery()).noTimetable)
        // a trip: the second question, with long walks, has the same
        http.on("/api/transit/v6/plan") { ok("""{"itineraries":[],"direct":[],"noTimetable":{"from":"2027-01-01"}}""") }
        assertEquals(NoTimetable(day), api.plan(TransitQuery(at, at)).noTimetable)
    }

    @Test
    fun `asks for a board's kind, time and arrivals`() = runTest {
        val http = FakeHttp()
        http.on("/api/transit/v6/stoptimes") { ok(fixture("transit/stoptimes-koeln-hbf.json")) }
        val api = TransitApi(http) { "de" }
        val station = Place("stop", "Köln Hbf", LngLat(6.9589, 50.9432), category = "railway=station")
        suspend fun asked(query: BoardQuery): Map<String, String> {
            assertEquals(8, api.board(station, query).rows.size)
            return http.to("/api/transit/v6/stoptimes").last().query.toMap()
        }
        val plain = mapOf("center" to "50.943200,6.958900", "radius" to "150", "n" to "60", "language" to "de")
        assertEquals(plain, asked(BoardQuery()))
        assertEquals(
            plain + mapOf("n" to "150", "time" to "2026-11-20T17:50:00Z", "mode" to "TRAM", "arriveBy" to "true", "direction" to "LATER"),
            asked(BoardQuery(arrivals = true, time = ms("2026-11-20T17:50:00Z"), kind = VehicleKind.TRAM, n = 150)),
        )
        // each kind is asked for by the modes that make it
        for ((kind, modes) in MODES_OF) assertEquals(setOf(kind), modes.split(",").map(::vehicleKind).toSet())
        assertEquals(VehicleKind.entries.toSet(), MODES_OF.keys)
    }

    @Test
    fun `a station can find its platforms further out without picking up other stops`() = runTest {
        val http = FakeHttp()
        val api = TransitApi(http) { "en" }
        val station = Place("station", "Dublin Connolly", LngLat(-6.2471357, 53.3527247), category = "railway=station")
        val path = "/api/transit/v6/stoptimes"
        val local = """{"stopTimes":[]}"""
        val trains = """{"stopTimes":[
            {"mode":"REGIONAL_RAIL","place":{"name":"Connolly","arrival":"2026-11-20T17:55:00Z"}},
            {"mode":"BUS","place":{"name":"Connolly"}},
            {"mode":"SUBURBAN","place":{"name":"Dublin Pearse"}}]}"""
        http.on(path) { ok(if (it.query.toMap()["radius"] == "150") local else trains) }
        val query = BoardQuery(arrivals = true, time = ms("2026-11-20T17:50:00Z"), n = 150)
        val board = api.board(station, query)
        assertEquals(ms("2026-11-20T17:55:00Z"), board.rows.single().expected)
        val (near, further) = http.requests.map { it.query.toMap() }
        assertEquals("150", near["radius"])
        assertEquals(near + mapOf("radius" to "250", "mode" to MODES_OF.getValue(VehicleKind.TRAIN)), further)
        http.requests.clear()
        for (other in listOf("highway=bus_stop", "railway=stop", "railway=tram_stop", "public_transport=station")) {
            assertTrue(api.board(station.copy(category = other), query).rows.isEmpty())
        }
        assertTrue(api.board(station, query.copy(kind = VehicleKind.BUS)).rows.isEmpty())
        assertEquals(List(5) { "150" }, http.requests.map { it.query.toMap()["radius"] })
    }

    @Test
    fun `a station building keeps the local board if looking further fails`() = runTest {
        val http = FakeHttp()
        val api = TransitApi(http) { "en" }
        val station = Place("station", "Central", LngLat(2.0, 48.0), category = "building=train_station")
        http.on("/api/transit/v6/stoptimes") {
            if (it.query.toMap()["radius"] == "150") ok("""{"stopTimes":[{"mode":"BUS","displayName":"42"}]}""")
            else HttpResponse(503, "")
        }
        assertEquals("42", api.board(station, BoardQuery()).rows.single().line)
        assertEquals(2, http.requests.size)
        // After the card has found trains, let it keep its previous board and show the error.
        val refresh = runCatching { api.board(station, BoardQuery(wider = true)) }
        assertTrue(refresh.exceptionOrNull() is TransitException)
    }

    @Test
    fun `an arrival has its own times, where it comes from and its call of the trip`() {
        val json = """{"stopTimes":[{"tripId":"t","mode":"HIGHSPEED_RAIL","displayName":"42","tripShortName":"000104","realTime":true,
            "headsign":"Basel SBB","tripFrom":{"name":"Amsterdam Centraal"},"place":{"name":"Köln Hbf","stopId":"k",
            "scheduledArrival":"2026-11-20T17:49:00Z","arrival":"2026-11-20T17:53:00Z",
            "scheduledDeparture":"2026-11-20T17:55:00Z","departure":"2026-11-20T17:55:00Z"}}]}"""
        val res = lenientJson.decodeFromString<MotisStopTimesResponse>(json)
        val row = parseDepartures(res, arrival = true).single()
        assertEquals(listOf(ms("2026-11-20T17:49:00Z"), ms("2026-11-20T17:53:00Z")), listOf(row.scheduled, row.expected))
        assertEquals(4, row.delayMin)
        assertEquals("Amsterdam Centraal", row.origin)
        // the filter knows the train by its class, not by its number
        assertEquals("ICE 104" to "ICE", row.line to row.service)
        assertEquals(ms("2026-11-20T17:55:00Z"), parseDepartures(res).single().scheduled)
        assertEquals("S 12", departures("stoptimes-koeln-hbf").first().service)
        val trip = lenientJson.decodeFromString<MotisItinerary>(
            """{"legs":[{"from":{"name":"A","stopId":"a"},"intermediateStops":[{"name":"Köln Hbf","stopId":"k","scheduledArrival":"2026-11-20T17:49:00Z"}],"to":{"name":"B","stopId":"b"}}]}""",
        )
        assertEquals(1, tripStops(trip, row)?.boarding)
        assertNull(tripStops(trip, row.copy(arrival = false)))
    }
}

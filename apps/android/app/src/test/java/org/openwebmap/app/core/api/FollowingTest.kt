package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import java.time.Instant

/** The recorded trip from Köln to Düsseldorf: RB 48 (17:52 to 17:54), two minutes on foot, ICE 118 (17:58 to 18:24). */
class FollowingTest {
    private val answer = lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/plan-koeln-duesseldorf.json"))
    private val trip = parseItinerary(answer.itineraries[0])
    private val query = TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199), chances = true, missedChanges = true)

    private fun at(time: String) = Instant.parse("2026-11-20T$time:00Z").toEpochMilli()

    /** The trip's rides as the service sends them, `late` minutes behind. */
    private fun live(vararg late: Long): List<TransitLeg> = trip.legs.filter { it.kind == LegKind.TRANSIT }.zip(late.toList()).map { (leg, min) ->
        leg.copy(start = leg.start + min * 60_000, end = leg.end + min * 60_000, realTime = true, departureLive = null, arrivalLive = null, departureDelayMin = min.toInt(), arrivalDelayMin = min.toInt(), shape = emptyList())
    }

    private fun step(time: String, vararg late: Long, said: Said? = null): String =
        when (val step = stepAt(ridesOf(withLive(trip, live(*late))), at(time), Known(said))) {
            is TripStep.Board -> "take ${step.ride.name}"
            is TripStep.Alight -> listOfNotNull("off ${step.ride.name}", step.next?.let { "then ${it.name}" }).joinToString(", ")
            TripStep.Walk -> "walk"
        }

    @Test
    fun `the next step by the clock`() {
        assertEquals("take RB 48", step("17:45", 0, 0))
        assertEquals("off RB 48, then ICE 118", step("17:53", 0, 0))
        assertEquals("take ICE 118", step("17:55", 0, 0))
        assertEquals("off ICE 118", step("18:00", 0, 0))
        assertEquals("walk", step("18:25", 0, 0))
        // late: still in it, and the next one left without them
        assertEquals("off RB 48, then ICE 118", step("17:58", 6, 0))
        assertEquals("take ICE 118", step("18:05", 6, 0))
        // the clock can't know that they missed it
        assertEquals("take ICE 118", step("18:00", 0, 0, said = Said(1, aboard = false)))
        // nor that they caught it all the same
        assertEquals("off ICE 118", step("18:05", 6, 0, said = Said(1, aboard = true)))
    }

    @Test
    fun `a train that leaves out their stop still carries them`() {
        val skips = withLive(trip, live(0, 0).let { listOf(it[0].copy(to = it[0].to.copy(cancelled = true)), it[1]) })
        val rides = ridesOf(skips)
        assertEquals(BrokenRide(rides[0], Lost.SKIPS), brokenAt(rides))
        // (also when it should have been there)
        for (time in listOf("17:53", "17:56")) assertEquals(TripStep.Alight(rides[0], rides[1]), stepAt(rides, at(time)))
        assertEquals(TripStep.Board(rides[0]), stepAt(rides, at("17:45")))
        // no "get off" there
        val moment = FollowedTrip(skips, "", "").at(at("17:53"))
        assertTrue(moment.stuck)
        assertEquals(listOf(News.LOST), moment.news(at("17:53")).map { it.what })
    }

    @Test
    fun `what they were told stays for a minute more or less`() {
        fun broken(late: Long, warned: Int?) = brokenAt(ridesOf(withLive(trip, live(late, 0))), Known(warned = warned))?.why
        assertEquals(listOf(null, Lost.WILL_MISS, null), listOf(broken(2, null), broken(1, 1), broken(0, 1)))
    }

    @Test
    fun `a suggestion is about what they say now, and for as long as its train is there`() {
        val answer = FollowAnswer(live(3, 0), TransitPlan(listOf(trip)), own = false, at = 0)
        val followed = FollowedTrip(trip, "", "", null, answer)
        // out of the first one, from two minutes before it leaves, they may have caught it
        assertEquals(listOf(null, 1), listOf("17:56", "17:57").map { followed.at(at(it)).maybeOn?.index })
        assertEquals(trip.id, followed.at(at("17:45")).way?.id)
        assertNull(followed.at(at("17:54")).way)
        // (in that train it lasts until where they get off)
        assertEquals(trip.id, followed.copy(answer = answer.copy(aboard = true)).at(at("17:54")).way?.id)
        val said = followed.copy(said = Said(0, aboard = false)).at(at("17:56"))
        assertEquals(Lost.MISSED, said.why)
        assertNull(said.way)
        assertFalse(said.none)
        // one that is only late has not left without them
        val late = FollowedTrip(trip, "", "", Said(0, aboard = false), answer.copy(rides = live(10, 0)))
        assertTrue(late.waitsForLate(at("17:53")))
        assertEquals(Lost.WILL_MISS, late.at(at("17:53")).why)
    }

    @Test
    fun `a way is open until one has to set off for it`() {
        // ten minutes on foot to its train at 17:52
        val far = trip.copy(start = at("17:42"), legs = trip.legs.mapIndexed { i, leg -> if (i == 0) leg.copy(start = at("17:42")) else leg })
        val answer = FollowAnswer(live(0, 0), TransitPlan(listOf(far)), own = false, at = 0)
        // (a minute for the clocks)
        assertEquals(listOf(far.id, far.id, null, null), listOf("17:41", "17:42", "17:43", "17:50").map { answer.otherWay(needed = true, at(it))?.id })
        // in its first train already: until where they get off
        assertEquals(far.id, answer.copy(own = true, aboard = true, known = mapOf(far.id to TripChances(null, true)), plan = TransitPlan(listOf(trip, far))).otherWay(needed = false, at("17:53"))?.id)
    }

    @Test
    fun `stranded near the destination they walk, and without a connection the way on stays`() {
        val walk = trip.copy(id = "walk", legs = trip.legs.take(1))
        val stranded = FollowAnswer(live(0, 0), TransitPlan(listOf(trip), walk), own = false, at = 0)
        assertEquals(trip.id, stranded.otherWay(needed = true, at("17:45"))?.id)
        // both, whichever is sooner
        assertEquals("walk", stranded.walk?.id)
        assertNull(stranded.otherWay(needed = true, at("18:30")))
        assertFalse(stranded.copy(plan = TransitPlan(emptyList(), walk)).none)
        assertNull(stranded.copy(own = true).walk)
        // later without a connection: they may still be where they were
        val said = Said(1, aboard = false)
        val later = FollowedTrip(trip, "", "", said, stranded.copy(said = said)).at(walk.end + 3_600_000)
        assertEquals(walk.end + 3_600_000 + (walk.durationS * 1000).toLong(), later.walk?.end)
        // it is shown first when the next train leaves in the morning, and doesn't wait for the trains' chances
        fun waits(min: Int, pending: Boolean = false): TripMoment {
            val ms = min * 60_000L
            val next = trip.copy(start = trip.start + ms, end = trip.end + ms, legs = trip.legs.map { it.copy(start = it.start + ms, end = it.end + ms) })
            return FollowedTrip(trip, "", "", said, stranded.copy(said = said, plan = TransitPlan(listOf(next), walk), pending = pending)).at(at("18:00"))
        }
        assertEquals(listOf(false to trip.id, true to trip.id), listOf(30, 600).map { waits(it).run { walkFirst to way?.id } })
        // (one that leaves soon is on its way to the page: they would set off on foot)
        assertEquals(listOf(null, "walk"), listOf(30, 600).map { waits(it, pending = true).walk?.id })
        // (it is the train that leaves then, however long the walk to it is)
        val far = waits(70).way!!.let { it.copy(start = at("18:01")) }
        assertTrue(FollowedTrip(trip, "", "", said, stranded.copy(said = said, plan = TransitPlan(listOf(far), walk))).at(at("18:00")).walkFirst)
        // got off for the next one, which hasn't left yet
        val inIt = stranded.copy(plan = TransitPlan(listOf(trip.copy(legs = trip.legs.drop(1)))), aboard = true)
        assertEquals(listOf(trip.id, null), listOf("17:58", "18:00").map { inIt.otherWay(needed = true, at(it))?.id })
        // (a better way than one that works ends where they would have got off)
        val better = inIt.copy(own = true, known = mapOf(trip.id to TripChances(null, true)), plan = TransitPlan(listOf(trip) + inIt.plan!!.itineraries))
        assertEquals(listOf(trip.id, null), listOf("17:54", "17:56").map { better.otherWay(needed = false, at(it))?.id })
    }

    @Test
    fun `nobody is sent to the platform of a train that they can't take`() {
        fun moved(leg: TransitLeg) = leg.copy(from = leg.from.copy(track = "7", trackChanged = true))
        fun news(time: String, legs: List<TransitLeg>) = FollowedTrip(withLive(trip, legs), "", "").at(at(time)).news(at(time)).map { it.what }
        assertEquals(listOf(News.PLATFORM), news("17:45", live(0, 0).let { listOf(moved(it[0]), it[1]) }))
        assertEquals(listOf(News.LOST), news("17:45", live(0, 0).let { listOf(moved(it[0]).copy(cancelled = true), it[1]) }))
        assertEquals(listOf(News.LOST), news("17:59", live(4, 0).let { listOf(it[0], moved(it[1])) }))
        // the next one is cancelled: only when what they take instead starts with the same train
        val broken = withLive(trip, live(0, 0).let { listOf(moved(it[0]), it[1].copy(cancelled = true)) })
        fun news(way: List<TransitLeg>?): List<News> {
            val plan = TransitPlan(listOfNotNull(way?.let { trip.copy(id = "way", legs = it) }))
            val followed = FollowedTrip(broken, "", "", null, FollowAnswer(null, plan, own = false, at = 0))
            return followed.at(at("17:45")).news(at("17:45")).map { it.what }
        }
        assertEquals(listOf(News.LOST), news(trip.legs.drop(3)))
        assertEquals(listOf(News.LOST, News.PLATFORM), news(trip.legs.dropLast(1)))
        assertEquals(listOf(News.LOST, News.PLATFORM), news(null))
        // back to the timetable's platform: said to who was sent to another one, and only to them
        fun back(ride: Int, realTime: Boolean = true): List<String> {
            val legs = live(0, 0).map { it.copy(from = it.from.copy(track = "7"), realTime = realTime) }
            return FollowedTrip(withLive(trip, legs), "", "").at(at("17:45")).news(at("17:45"), setOf(TripNews(News.PLATFORM, "$ride 99"))).map { it.about }
        }
        assertEquals(listOf(listOf("0 7"), emptyList()), listOf(back(0), back(1)))
        // (nor when only the live data is gone for a while: then nobody knows)
        assertEquals(emptyList<String>(), back(0, realTime = false))
    }

    @Test
    fun `where they get off is said again when that is much later`() {
        val stop = trip.legs.last { it.kind == LegKind.TRANSIT }.to.name
        fun later(time: String, late: Long, said: Said? = null, first: Long = 0) =
            FollowedTrip(withLive(trip, live(first, late)), "", "", said).offLater(at(time))?.about?.substringAfter(' ')
        // the train is held at 18:22, two minutes before it is there: for a minute, or for twelve
        assertEquals(listOf(null, stop), listOf(1L, 12L).map { later("18:22", it) })
        // they aren't in it
        assertEquals(stop, later("18:22", 0, Said(1, aboard = false)))
        // the one before is behind them
        assertEquals(stop, later("17:55", 0))
        // the first one hasn't come yet
        assertEquals("Köln Messe/Deutz Bf", later("17:52", 0, first = 1))
    }

    @Test
    fun `who was sent to another platform stays there while the live data is gone`() {
        fun at(track: String, changed: Boolean = false, realTime: Boolean = false): (TransitLeg) -> TransitLeg =
            { leg -> if (leg.kind == LegKind.TRANSIT) leg.copy(from = leg.from.copy(track = track, trackChanged = changed), realTime = realTime, departureLive = null) else leg }
        fun way(platform: (TransitLeg) -> TransitLeg) = trip.copy(legs = trip.legs.map(platform))
        fun answer(platform: (TransitLeg) -> TransitLeg) = FollowAnswer(live(0, 0).map(platform), TransitPlan(listOf(way(platform))), own = true, at = 0)
        fun tracks(answer: FollowAnswer) = (answer.rides!! + answer.plan!!.itineraries[0].legs).filter { it.kind == LegKind.TRANSIT }.map { it.from.track to it.from.trackChanged }.distinct()
        fun FollowedTrip.then(platform: (TransitLeg) -> TransitLeg) = copy(answer = answer(platform).holding(this))
        fun FollowedTrip.tracks() = tracks(answer!!)
        val moved = FollowedTrip(trip, "", "").then(at("99", changed = true, realTime = true))
        // however long, and on the other ways too
        assertEquals(listOf("99" to true), moved.then(at("7")).then(at("7")).tracks())
        // also when that was known before they followed it
        assertEquals(listOf("99" to true), FollowedTrip(way(at("99", changed = true)), "", "").then(at("7")).tracks())
        assertEquals(listOf("7" to false), FollowedTrip(trip, "", "").then(at("7")).tracks())
        // but not when it is moved once more, or back
        assertEquals(listOf("5" to true), moved.then(at("5", changed = true)).tracks())
        assertEquals(listOf("7" to false), moved.then(at("7")).then(at("7", realTime = true)).then(at("7")).tracks())
        // (their own train goes before what a plan of a moment before said of it)
        val back = moved.copy(answer = moved.answer!!.copy(rides = live(0, 0).map(at("7", realTime = true))))
        assertEquals(listOf("7" to false), back.then(at("7")).tracks())
    }

    @Test
    fun `on another way they get off where that says`() {
        // (the ICE doesn't stop in Düsseldorf; the way on leaves it one stop earlier)
        val skips = withLive(trip, live(0, 0).let { listOf(it[0], it[1].copy(to = it[1].to.copy(cancelled = true))) })
        val sooner = trip.legs.last { it.kind == LegKind.TRANSIT }.let { it.copy(end = at("18:10"), to = it.to.copy(name = "Leverkusen")) }
        val way = trip.copy(id = "way", legs = listOf(sooner, trip.legs.last()))
        val followed = FollowedTrip(skips, "", "", null, FollowAnswer(null, TransitPlan(listOf(way)), own = false, at = at("18:06"), aboard = true))
        fun news(time: String) = followed.at(at(time)).news(at(time)).map { "${it.what} ${it.about}" }
        assertEquals(listOf("LOST 1 SKIPS"), news("18:06"))
        assertEquals(listOf("GET_OFF ${sooner.ride?.tripId} Leverkusen", "LOST 1 SKIPS"), news("18:07"))
        assertEquals(at("18:07"), followed.nextChange(at("18:06")))
    }

    @Test
    fun `long before they leave it asks seldom`() {
        val followed = FollowedTrip(trip, "", "")
        assertEquals(listOf(30L, 20L), listOf("08:00", "16:00").map { followed.nextAskMs(at(it)) / 60_000 })
        assertTrue(followed.isFar(at("16:19")))
        assertFalse(followed.isFar(at("16:20")))
        assertEquals(3L, followed.nextAskMs(at("16:20")) / 60_000)
    }

    @Test
    fun `what is known of a way stays when they get off the first train of it`() {
        val inIt = trip.copy(id = "in", legs = trip.legs.drop(1))
        val short = inIt.copy(legs = inIt.legs.dropLast(2))
        // (off the RB 48 and home, or on with the ICE: told apart by where one gets off)
        val ids = TransitPlan(listOf(short, inIt, inIt.copy(legs = inIt.legs.take(1).map { it.copy(ride = it.ride?.copy(toParentId = "further")) }))).apart().itineraries.map { it.id }
        assertEquals(3, ids.toSet().size)
        val before = FollowAnswer(live(6, 0), TransitPlan(listOf(inIt)), own = true, at = 0, aboard = true, known = mapOf("in" to TripChances(null, true)), knownAt = 1)
        val out = trip.copy(id = "out", legs = trip.legs.takeLast(2))
        val after = FollowAnswer(live(6, 0), TransitPlan(listOf(out)), own = false, at = 0)
        assertEquals(true, after.keeping(before).known["out"]?.recommended)
        assertTrue(after.copy(said = Said(0, false)).keeping(before).known.isEmpty())
        assertTrue(after.keeping(before.copy(aboard = false)).known.isEmpty())
        // and on a way that starts in it, they sit in it
        assertEquals(Said(0, aboard = true), FollowedTrip(trip, "", "", null, before).taking(inIt).said)
        assertNull(FollowedTrip(trip, "", "", null, after).taking(out).said)
    }

    @Test
    fun `how sure an arrival is goes with its times, and a suggestion when its way loses`() {
        fun later(way: TransitItinerary, min: Long) = way.copy(end = way.end + min * 60_000, legs = way.legs.map { it.copy(end = it.end + min * 60_000) })
        val other = trip.copy(id = "other", legs = trip.legs.drop(2))
        val its = TripChances(Chances(1, 2), recommended = true)
        val before = FollowAnswer(live(0, 0), TransitPlan(listOf(trip, other)), own = true, at = 0, known = mapOf(trip.id to its.copy(recommended = false), "other" to its))
        fun after(own: Long, way: Long) = before.copy(plan = TransitPlan(listOf(later(trip, own), later(other, way))), known = emptyMap()).keeping(before)
            .known.let { known -> listOf(trip.id, "other").map { (known[it]?.chances != null) to (known[it]?.recommended == true) } }
        assertEquals(listOf(true to false, true to true), after(0, 0))
        // their trip gets later: that way is only better
        assertEquals(listOf(false to false, true to true), after(5, 0))
        // (a minute or two says little)
        assertEquals(listOf(true to false, false to true), after(0, 2))
        assertEquals(listOf(true to false, false to false), after(0, 3))
        // when its way loses a minute with each answer, that adds up
        var last = before
        val still = (1L..4L).map { min ->
            last = before.copy(plan = TransitPlan(listOf(trip, later(other, min))), known = emptyMap()).keeping(last)
            last.known["other"]?.recommended
        }
        assertEquals(listOf(true, true, false, false), still)
        // a longer walk at the end changes how sure it is, and without live data nobody knows
        val walk = before.copy(plan = TransitPlan(listOf(trip.copy(end = trip.end + 60_000), other)), known = emptyMap()).keeping(before)
        assertNull(walk.known[trip.id]?.chances)
        val gap = before.copy(known = emptyMap(), since = 0).keeping(before)
        assertEquals(listOf(null, null, true), listOf(gap.known[trip.id]?.chances, gap.known["other"]?.chances, gap.known["other"]?.recommended))
        // and it is worked out again for each time that changes, not only the last one
        fun digest(way: TransitItinerary) = before.copy(plan = TransitPlan(listOf(way))).digest()
        assertFalse(digest(trip) == digest(later(trip, 5).copy(end = trip.end)))
    }

    @Test
    fun `it goes on until the train is there that they sit in, and on another way`() {
        val min = 60_000L
        // the first train is held for half an hour: the one that they miss would have been there before it
        val held = FollowedTrip(trip, "", "", null, FollowAnswer(live(60, 0), null, own = false, at = 0))
        // (and two minutes on foot)
        assertEquals(at("18:56") + 30 * min, held.over(at("18:00")))
        assertEquals(trip.end + 30 * min, FollowedTrip(trip, "", "").over(at("18:00")))
        // on the way that they are shown instead, but not for ever
        fun instead(hours: Int) = trip.copy(id = "way", start = trip.start + hours * 60 * min, end = trip.end + hours * 60 * min, legs = trip.legs.map { it.copy(start = it.start + hours * 60 * min, end = it.end + hours * 60 * min) })
        fun over(hours: Int) = held.copy(answer = held.answer!!.copy(rides = live(6, 0), plan = TransitPlan(listOf(instead(hours))))).over(at("18:00"))
        assertEquals(listOf(trip.end + 90 * min, trip.end + 210 * min), listOf(1, 9).map(::over))
    }

    @Test
    fun `a platform is sure only when the departure is live`() {
        val on99 = setOf(TripNews(News.PLATFORM, "0 99"))
        fun news(departure: Boolean?) = FollowedTrip(withLive(trip, live(0, 0).map { it.copy(from = it.from.copy(track = "7"), departureLive = departure, arrivalLive = true) }), "", "")
            .at(at("17:45")).news(at("17:45"), on99).map { it.about }
        assertEquals(listOf(listOf("0 7"), emptyList(), listOf("0 7")), listOf(true, false, null).map(::news))
        // (as MOTIS says it)
        val leg = answer.itineraries[0].legs[1]
        val parsed = parseLeg(leg.copy(realTime = true, from = leg.from.copy(departureTimestampReason = "NO_RT_DATA"), to = leg.to.copy(arrivalTimestampReason = "PROPAGATED")))
        assertEquals(false to true, parsed.departureLive to parsed.arrivalLive)
    }

    @Test
    fun `delays are sent back, for the time without live data`() = runTest {
        val http = FakeHttp()
        val heard = """[{"arrival":{"time":"2026-11-20T18:00:00Z","at":"2026-11-20T17:40:00Z"}},{}]"""
        http.on("/api/transit/v6/follow") { ok("""{"own":true,"rides":[],"known":$heard,"since":"2026-11-20T17:40:00Z"}""") }
        val api = TransitApi(http) { "en" }
        fun sent() = lenientJson.parseToJsonElement(http.requests.last().body.orEmpty()).jsonObject["known"].toString()
        // (what the plan knew, before the first answer)
        val late = trip.copy(legs = withLive(trip, live(0, 5)).legs)
        val followed = FollowedTrip(late, "", "", heardAt = at("17:40"))
        val answer = api.follow(followed, now = at("17:45"))!!
        assertEquals("""[{},{"departure":{"time":"2026-11-20T18:03:00Z","at":"2026-11-20T17:40:00Z"},"arrival":{"time":"2026-11-20T18:29:00Z","at":"2026-11-20T17:40:00Z"}}]""", sent())
        assertEquals(at("17:40"), answer.since)
        api.follow(followed.copy(answer = answer), now = at("17:46"))
        assertEquals(heard, sent())
        // the timetable is another one: the times are the last ones, and say from when
        val before = FollowAnswer(live(6, 0), null, own = true, at = at("17:44"))
        val without = FollowAnswer(null, null, own = false, at = at("17:45")).withTimesOf(before)
        assertEquals(before.rides to before.at, without.rides to without.since)
    }

    @Test
    fun `a train that is reported as cancelled may run all the same`() {
        val gone = live(0, 0).let { listOf(it[0].copy(cancelled = true, to = it[0].to.copy(cancelled = true)), it[1]) }
        val followed = FollowedTrip(trip, "", "", null, FollowAnswer(gone, TransitPlan(emptyList()), own = false, at = 0))
        assertEquals(listOf(null, 0), listOf("17:51", "17:52").map { followed.at(at(it)).maybeOn?.index })
        assertTrue(followed.at(at("17:51")).none)
        val moment = followed.copy(said = Said(0, aboard = true)).at(at("17:53"))
        assertNull(moment.lost)
        assertEquals("RB 48", (moment.step as TripStep.Alight).ride.name)
        // half of it cancelled: it doesn't get to where they get off
        val stays = ridesOf(trip).let { (first, second) -> listOf(first.copy(off = second.off.copy(cancelled = true))) }
        assertEquals(Lost.SKIPS, brokenAt(stays)?.why)
    }

    @Test
    fun `live times move the walks and the arrival, and say what breaks`() {
        val late = withLive(trip, live(0, 5))
        assertEquals(trip.end + 5 * 60_000, late.end)
        assertEquals(trip.legs.map { it.shape }, late.legs.map { it.shape })
        assertNull(brokenAt(ridesOf(late)))
        val missed = brokenAt(ridesOf(withLive(trip, live(3, 0))))
        assertEquals("ICE 118", missed?.ride?.name)
        assertEquals(Lost.WILL_MISS, missed!!.why)
        val cancelled = withLive(trip, live(0, 0).let { listOf(it[0], it[1].copy(cancelled = true)) })
        assertEquals(Lost.CANCELLED, brokenAt(ridesOf(cancelled))!!.why)
    }

    @Test
    fun `says with a sound what they have to do now`() {
        fun news(time: String, vararg late: Long, said: Said? = null, asked: Long = 0): String {
            val ways = TransitPlan(listOf(trip))
            val followed = FollowedTrip(trip, "", "", said, FollowAnswer(live(*late), ways, own = true, at = at(time) - asked))
            return followed.at(at(time)).news(at(time)).joinToString { "${it.what}" }
        }
        assertEquals("", news("17:45", 0, 0))
        assertEquals("LOST", news("17:45", 3, 0))
        assertEquals("GET_OFF", news("17:52", 0, 0))
        // (it may be late: an answer from before it left doesn't know)
        assertEquals("", news("17:52", 0, 0, asked = 1_000))
        // (what they say of the first train says nothing of the second)
        assertEquals(listOf("", "GET_OFF"), listOf(0, 1).map { news("18:21", 0, 0, said = Said(it, aboard = true), asked = 30 * 60_000) })
        assertEquals("", news("18:20", 0, 0))
        assertEquals("GET_OFF", news("18:21", 0, 0))
        // they know that they missed it
        assertEquals("", news("18:00", 0, 0, said = Said(1, aboard = false)))
    }

    @Test
    fun `one stays in a train that goes on under another number`() {
        val stays = trip.copy(legs = trip.legs.filterIndexed { i, _ -> i != 2 }.mapIndexed { i, l -> if (i == 2) l.copy(stayOn = true) else l })
        val ride = ridesOf(stays).single()
        assertEquals("Düsseldorf Hbf", ride.off.to.name)
        assertEquals(listOf(false, true), followedRides(stays)?.map { it.stay })
    }

    @Test
    fun `asks with the rides by the timetable and what they say, and suggests a way only when one is needed`() = runTest {
        val http = FakeHttp()
        val ways = fixture("transit/plan-koeln-duesseldorf.json").replaceFirst("{", """{"chancesId":"c1",""")
        http.on("/api/transit/v6/follow") { ok("""{"own":true,"rides":[],"at":{"ride":0,"aboard":true},"plan":$ways}""") }
        val api = TransitApi(http) { "en" }
        val said = Said(1, aboard = false)
        val told = FollowAnswer(null, null, own = false, at = 0, warned = 1)
        val found = api.follow(FollowedTrip(trip, api.paramsOf(query), "", said, told), now = 1)!!
        assertEquals(said to true, found.said to found.aboard)
        val sent = lenientJson.parseToJsonElement(http.requests.last().body.orEmpty()).jsonObject
        assertEquals(listOf("2026-11-20T17:52:00Z", "2026-11-20T17:58:00Z"), sent.getValue("rides").jsonArray.map { it.jsonObject.getValue("departure").jsonPrimitive.content })
        assertEquals(listOf("120", "120"), sent.getValue("rides").jsonArray.map { it.jsonObject.getValue("walk").jsonPrimitive.content })
        assertEquals("""{"ride":1,"aboard":false}""", sent.getValue("said").toString())
        assertEquals("""{"missed":1}""", sent.getValue("told").toString())
        assertEquals("2026-11-20T17:50:00Z", sent.getValue("start").jsonPrimitive.content)
        val params = sent.getValue("query").jsonPrimitive.content
        assertTrue(params, "toPlace=51.219900%2C6.794200" in params && "chances=true" in params && "missedChanges" !in params)

        val (own, second, third) = found.plan!!.itineraries
        val now = at("17:45")
        assertNull(found.otherWay(needed = false, now))
        assertEquals(second.id, found.otherWay(needed = true, now)?.id)
        fun suggests(it: TransitItinerary) = found.copy(known = mapOf(it.id to TripChances(Chances(it.end, sure = 5), true)))
        assertEquals(third.id, suggests(third).otherWay(needed = false, now)?.id)
        assertEquals(5L, suggests(own).ownChances?.sure)
        assertNull(suggests(own).otherWay(needed = false, now))
        // nothing is left of their trip: the first one is another way too
        assertEquals(own.id, found.copy(own = false).otherWay(needed = true, now)?.id)
    }
}

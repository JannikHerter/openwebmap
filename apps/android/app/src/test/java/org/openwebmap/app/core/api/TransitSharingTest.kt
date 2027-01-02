package org.openwebmap.app.core.api

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok

/** Trips in two steps (web: transit/sharedBikes.app.test.ts). */
@OptIn(ExperimentalCoroutinesApi::class)
class TransitSharingTest {
    private val q = TransitQuery(LngLat(6.9583, 50.943), LngLat(6.7942, 51.2199), sharing = true)
    private val recorded = fixture("transit/plan-koeln-duesseldorf.json")
    private val plan = parsePlan(lenientJson.decodeFromString<MotisPlanResponse>(recorded))

    private fun byBike(trip: TransitItinerary) =
        trip.copy(id = "${trip.id}|bike", legs = trip.legs.dropLast(1) + trip.legs.last().copy(kind = LegKind.RENTAL))

    private val shared = plan.copy(itineraries = plan.itineraries.map(::byBike), earlierCursor = "bikes-earlier", laterCursor = "bikes-later")

    private fun search(list: List<TransitItinerary>) =
        TransitSearch(plan, plan.itineraries.first().start, arriveBy = false, fewerTransfers = false, sharing = SharedTrips(SharingLoad.READY, TransitPlan(list)))

    private fun FakeHttp.asked() = to("/api/transit/v6/plan").map { "RENTAL" in it.query.toMap().getValue("directModes") }

    @Test
    fun `the trips without shared vehicles come first, and the whole plan starts after them`() = runTest {
        val http = FakeHttp()
        val first = CompletableDeferred<Unit>()
        http.on("/api/transit/v6/plan") { request ->
            if ("RENTAL" !in request.query.toMap().getValue("directModes")) first.await()
            ok(recorded)
        }
        val shown = mutableListOf<TransitPlan>()
        val whole = async { TransitApi(http) { "en" }.planInSteps(q) { shown.add(it) } }
        advanceTimeBy(HEAD_START_MS - 100)
        assertEquals(listOf(false), http.asked())
        first.complete(Unit)
        runCurrent()
        assertEquals(listOf(false, true), http.asked())
        assertEquals(3, whole.await().itineraries.size)
        assertEquals(1, shown.size)
    }

    @Test
    fun `when the whole plan has no rentals it need not wait for the same trips again`() = runTest {
        val http = FakeHttp()
        http.on("/api/transit/v6/plan") { request ->
            if ("RENTAL" !in request.query.toMap().getValue("directModes")) CompletableDeferred<Unit>().await()
            ok(recorded)
        }
        val shown = mutableListOf<TransitPlan>()
        val whole = async { TransitApi(http) { "en" }.planInSteps(q) { shown.add(it) } }
        advanceTimeBy(HEAD_START_MS + 1)
        runCurrent()
        assertTrue(whole.isCompleted)
        assertEquals(emptyList<TransitPlan>(), shown)
    }

    @Test
    fun `when the rental plan wins the ordinary connections are still on their way`() = runTest {
        val http = FakeHttp()
        val ordinary = CompletableDeferred<Unit>()
        http.on("/api/transit/v6/plan") { request ->
            if (request.param("directModes") == "WALK") {
                ordinary.await()
                ok(recorded)
            } else ok("""{"itineraries":[{"legs":[{"mode":"SUBWAY"},{"mode":"RENTAL"}]}]}""")
        }
        val shown = mutableListOf<TransitPlan>()
        val rest = async {
            TransitApi(http) { "en" }.planInSteps(q) { shown.add(it) }
        }
        advanceTimeBy(HEAD_START_MS + 1)
        runCurrent()
        assertEquals(listOf(false, true), http.asked())
        assertEquals(listOf(true), shown.flatMap { it.itineraries }.map { it.usesSharing })
        ordinary.complete(Unit)
        assertEquals(plan, rest.await())
    }

    @Test
    fun `a mixed plan and the ordinary plan never repeat a trip from the other list`() {
        val mixed = shared.copy(itineraries = shared.itineraries + plan.itineraries.first())
        val search = search(emptyList()).copy(plan = mixed, sharing = SharedTrips(rentalsFirst = true))
        val ordinary = plan.copy(chances = ChancesToAsk("ordinary", plan.itineraries.map { it.id }))
        val extra = search.forList(ordinary, second = true)
        // The service answers for the original list, including its already visible first trip.
        assertEquals(ordinary.copy(itineraries = plan.itineraries.drop(1)), extra)
        assertNull(search.forList(ordinary.copy(itineraries = plan.itineraries.take(1)), second = true).chances)
        val both = search.copy(sharing = SharedTrips(SharingLoad.READY, extra, rentalsFirst = true))
        assertEquals(mixed, both.forList(mixed.copy(itineraries = mixed.itineraries + plan.itineraries.last()), second = false))
    }

    @Test
    fun `an empty or failed first answer is not shown, and one without sharing is asked for once`() = runTest {
        for (answer in listOf(ok("""{"itineraries":[],"direct":[]}"""), HttpResponse(503, "{}"))) {
            val http = FakeHttp()
            http.on("/api/transit/v6/plan") { if ("RENTAL" in it.query.toMap().getValue("directModes")) ok(recorded) else answer }
            val shown = mutableListOf<TransitPlan>()
            assertEquals(3, TransitApi(http) { "en" }.planInSteps(q) { shown.add(it) }.itineraries.size)
            assertEquals(emptyList<TransitPlan>(), shown)
        }
        for (query in listOf(q.copy(sharing = false), q.copy(wheelchair = true), q.copy(bike = true))) {
            val http = FakeHttp()
            http.on("/api/transit/v6/plan") { ok(recorded) }
            TransitApi(http) { "en" }.planInSteps(query) { error("one list") }
            assertEquals(listOf(false), http.asked())
        }
    }

    @Test
    fun `when the whole plan fails the first list was shown before`() = runTest {
        val http = FakeHttp()
        http.on("/api/transit/v6/plan") { if ("RENTAL" in it.query.toMap().getValue("directModes")) HttpResponse(503, "{}") else ok(recorded) }
        val shown = mutableListOf<TransitPlan>()
        val failed = runCatching { TransitApi(http) { "en" }.planInSteps(q) { shown.add(it) } }
        assertTrue(failed.exceptionOrNull() is TransitException)
        assertEquals(1, shown.size)
    }

    @Test
    fun `a walk found first is left when the whole plan fails or has none`() = runTest {
        val walk = """{"itineraries":[],"direct":[{"startTime":"2026-11-20T17:50:00Z","endTime":"2026-11-20T18:30:00Z","duration":2400,"legs":[{"mode":"WALK","from":{"name":"START","lat":50.943,"lon":6.9583},"to":{"name":"END","lat":50.96,"lon":6.99},"duration":2400,"startTime":"2026-11-20T17:50:00Z","endTime":"2026-11-20T18:30:00Z","legGeometry":{"points":"","precision":6}}]}]}"""
        for (whole in listOf(HttpResponse(503, "{}"), ok("""{"itineraries":[],"direct":[]}"""))) {
            val http = FakeHttp()
            http.on("/api/transit/v6/plan") { if ("RENTAL" in it.query.toMap().getValue("directModes")) whole else ok(walk) }
            assertEquals(2400.0, TransitApi(http) { "en" }.planInSteps(q) { error("no trips") }.walk?.durationS)
        }
    }

    /** A service that has sent its first two trips and the whole plan, or nothing more, once [rest] is there. */
    private fun early(rest: CompletableDeferred<String>, sharing: String = recorded): Http {
        val others = FakeHttp().apply { on("/api/transit/v6/plan") { ok(sharing) } }
        return object : Http by others {
            override suspend fun getLines(path: String, query: List<Pair<String, String>>, onFirst: suspend (String) -> Unit): HttpResponse {
                assertTrue(("early" to "true") in query && ("directModes" to "WALK") in query)
                val answer = lenientJson.parseToJsonElement(recorded).jsonObject
                onFirst(JsonObject(answer + ("itineraries" to JsonArray(answer.getValue("itineraries").jsonArray.take(2)))).toString())
                return ok(rest.await())
            }
        }
    }

    @Test
    fun `the first trips are there while the service looks for better ones`() = runTest {
        for (sharing in listOf(false, true)) {
            val rest = CompletableDeferred<String>()
            val shown = mutableListOf<Pair<String, Int>>()
            val whole = async {
                TransitApi(early(rest)) { "en" }.planInSteps(q.copy(sharing = sharing), onEarly = { shown += "early" to it.itineraries.size }) { shown += "first" to it.itineraries.size }
            }
            // (also when the plan with shared vehicles is there before the rest of this one)
            advanceTimeBy(HEAD_START_MS + 1)
            runCurrent()
            assertEquals(listOf("early" to 2), shown)
            rest.complete(recorded)
            assertEquals(3, whole.await().itineraries.size)
            assertEquals(if (sharing) listOf("early" to 2, "first" to 3) else listOf("early" to 2), shown)
        }
    }

    @Test
    fun `the first trips are the plan when the rest of it doesn't come`() = runTest {
        val found = TransitApi(early(CompletableDeferred(""))) { "en" }.planInSteps(q.copy(sharing = false)) { error("one list") }
        assertEquals(plan.itineraries.take(2), found.itineraries)
    }

    @Test
    fun `a trip opened from the first ones stays, also when the plan hasn't got it`() {
        val (a, b, c) = plan.itineraries
        // (its walk is another one by now)
        assertEquals(plan to b, plan.keeping(b.copy(id = "before", start = b.start - 60_000)))
        val (kept, opened) = plan.copy(itineraries = listOf(a, c)).keeping(b.copy(recommended = true))
        assertEquals(plan.itineraries to b, kept.itineraries to opened)
    }

    @Test
    fun `the room for the summary is for the longest there can be`() {
        val asked = search(emptyList())
        // 25 minutes the shortest, there 36 minutes after the time asked for
        assertEquals(listOf(SharingSummary(20, 118 * 60.0, 0), SharingSummary(20, 58 * 60.0, 58)), asked.sharingRoom())
        // from an hour earlier: up to 96 minutes sooner, with a trip that takes as long
        assertEquals(SharingSummary(20, 118 * 60.0, 118), asked.copy(time = asked.time - 3_600_000).sharingRoom()[1])
        assertEquals(1, asked.copy(arriveBy = true).sharingRoom().size)
    }

    @Test
    fun `the second list has only trips with a shared vehicle and pages of its own`() {
        val both = shared.copy(itineraries = plan.itineraries + shared.itineraries)
        val list = search(emptyList()).forList(both, second = true)
        assertEquals(shared.itineraries, list.itineraries)
        assertEquals("bikes-later", list.laterCursor)
        val later = list.withPage(TransitPlan(shared.itineraries.take(1) + plan.itineraries.take(1), laterCursor = "next"), earlier = false)
        assertEquals(shared.itineraries + plan.itineraries.take(1), later.itineraries)
        assertEquals("bikes-earlier" to "next", later.earlierCursor to later.laterCursor)
        val earlier = list.withPage(TransitPlan(plan.itineraries.take(1), earlierCursor = "before"), earlier = true)
        assertEquals(plan.itineraries.take(1) + shared.itineraries, earlier.itineraries)
        assertEquals("before" to "bikes-later", earlier.earlierCursor to earlier.laterCursor)
    }

    @Test
    fun `the preferences order both lists, and the suggested trip is one of the first`() {
        val search = search(shared.itineraries.map { it.copy(recommended = true) })
        assertNull(search.suggested)
        val fewer = search.copy(fewerTransfers = true)
        assertEquals(listOf(0, 0, 1), fewer.results.itineraries.map { it.transfers })
        assertEquals(listOf(0, 0, 1), fewer.sharedResults!!.itineraries.map { it.transfers })
        assertNull(search.copy(sharing = null).sharedResults)
    }

    @Test
    fun `each list gets its own answer to how sure it is, and the second leaves the first one's suggestion`() {
        fun asked(trips: List<TransitItinerary>, id: String) = trips.map { it.copy(chancesAsked = id) } to ChancesToAsk(id, trips.map { it.id })
        fun answer(trips: List<TransitItinerary>, vararg inTime: Double) = trips.zip(inTime.toList()).associate { (trip, chance) -> trip.id to TripChances(Chances(trip.end, inTime = chance), false) }
        val (first, ofFirst) = asked(plan.itineraries, "c1")
        val (bikes, ofBikes) = asked(shared.itineraries, "with-bikes")
        val search = search(bikes).copy(plan = plan.copy(itineraries = first, chances = ofFirst))
        val known = search.withChances(ofFirst, answer(first, 0.5, 0.97, 0.4)).withChances(ofBikes, answer(bikes, 0.99, 0.99, 0.99))
        assertEquals(listOf(0.5, 0.97, 0.4), known.plan.itineraries.map { it.chances?.inTime })
        assertEquals(listOf(0.99, 0.99, 0.99), known.sharing!!.plan.itineraries.map { it.chances?.inTime })
        assertEquals(first[1].id, known.suggested?.id)
        assertTrue(known.sharing!!.plan.itineraries.none { it.recommended })
        // nobody asks for a list without trips
        assertNull(search.forList(plan.copy(chances = ofFirst), second = true).chances)
    }

    @Test
    fun `the line says how much sooner one is there, with the delays known by now`() {
        assertNull(search(emptyList()).sharingSummary())
        assertNull(search(emptyList()).copy(sharing = null).sharingSummary())
        val quickest = plan.itineraries.first()
        val bike = byBike(quickest).copy(end = quickest.end - 8 * 60_000, durationS = 1680.0)
        val search = search(listOf(bike))
        assertEquals(SharingSummary(1, 1680.0, 8), search.sharingSummary())
        assertEquals(SharingSummary(1, 1680.0, 0), search.copy(arriveBy = true).sharingSummary())
        // it left before the time asked for ("Earlier")
        assertEquals(0L, search.copy(time = bike.start + 60_000).sharingSummary()?.soonerMin)
        val late = bike.copy(end = bike.end + 15 * 60_000, durationS = 2580.0)
        assertEquals(SharingSummary(1, 2580.0, 0), search.copy(live = mapOf(bike.id to LiveTrip(late, 0))).sharingSummary())
        val gone = bike.copy(legs = bike.legs.map { if (it.kind == LegKind.TRANSIT) it.copy(cancelled = true) else it })
        assertEquals(SharingSummary(0, 0.0, 0), search.copy(live = mapOf(bike.id to LiveTrip(gone, 0))).sharingSummary())
    }
}

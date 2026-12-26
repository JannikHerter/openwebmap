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
        leg.copy(start = leg.start + min * 60_000, end = leg.end + min * 60_000, realTime = true, departureDelayMin = min.toInt(), arrivalDelayMin = min.toInt(), shape = emptyList())
    }

    private fun step(time: String, vararg late: Long, said: Said? = null): String =
        when (val step = stepAt(ridesOf(withLive(trip, live(*late))), at(time), said)) {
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
    }

    @Test
    fun `live times move the walks and the arrival, and say what breaks`() {
        val late = withLive(trip, live(0, 5))
        assertEquals(trip.end + 5 * 60_000, late.end)
        assertEquals(trip.legs.map { it.shape }, late.legs.map { it.shape })
        assertNull(brokenAt(ridesOf(late)))
        val missed = brokenAt(ridesOf(withLive(trip, live(3, 0))))
        assertEquals("ICE 118", missed?.ride?.name)
        assertFalse(missed!!.cancelled)
        val cancelled = withLive(trip, live(0, 0).let { listOf(it[0], it[1].copy(cancelled = true)) })
        assertTrue(brokenAt(ridesOf(cancelled))!!.cancelled)
    }

    @Test
    fun `says with a sound what they have to do now`() {
        fun news(time: String, vararg late: Long, said: Said? = null): String {
            val ways = TransitPlan(listOf(trip))
            val followed = FollowedTrip(trip, "", "", said, FollowAnswer(live(*late), ways, own = true, at = 0))
            return followed.at(at(time)).news(at(time)).joinToString { "${it.what}" }
        }
        assertEquals("", news("17:45", 0, 0))
        assertEquals("LOST", news("17:45", 3, 0))
        assertEquals("GET_OFF", news("17:52", 0, 0))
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
        http.on("/api/transit/v6/follow") { ok("""{"own":true,"rides":[],"plan":$ways}""") }
        val api = TransitApi(http) { "en" }
        val found = api.follow(trip, api.paramsOf(query), Said(1, aboard = false), now = 1)!!
        val sent = lenientJson.parseToJsonElement(http.requests.last().body.orEmpty()).jsonObject
        assertEquals(listOf("2026-11-20T17:52:00Z", "2026-11-20T17:58:00Z"), sent.getValue("rides").jsonArray.map { it.jsonObject.getValue("departure").jsonPrimitive.content })
        assertEquals(listOf("120", "120"), sent.getValue("rides").jsonArray.map { it.jsonObject.getValue("walk").jsonPrimitive.content })
        assertEquals("""{"ride":1,"aboard":false}""", sent.getValue("said").toString())
        val params = sent.getValue("query").jsonPrimitive.content
        assertTrue(params, "toPlace=51.219900%2C6.794200" in params && "chances=true" in params && "missedChanges" !in params)

        val (own, second, third) = found.plan!!.itineraries
        assertNull(found.otherWay(needed = false))
        assertEquals(second.id, found.otherWay(needed = true)?.id)
        fun suggests(it: TransitItinerary) = found.copy(known = mapOf(it.id to TripChances(Chances(it.end, sure = 5), true)))
        assertEquals(third.id, suggests(third).otherWay(needed = false)?.id)
        assertEquals(5L, suggests(own).ownChances?.sure)
        assertNull(suggests(own).otherWay(needed = false))
        // nothing is left of their trip: the first one is another way too
        assertEquals(own.id, found.copy(own = false).otherWay(needed = true)?.id)
    }
}

package org.openwebmap.app.core.api

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.text.toGeoJSON
import org.openwebmap.app.testing.fixture
import java.time.Instant

/** Ports apps/web/src/transit/connections.test.ts. */
class ConnectionsTest {
    private val trips = lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/plan-koeln-duesseldorf.json")).itineraries.map(::parseItinerary)
    private val first = trips[0]
    private val second = trips[1]

    private fun saved(trip: TransitItinerary, name: String? = null) = SavedConnection(
        name, "dir=6.9583%2C50.943%3B6.7942%2C51.2199&names=K%C3%B6ln%7CD%C3%BCsseldorf&mode=transit", kept(trip), 1_795_000_000_000,
    )

    @Test
    fun `a connection comes back as it was, its trains to be checked`() {
        for (trip in trips) {
            val back = unkept(lenientJson.decodeFromString<MotisItinerary>(lenientJson.encodeToString(MotisItinerary.serializer(), kept(trip))))
            assertEquals(trip.legs.map { it.run?.copy(old = true) }, back.legs.map { it.run })
            // (the line on the map is thinned out)
            fun plain(t: TransitItinerary) = t.copy(
                id = "", recommended = false,
                legs = t.legs.map { it.copy(run = null, shape = emptyList(), ifMissed = null, secondClassDepartureForecast = null) },
            )
            assertEquals(plain(trip), plain(back))
            assertEquals(saved(trip).key, keyOf(back))
        }
    }

    @Test
    fun `what was known last is kept, also cancelled and gone trains`() {
        val ride = first.legs[1]
        val now = ride.copy(
            start = ride.start + 180_000, realTime = true, departureDelayMin = 3, arrivalDelayMin = 0, cancelled = true, gone = true,
            from = ride.from.copy(track = "7", trackChanged = true, cancelled = true),
        )
        val back = unkept(kept(first.copy(legs = first.legs.mapIndexed { i, leg -> if (i == 1) now else leg }))).legs[1]
        assertEquals(now.copy(run = ride.run!!.copy(old = true), shape = back.shape), back)
    }

    @Test
    fun `a backup carries the connections with their names, not what was known of them since`() {
        val all = listOf(saved(first, "To Grandma").copy(now = kept(second), nowAt = 1), saved(second))
        assertEquals(listOf(saved(first, "To Grandma"), saved(second)), connectionsIn(toGeoJSON(emptyList(), connections = all)))
        assertEquals(emptyList<SavedConnection>(), connectionsIn(toGeoJSON(emptyList())))
        assertEquals(emptyList<SavedConnection>(), connectionsIn("<gpx/>"))
        // the web app wants these in every answer
        val found = connectionJson(saved(first.copy(transfers = 0))).jsonObject.getValue("found").jsonObject
        assertEquals(JsonPrimitive(0), found["transfers"])
        assertEquals(true, "duration" in found && found.getValue("legs").jsonArray.all { "realTime" in it.jsonObject })
    }

    @Test
    fun `an import adds the new ones and names those without a name`() {
        val mine = listOf(saved(first), saved(second, "Mine"))
        val merged = mergeConnections(mine, listOf(saved(first, "Theirs"), saved(second, "Theirs")))
        assertEquals(listOf("Theirs", "Mine") to 1, merged.connections.map { it.name } to merged.changed)
        assertEquals(2, mergeConnections(emptyList(), mine).changed)
        assertEquals(0, mergeConnections(mine, mine).changed)
        assertEquals(saved(first), saved(first, "A").renamed("  "))
    }

    @Test
    fun `anything else in a file is left out`() {
        val good = connectionJson(saved(first)).jsonObject
        val found = good.getValue("found").jsonObject
        val leg = found.getValue("legs").jsonArray[1].jsonObject
        fun JsonObject.with(key: String, value: JsonElement) = JsonObject(this + (key to value))
        fun JsonObject.with(key: String, value: String) = with(key, JsonPrimitive(value))
        fun obj(key: String, value: JsonElement) = buildJsonObject { put(key, value) }
        val broken = listOf(
            JsonNull, JsonPrimitive(7), JsonPrimitive("x"), JsonObject(emptyMap()), JsonObject(good - "query"), good.with("query", "place=1,2"),
            good.with("foundAt", "x"),
            good.with("found", found.with("legs", JsonArray(emptyList()))),
            good.with("found", found.with("startTime", "soon")),
        ) + listOf(
            leg.with("from", JsonNull),
            leg.with("from", leg.getValue("from").jsonObject.with("name", obj("a", JsonPrimitive(1)))),
            leg.with("to", leg.getValue("to").jsonObject.with("lat", JsonPrimitive(900))),
            JsonObject(leg - "endTime"),
            leg.with("displayName", JsonArray(listOf(JsonPrimitive("x")))),
            leg.with("headsign", "x".repeat(1000)),
            leg.with("legGeometry", obj("points", JsonArray(emptyList()))),
            // (a line around the world and further)
            leg.with("legGeometry", JsonObject(mapOf("points" to JsonPrimitive("~~~~~~~@~~~~~~~@"), "precision" to JsonPrimitive(5)))),
            leg.with("rental", obj("url", obj("a", JsonPrimitive(1)))),
            leg.with("intermediateStops", JsonArray(listOf(JsonNull))),
            leg.with("notices", JsonArray(listOf(obj("title", JsonObject(emptyMap()))))),
        ).map { good.with("found", found.with("legs", JsonArray(listOf(it)))) }
        for (one in broken) assertEquals(one.toString(), emptyList<SavedConnection>(), connectionsIn(obj("connections", JsonArray(listOf(one))).toString()))
        assertEquals(listOf(saved(first)), connectionsIn(obj("connections", JsonArray(broken + good)).toString()))
        assertEquals(emptyList<SavedConnection>(), connectionsIn(obj("connections", good).toString()))
    }

    @Test
    fun `the next one is on top, those that are over at the end`() {
        fun at(day: String): SavedConnection {
            val by = Instant.parse("2026-11-${day}T10:00:00Z").toEpochMilli() - first.start
            return saved(first.copy(start = first.start + by, end = first.end + by), day)
        }
        val names = inOrder(listOf(at("01"), at("09"), at("05"), at("02")), Instant.parse("2026-11-03T10:00:00Z").toEpochMilli()).map { it.name }
        assertEquals(listOf("05", "09", "02", "01"), names)
    }
}

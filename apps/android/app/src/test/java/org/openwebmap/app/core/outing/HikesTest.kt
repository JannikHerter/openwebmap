package org.openwebmap.app.core.outing

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.encodePolyline

/** A port of the web app's outing/hikes.test.ts. */
class HikesTest {
    private val stage = Stage(
        route = StageRoute("r1", "Eifelsteig"),
        from = StageEnd("a", "Kerpen", 50.3, 6.7),
        to = StageEnd("b", "Roth", 50.2, 6.6),
        lengthM = 16_000.0,
        ascentM = 360.0,
        descentM = 330.0,
        hikeS = 5 * 3600.0,
        shape = encodePolyline(listOf(LngLat(6.701, 50.301), LngLat(6.65, 50.25), LngLat(6.601, 50.201)), 5),
    )

    @Test
    fun `asks for discovery from home, or for one route's Stages around a point`() {
        val discovery = hikesRequest(Span(10_800, 21_600), null, LngLat(7.0, 50.5), 5, TRAVEL_TIMES[1])
        assertEquals("/api/transit/v1/hikes", discovery.first)
        assertEquals(
            listOf("min" to "10800", "max" to "21600", "lat" to "50.500000", "lon" to "7.000000", "time" to "5", "travel" to "7200", "mintravel" to "3600"),
            discovery.second,
        )
        // the nearest band starts at 0: no lower limit sent
        assertEquals(null, hikesRequest(Span(10_800, 21_600), null, LngLat(7.0, 50.5), 5, TRAVEL_TIMES[0]).second.toMap()["mintravel"])
        val route = hikesRequest(Span(7200, 14_400), HikesRoute("r1", "Eifelsteig", LngLat(6.6, 50.2)), LngLat(7.0, 50.5), 5, TRAVEL_TIMES[1])
        assertEquals("/api/transit/v1/hikes/route", route.first)
        assertEquals(listOf("min" to "7200", "max" to "14400", "lat" to "50.200000", "lon" to "6.600000", "id" to "r1"), route.second)
    }

    @Test
    fun `makes a Stage a trip from its first stop along the route to its last`() {
        val (from, to, track) = stageTrip(stage)
        assertEquals(listOf("stop:a" to "Kerpen", "stop:b" to "Roth"), listOf(from.id to from.name, to.id to to.name))
        // the stops at both ends of the track: the trip follows it (UiState.activeTrack)
        assertEquals(LngLat(6.7, 50.3), track.first())
        assertEquals(6.701, track[1].lon, 1e-9)
        assertEquals(50.301, track[1].lat, 1e-9)
        assertEquals(LngLat(6.6, 50.2), track.last())
        assertEquals(5, track.size)
    }

    @Test
    fun `tells a route the service doesn't know apart from a service without routes`() {
        assertEquals(true to false, HikesException(404).let { it.unknownRoute to it.unavailable })
        assertEquals(false to true, HikesException(503).let { it.unknownRoute to it.unavailable })
        assertEquals(false to false, HikesException(500).let { it.unknownRoute to it.unavailable })
    }

    @Test
    fun `reads the service's answer`() {
        val json = """{"stages":[{"route":{"id":"r1","name":"Eifelsteig"},"from":{"stopId":"a","name":"Kerpen","lat":50.3,"lon":6.7,"travelS":3600},
            "to":{"stopId":"b","name":"Roth","lat":50.2,"lon":6.6},"lengthM":16000,"ascentM":360,"descentM":330,"hikeS":18000,"shape":"abc"}]}"""
        val stages = Json { ignoreUnknownKeys = true }.decodeFromString<StagesDto>(json).stages
        assertEquals(1, stages.size)
        assertEquals(3600.0, stages[0].from.travelS)
        assertEquals(null, stages[0].to.travelS)
        assertEquals(18_000.0, stages[0].hikeS, 0.0)
        assertEquals(360.0, stages[0].ascentM)
    }

    @Test
    fun `reads a Stage without heights as an unknown climb, not 0 m`() {
        val json = """{"stages":[{"route":{"id":"r1","name":"Eifelsteig"},"from":{"stopId":"a","name":"Kerpen","lat":50.3,"lon":6.7},
            "to":{"stopId":"b","name":"Roth","lat":50.2,"lon":6.6},"lengthM":16000,"hikeS":14400,"shape":"abc"}]}"""
        val stage = Json { ignoreUnknownKeys = true }.decodeFromString<StagesDto>(json).stages.single()
        assertEquals(null, stage.ascentM)
        assertEquals(null, stage.descentM)
    }
}

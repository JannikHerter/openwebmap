package org.openwebmap.app

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.Drive
import org.openwebmap.app.core.nav.FoundWay
import org.openwebmap.app.core.nav.NavigationSession
import org.openwebmap.app.core.nav.OtherWay
import org.openwebmap.app.core.nav.Speech
import org.openwebmap.app.core.nav.Verdict
import org.openwebmap.app.core.nav.Voice
import org.openwebmap.app.core.nav.VoiceMode
import org.openwebmap.app.core.text.AppStrings

/** The same recorded gateway answers and GPS positions for the host and device benchmarks. */
internal class RouteReplay(private val strings: AppStrings, fixture: (String) -> String) : Http {
    private val options = RouteOptions()
    private val router = Router(this, { strings.locale }, arriveAtStop = strings::arriveAtStop)
    private val trip = listOf(LngLat(9.402225, 48.234986), LngLat(9.211414, 48.491951))
    private val recorded = Json.parseToJsonElement(fixture("route/geisingen-reutlingen-alternatives.json")).jsonObject
    private val best = HttpResponse(200, JsonObject(mapOf("trip" to recorded.getValue("trip"))).toString())
    private val probes = listOf("trochtelfingen", "loop", "holzelfingen").associate { name ->
        val answer = recorded.getValue(name).jsonObject
        answer.getValue("exclude_locations") to HttpResponse(200, answer.toString())
    }
    private val duesseldorf = HttpResponse(200, fixture("route/koeln-duesseldorf-alternatives.json"))
    private val limits = HttpResponse(200, fixture("trace/duesseldorf-speed-limits.json"))
    private lateinit var events: HttpResponse

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse {
        check(path == "/api/traffic/v1/events/along")
        return events
    }

    override suspend fun postJson(path: String, body: String): HttpResponse = when {
        path == "/api/route/route" -> {
            val request = Json.parseToJsonElement(body).jsonObject
            val start = request.getValue("locations").jsonArray.first().jsonObject
            if (start.getValue("lon").jsonPrimitive.content == "6.9183") duesseldorf
            else request["exclude_locations"]?.let(probes::getValue) ?: best
        }
        path == "/api/route/trace_attributes" && "edge.speed_limit" in body -> limits
        else -> HttpResponse(404, "")
    }

    suspend fun first(): List<Route> = router.routes(trip, TravelMode.CAR, options).also {
        check(it.single().shape.size == 1255)
    }

    suspend fun alternatives(listed: List<Route>): Pair<Double, Double> {
        val more = router.moreAlternatives(listed, trip, options)
        check(more.size == 2 && more[0].timeS == 3123.206 && more[1].timeS == 3663.532)
        return more[0].timeS to more[1].timeS
    }

    private fun shape(response: JsonObject): List<LngLat> {
        val leg = response.getValue("trip").jsonObject.getValue("legs").jsonArray.single().jsonObject
        return decodePolyline(leg.getValue("shape").jsonPrimitive.content, 6)
    }
    private val current = shape(recorded)
    private val faster = shape(recorded.getValue("holzelfingen").jsonObject)
    private val driven = Route("r0", TravelMode.CAR, shape = current, maneuvers = emptyList(), lengthM = cumulative(current).last(), timeS = 3024.949)

    /** Ten minutes of congestion. Can the driver still take a different, faster way? */
    fun traffic(): Double {
        val drive = Drive(driven, listOf(Place("1", "Geisingen", current.first()), Place("2", "Reutlingen", current.last())))
        try {
            drive.moved(Fix(current[15], speedMps = 14.0, accuracyM = 5.0), asking = false, Speech(VoiceMode.MUTED, speaking = false))
            check(drive.wantsOther(onPhone = false) == OtherWay.FASTER)
            val found = FoundWay(faster, usable = true, timeS = 3123.206, remainingS = 3024.949 + 600, chosenGapS = 0.0, choseAlternative = false)
            return (drive.judge(found) as Verdict.Faster).savingS
        } finally {
            drive.close()
        }
    }

    /** Prepare a 40 km drive from Köln to Düsseldorf. No file reads in the timed code. */
    suspend fun prepareDrive(): () -> Int {
        val points = listOf(LngLat(6.9183, 50.9512), LngLat(6.7735, 51.2277))
        val route = router.liveRoute(points, TravelMode.CAR, options, "r0")
        check(route.shape.size == 647)
        val places = listOf(Place("1", "Köln", route.shape.first()), Place("2", "Düsseldorf", route.shape.last()))
        val metres = cumulative(route.shape)
        // 90 one-second fixes with a few metres of jitter, one bad reading and two jams.
        val fixes = List(90) { second ->
            val point = pointAlong(route.shape, metres, second * 14.0).point
            val jitter = if (second == 50) 0.0015 else (second % 7 - 3) * 0.00001
            Fix(LngLat(point.lon + jitter, point.lat), speedMps = 14.0, accuracyM = 5.0)
        }
        fun jam(i: Int): String {
            val line = route.shape.subList(i, i + 6).joinToString(",") { "[${it.lon},${it.lat}]" }
            return """{"type":"Feature","properties":{"id":"$i","kind":"jam","active":true},
                "geometry":{"type":"LineString","coordinates":[$line]}}"""
        }
        events = HttpResponse(200, """{"type":"FeatureCollection","features":[${jam(30)},${jam(90)}]}""")
        return {
            val dispatcher = StandardTestDispatcher()
            val scope = CoroutineScope(dispatcher)
            val session = NavigationSession(scope, router, TrafficApi(this), strings, silent)
            try {
                session.start(route, places, options)
                dispatcher.scheduler.runCurrent()
                var checksum = 0
                for (fix in fixes) {
                    session.onFix(fix)
                    val nav = checkNotNull(session.state.value)
                    checksum = checksum * 31 + checkNotNull(nav.progress).remainingM.toInt()
                    checksum += nav.ahead?.aheadM?.toInt() ?: 0
                }
                check(session.state.value?.ahead?.event?.id == "90")
                checksum
            } finally {
                session.stop()
                scope.cancel()
                dispatcher.scheduler.runCurrent()
            }
        }
    }

    private val silent = object : Voice {
        override val isSpeaking = false
        override fun speak(text: String, interrupt: Boolean) = Unit
        override fun stop() = Unit
    }
}

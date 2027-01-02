package org.openwebmap.app.testing

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.openwebmap.app.core.api.BackgroundSearch
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.VResponse
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.api.toRoute
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.Voice
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.DistanceReading
import org.openwebmap.app.core.text.DistanceUnit
import org.openwebmap.app.core.text.DistanceUnits

/*
 * What the unit tests put in place of the device and the network: recorded answers of the
 * OpenWebMap gateway (src/test/resources/fixtures, see its README), a voice that writes down
 * what it is told to say, and the English words of res/values/strings.xml.
 */

/** A recorded answer (real, trimmed) from src/test/resources/fixtures. */
fun fixture(path: String): String =
    checkNotNull(FakeHttp::class.java.getResource("/fixtures/$path")) { "no fixture $path" }.readText()

fun fixtureJson(path: String): JsonObject = Json.parseToJsonElement(fixture(path)).jsonObject

fun ok(body: String) = HttpResponse(200, body)

/** A recorded route as the app holds it (the first one of the answer). */
fun routeFixture(path: String, id: String = "r0", mode: TravelMode = TravelMode.CAR): Route =
    toRoute(lenientJson.decodeFromString<VResponse>(fixture(path)).trip!!, id, mode) { "Arrive at stop $it" }

/**
 * A recorded route or trace answer with another travel time: the scenarios need "the rest takes
 * 18 minutes now, the other way 10", which no recording gives on demand.
 */
fun withTripTime(body: String, timeS: Double): String {
    val root = Json.parseToJsonElement(body).jsonObject
    val trip = root.getValue("trip").jsonObject
    val summary = JsonObject(trip.getValue("summary").jsonObject + ("time" to JsonPrimitive(timeS)))
    return JsonObject(root + ("trip" to JsonObject(trip + ("summary" to summary)))).toString()
}

/** One call the code under test made. */
class Request(
    val method: String,
    val path: String,
    val query: List<Pair<String, String>>,
    val body: String?,
    val bearer: String? = null,
    val server: String? = null,
    val preferAsync: Boolean = false,
) {
    fun param(name: String): String? = query.firstOrNull { it.first == name }?.second
    fun params(name: String): List<String> = query.filter { it.first == name }.map { it.second }

    /** Sent as a long search nobody is waiting for (`BackgroundSearch`). */
    val background get() = lane != null
    var lane: String? = null

    /** The JSON a POST sent. */
    val json: JsonObject get() = Json.parseToJsonElement(checkNotNull(body) { "$method $path has no body" }).jsonObject

    override fun toString() = "$method $path ${body ?: query}"
}

/** Follows keys into a JSON object: `request.json.at("costing_options", "auto", "speed_types")`. */
fun JsonObject.at(vararg keys: String): JsonElement? {
    var here: JsonElement? = this
    for (key in keys) here = (here as? JsonObject)?.get(key)
    return here
}

val JsonElement?.text: String? get() = (this as? JsonPrimitive)?.content

/**
 * The gateway, answered from fixtures: path (+ what was asked) → answer. Every request is
 * recorded. Rules added later win; a request no rule answers gets a 404, like an unknown path.
 */
class FakeHttp : Http {
    override var serverUrl = ""
    val requests = ArrayList<Request>()

    /** Called for every request as it is made (e.g. to note the virtual time). */
    var onRequest: (Request) -> Unit = {}
    private val rules = ArrayList<Pair<String, suspend (Request) -> HttpResponse?>>()

    /** Answers requests to `path`; a rule that returns null leaves the request to earlier rules. */
    fun on(path: String, answer: suspend (Request) -> HttpResponse?) {
        rules += path to answer
    }

    fun to(path: String): List<Request> = requests.filter { it.path == path }

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse =
        answer(Request("GET", path, query, null))

    override suspend fun postJson(path: String, body: String): HttpResponse =
        answer(Request("POST", path, emptyList(), body))

    override suspend fun getFromServer(path: String, query: List<Pair<String, String>>, server: String, preferAsync: Boolean): HttpResponse =
        answer(Request("GET", path, query, null, server = server, preferAsync = preferAsync))

    override suspend fun postJsonToServer(path: String, body: String, server: String): HttpResponse =
        answer(Request("POST", path, emptyList(), body, server = server))

    override suspend fun send(method: String, path: String, body: String?, bearer: String?, server: String?): HttpResponse =
        answer(Request(method, path, emptyList(), body, bearer, server))

    private suspend fun answer(request: Request): HttpResponse {
        request.lane = currentCoroutineContext()[BackgroundSearch]?.lane
        requests += request
        onRequest(request)
        for ((path, rule) in rules.asReversed()) {
            if (path == request.path) rule(request)?.let { return it }
        }
        return HttpResponse(404, """{"error":"not found"}""")
    }
}

/** Writes down what navigation says instead of saying it. */
class FakeVoice : Voice {
    class Said(val text: String, val interrupt: Boolean)

    val said = ArrayList<Said>()
    val texts: List<String> get() = said.map { it.text }
    var stops = 0

    /** Set by a test to stand for "something is being said right now". */
    override var isSpeaking = false

    override fun speak(text: String, interrupt: Boolean) {
        said += Said(text, interrupt)
    }

    override fun stop() {
        stops++
        isSpeaking = false
    }
}

private val MEASURES = mapOf(
    "carriagewayClosures" to "Carriageway closed",
    "roadClosed" to "Road closed",
    "laneClosures" to "Lanes closed",
    "MaintenanceWorks" to "Maintenance works",
    "bridgeOpen" to "Bridge open for shipping",
)

/** Stand-ins for English speech. The resource strings themselves are tested on Android. */
open class EnglishStrings(override val distanceUnits: DistanceUnits = DistanceUnits.KILOMETRES) : AppStrings {
    override val language = "en"
    override val locale = "en-US"
    override val myLocation = "Your location"
    override val plusCode = "Plus code"
    override val minAbbr = "min"
    override val hourAbbr = "h"
    override val rerouting = "Recalculating…"
    override val routeFromHere = "Route from your location…"
    override val toRoute = "Make your way to the route on the map."
    override val routeEnd = "End of route"
    override fun routeEndsShort(distance: String) = "The route ends $distance from the destination."
    override val arrived = "You have arrived"
    override val closedAheadSpoken = "The road ahead is closed. Taking another route."
    override val closureAheadSpoken = "Closure ahead. Taking another route."
    override val backToOldRoute = "Back to the old route"
    override val routeTimeRestricted = "routeTimeRestricted"
    override val routePassesClosure = "routePassesClosure"
    override val measureRamp = "ramp"

    override fun arriveAtStop(n: Int) = "Arrive at stop $n"
    override fun inDistance(distance: String, text: String) = "In $distance, $text"
    override fun spokenDistance(distance: DistanceReading): String {
        val unit = when (distance.unit) {
            DistanceUnit.METRE -> "metres"
            DistanceUnit.KILOMETRE -> if (distance.value == 1.0) "kilometre" else "kilometres"
            DistanceUnit.FOOT -> "feet"
            DistanceUnit.MILE -> if (distance.value == 1.0) "mile" else "miles"
        }
        return "${distance.number(java.util.Locale.ENGLISH)} $unit"
    }
    override fun stopReached(name: String) = "Stop reached: $name"
    override fun stopVisited(name: String) = "Were you at $name?"
    override fun trafficAhead(what: String, distance: String) = "Traffic report ahead in $distance: $what."
    override fun roadClosedAhead(distance: String) = "In $distance the road is closed."
    override fun roadClosedAheadOn(road: String, distance: String) = "In $distance the road is closed: $road."
    override fun fasterRouteSpoken(minutes: Int) = "Traffic ahead. Taking a route that is $minutes minutes faster."
    override fun landmarkSpoken(name: String) = "Near $name."
    override fun nearStreet(street: String) = "near $street"
    override fun measure(code: String): String? = MEASURES[code]
}

/** The words of res/values-de/strings.xml the shared code uses. */
class GermanStrings : EnglishStrings() {
    override val language = "de"
    override val locale = "de-DE"
    override val minAbbr = "Min."
    override val hourAbbr = "Std."

    override fun inDistance(distance: String, text: String) = "In $distance: $text"
    override fun spokenDistance(distance: DistanceReading) = "${distance.value.toInt()} Metern"
}

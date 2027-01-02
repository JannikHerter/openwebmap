package org.openwebmap.app

import android.content.Context
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.location.LocationProvider

/** In front of Cologne Cathedral: where the test phone "is". */
val COLOGNE = LngLat(6.9583, 50.9413)

/** The tram stop Rudolfplatz of `search-tramstop.json`. */
val TRAM_STOP = LngLat(6.9399481, 50.9361799)

/**
 * The gateway's answers from files recorded from a real stack (androidTest/assets/fixtures),
 * so the UI tests need no server: search knows "Rudolfplatz", routes go from the cathedral
 * to Rudolfplatz and a track follows the line the app sent.
 */
class FakeHttp(private val context: Context) : Http {
    // (on the JVM the tests' assets are files, not in the app's)
    private fun fixture(name: String) =
        listOf("src/androidTest/assets", "src/test/resources").map { java.io.File("$it/fixtures/$name") }
            .firstOrNull(java.io.File::isFile)?.readText()
            ?: context.assets.open("fixtures/$name").bufferedReader().use { it.readText() }

    private val empty = """{"type":"FeatureCollection","features":[]}"""

    /** While set, the search's answers wait for it: a test acts in the meantime. */
    @Volatile
    var searchHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    /** What the search along the route answers instead of the recorded fuel stations. */
    @Volatile
    var alongResponse: String? = null

    /** A card can show its first photo and description while the rest are held. */
    @Volatile
    var galleryHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    override suspend fun getFromServer(path: String, query: List<Pair<String, String>>, server: String, preferAsync: Boolean): HttpResponse {
        val held = galleryHeld
        if (held == null || path != "/api/places/v1/media" || query.any { it.first == "brief" }) return get(path, query)
        val media = org.json.JSONObject(fixture("place-media.json"))
        if (preferAsync) return HttpResponse(202, media.put("pending", true).toString())
        held.await()
        media.getJSONArray("photos").put(org.json.JSONObject(
            """{"url":"/api/places/v1/image/more","sourceUrl":"https://commons.wikimedia.org/wiki/File:More.jpg",
                "source":"Wikimedia Commons","author":"B. Author","license":"CC BY-SA 4.0"}""",
        ))
        return HttpResponse(200, media.toString())
    }

    @Volatile
    var panoramaAvailable = true

    override suspend fun getBytes(pathAndQuery: String, maxBytes: Int, server: String?): ByteArray? {
        if (pathAndQuery.startsWith("/api/places/v1/weather-map/")) return forecastPictures[pathAndQuery.substringAfterLast('/')]
        val gallery = galleryHeld != null && pathAndQuery == "/api/places/v1/image/def?src=y"
        if (!gallery && (pathAndQuery != "/api/places/v1/image/panorama" || !panoramaAvailable)) return null
        val image = android.graphics.Bitmap.createBitmap(64, 32, android.graphics.Bitmap.Config.RGB_565)
        val bytes = java.io.ByteArrayOutputStream()
        image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, bytes)
        return bytes.toByteArray()
    }

    val weatherRequests = java.util.concurrent.CopyOnWriteArrayList<String>()

    @Volatile
    var placeForecast: String? = null

    @Volatile
    var placeAir: String? = null

    @Volatile
    var reviews: String? = null

    /** While set, a place's reviews wait for it; false: the request fails. */
    @Volatile
    var reviewsHeld: kotlinx.coroutines.CompletableDeferred<Boolean>? = null

    /** A review as signed, by its id. */
    val reviewOriginals = java.util.concurrent.ConcurrentHashMap<String, String>()

    /** Takes a signed review (its JWT), an edit or a deletion; false refuses it. Never sent to Mangrove. */
    @Volatile
    var onReview: suspend (String) -> Boolean = { false }

    /** The weather service's answer about warnings; without one there are none. */
    @Volatile
    var warnings: String? = null

    /** The answers about the warnings on the map, and about those that were tapped; without one the server fails. */
    @Volatile
    var warningsMap: String? = null

    @Volatile
    var warningAreas: String? = null

    /** The hours of the wind and temperature map, and the picture of each field; without them the server fails. */
    @Volatile
    var forecastMap: String? = null

    @Volatile
    var forecastPictures: Map<String, ByteArray> = emptyMap()

    /** What `/v1/fuel` answers instead of the example's prices. */
    @Volatile
    var fuelPrices: String? = null

    /** Hold a charger's answer on return to its card, or make the live feeds unavailable. */
    @Volatile
    var chargingReply: (suspend () -> HttpResponse)? = null

    @Volatile
    var liveDown = false

    /** While set, a car park's usual chart (`/v1/parking/typical`) waits for it. */
    @Volatile
    var typicalHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    /** What stops' boards were asked for, and whether they get an answer. */
    val boardAsked = java.util.concurrent.CopyOnWriteArrayList<Map<String, String>>()

    @Volatile
    var boardDown = false

    @Volatile
    var changeBoard: (String) -> String = { it }

    @Volatile
    var changeTrafficSources: (String) -> String = { it }

    /** A station whose local stops are closer to its pin than its trains. */
    @Volatile
    var localBoard: String? = null

    @Volatile
    var boardTrip: String? = null

    /** The publishers of the aerial photos in a view, by its west edge; null: the request fails. */
    @Volatile
    var imagery: (Double) -> List<String>? = { null }

    /** The areas whose publishers were asked for (`bbox`), in order. */
    val imageryAsked = java.util.concurrent.CopyOnWriteArrayList<String>()

    /** Lets a test keep a contour tile in flight until MapLibre retires its source. */
    @Volatile
    var onTerrainRequest: suspend () -> Unit = {}

    override suspend fun getRange(path: String, offset: Long, length: Int): ByteArray? {
        if (path == "/tiles/terrain.pmtiles") onTerrainRequest()
        return null
    }

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse {
        if (path == "/api/search/reverse" && query.none { it.first == "osm_tag" }) reverseAsked += query.toMap()
        // (when it is sent, as a server would see it: one cancelled during the latency too)
        if (path.startsWith("/api/traffic/v1/")) query.firstOrNull { it.first == "bbox" }?.let { trafficBoxes += it.second }
        when (path) {
            "/api/places/v1/forecast", "/api/places/v1/warnings", "/api/places/v1/air" -> weatherRequests += path.substringAfterLast('/')
        }
        // a little latency, as a network has: loading states get shown
        delay(30)
        if (path == "/api/search/api") searchAsked += query.toMap()
        if (path == "/api/search/api") searchHeld?.await()
        if (path == "/api/places/v1/parking/typical") typicalHeld?.await()
        if (liveDown && path in setOf("/api/places/v1/parking", "/api/places/v1/fuel", "/api/places/v1/charging")) return HttpResponse(503, "")
        if (path == "/api/places/v1/charging") chargingReply?.let { return it() }
        if (path == "/api/places/v1/reviews" && reviewsHeld?.await() == false) return HttpResponse(503, "")
        if (path.startsWith("/api/places/v1/live/")) liveHeld?.await()
        if (path == "/api/transit/v6/plan") planQueries += query.toMap()
        if (path == "/api/transit/v6/chances") chancesHeld?.await()
        if (path == "/api/transit/v6/plan" && query.any { it.first == "pageCursor" }) pageHeld?.await()
        if (path == "/api/transit/v6/plan" && sharesVehicles(query) && sharingHeld?.await() == false) return HttpResponse(503, "")
        if (path == "/api/transit/v6/plan" && !sharesVehicles(query) && ("missedChanges" to "true") in query) ordinaryHeld?.await()
        if (path == "/api/transit/v6/stoptimes") {
            boardAsked += query.toMap()
            if (boardDown) return HttpResponse(503, "")
            if (query.contains("radius" to "150")) localBoard?.let { return HttpResponse(200, it) }
        }
        if (path == "/api/search/reverse" && query.any { it.first == "osm_tag" }) nearbyAsked += query.toMap()
        val q = query.firstOrNull { it.first == "q" }?.second.orEmpty().lowercase()
        val body = when {
            path == "/api/search/api" && q.startsWith("rudolf") -> fixture("search-rudolfplatz.json")
            path == "/api/search/api" && q == "berlin zoo" ->
                """{"features":[{"geometry":{"coordinates":[13.3392306,52.5084494]},"properties":{
                    "osm_type":"W","osm_id":9393789,"name":"Berlin Zoo","local_name":"Zoo Berlin",
                    "street":"Hardenbergplatz","housenumber":"8","postcode":"10787","city":"Berlin"}}]}"""
            // the tram stop of that name alone
            path == "/api/search/api" && q.startsWith("tram") -> fixture("search-tramstop.json")
            // the second of Rudolfplatz's results alone
            path == "/api/search/api" && q.startsWith("marie") -> org.json.JSONObject(fixture("search-rudolfplatz.json")).let {
                it.put("features", org.json.JSONArray().put(it.getJSONArray("features").getJSONObject(1))).toString()
            }
            // The stop in route/koeln-car-stop.json.
            path == "/api/search/api" && q == "köln hauptbahnhof" ->
                """{"features":[{"geometry":{"type":"Point","coordinates":[6.9573,50.9430]},"properties":{"name":"Köln Hbf","osm_type":"N","osm_id":1,"osm_key":"railway","osm_value":"station"}}]}"""
            path == "/api/search/api" && q == "köln" ->
                """{"features":[{"geometry":{"type":"Point","coordinates":[6.96,50.938]},"properties":{"name":"Köln","type":"city","osm_type":"R","osm_id":62578,"osm_key":"place","osm_value":"city"}}]}"""
            path == "/api/search/api" -> """{"features":[]}"""
            path == "/api/search/inside" && query.contains("osm" to "W9393789") -> fixture("inside-zoo.json")
            // car parks: the same places as car parks (a card opened from the list is one)
            path == "/api/search/reverse" && query.any { it == ("osm_tag" to "amenity:parking") } ->
                fixture("nearby-fuel.json").replace(Regex("\"osm_value\": *\"fuel\""), "\"osm_value\":\"parking\"")
            // A full restaurant answer hides a takeaway that opens late on Saturdays.
            path == "/api/search/reverse" && query.any { it == ("osm_tag" to "amenity:food_court") } -> {
                fun food(id: Int, kind: String, name: String, hours: String) =
                    """{"type":"Feature","geometry":{"type":"Point","coordinates":[${6.959 + id / 10000.0},50.9413]},"properties":{"osm_type":"N","osm_id":$id,"osm_key":"amenity","osm_value":"$kind","name":"$name","extra":{"opening_hours":"$hours"}}}"""
                val places = if (query.any { it == ("osm_tag" to "amenity:restaurant") }) {
                    // The client drops the name starting with a number after the server's limit.
                    (1..50).map { food(it, "restaurant", if (it == 1) "1 Lunch" else "Lunch $it", "11:00-14:00") }
                } else listOf(food(51, "fast_food", "Night Kitchen", "Sa 18:00-04:00"))
                """{"type":"FeatureCollection","features":[${places.joinToString(",")}]}"""
            }
            // supermarkets: three without opening hours (never "open now") nearby, a 24/7 one
            // only in the widest answer (25 km)
            path == "/api/search/reverse" && query.any { it == ("osm_tag" to "shop:supermarket") } -> {
                fun shop(id: Int, name: String, lon: Double, hours: String?) =
                    """{"type":"Feature","geometry":{"type":"Point","coordinates":[$lon,50.9413]},"properties":{"osm_type":"N","osm_id":$id,"osm_key":"shop","osm_value":"supermarket","name":"$name","countrycode":"DE","extra":{${hours?.let { "\"opening_hours\":\"$it\"" } ?: ""}}}}"""
                val near = (1..3).map { shop(it, "Corner Shop $it", 6.9590 + it / 1000.0, null) }
                val wide = (query.firstOrNull { it.first == "radius" }?.second?.toDoubleOrNull() ?: 0.0) >= 25.0
                val all = if (wide) near + shop(99, "Night Shop", 7.05, "24/7") else near
                """{"type":"FeatureCollection","features":[${all.joinToString(",")}]}"""
            }
            path == "/api/search/reverse" && query.any { it == ("osm_tag" to "leisure:playground") } ->
                """{"features":[{"geometry":{"type":"Point","coordinates":[6.959,50.9413]},"properties":{"osm_type":"N","osm_id":1,"osm_key":"leisure","osm_value":"playground","name":"Räuberwald"}}]}"""
            path == "/api/search/reverse" && meetingTimes != null && query.contains("osm_tag" to "amenity:cafe") ->
                """{"features":[{"geometry":{"coordinates":[6.95,50.939]},"properties":{"name":"Café","osm_type":"N","osm_id":11,"osm_key":"amenity","osm_value":"cafe"}}]}"""
            path == "/api/search/reverse" && query.any { it.first == "osm_tag" } -> fixture("nearby-fuel.json")
            path == "/api/places/v1/charging/along" && query.none { it.first == "minKw" } ->
                """{"locations":[{"id":"A","operator":"City power","lngLat":[6.95,50.94],"source":"bnetza"}]}"""
            path == "/api/search/along" -> alongResponse ?:
                org.json.JSONObject(fixture("nearby-fuel.json")).put("total", if (q.isEmpty()) 90 else 4).put("complete", q.isEmpty()).toString()
            path == "/api/search/reverse" -> fixture("reverse-dom.json")
            path == "/api/search/inside" && query.contains("osm" to "W101") -> {
                // A museum where neither restaurant is in the four-place preview.
                fun entry(id: Int, key: String, value: String, name: String) =
                    """{"geometry":{"coordinates":[6.958,50.941]},"properties":{"osm_type":"N","osm_id":$id,"osm_key":"$key","osm_value":"$value","name":"$name","extra":{"level":"-1"}}}"""
                val art = (1..4).map { entry(it, "tourism", "artwork", "Garden $it") }
                val food = listOf(entry(5, "amenity", "cafe", "Garden Café"), entry(6, "amenity", "restaurant", "The Terrace"))
                """{"features":[${(art + food).joinToString(",")}],"venue":{"bbox":[6.95,50.94,6.96,50.95]}}"""
            }
            path == "/api/traffic/v1/flow/shapes" -> """{"epoch":"test","precision":5,"sources":[],"features":[]}"""
            path == "/api/traffic/v1/flow/speeds" -> """{"epoch":"test","speeds":[],"measuredAt":{}}"""
            path == "/api/traffic/v1/events" -> trafficEvents ?: empty
            path == "/api/traffic/v1/events/along" && query.contains("closing" to "1") -> comparisonClosures ?: empty
            path == "/api/traffic/v1/events/along" && query.none { it.first == "active" } -> plannedEvents ?: empty
            // one of them in full
            path.startsWith("/api/traffic/v1/events/") && path != "/api/traffic/v1/events/along" -> {
                val id = path.substringAfterLast('/')
                val all = trafficEvents?.let { org.json.JSONObject(it).getJSONArray("features") }
                (0 until (all?.length() ?: 0)).map { all!!.getJSONObject(it) }
                    .firstOrNull { it.getJSONObject("properties").optString("id") == id }?.toString()
                    ?: return HttpResponse(404, "")
            }
            path.startsWith("/api/traffic/v1/events") -> empty
            path == "/api/traffic/v1/sources" -> changeTrafficSources(fixture("traffic-sources.json"))
            path.startsWith("/api/places/v1/live/") ->
                liveShared?.let { """{"iv":"${it.iv}","data":"${it.data}"}""" } ?: return HttpResponse(404, "")
            path == "/api/transit/v6/plan" && ("directModes" to "RENTAL") in query -> fixture("direct-rentals.json")
            path == "/api/transit/v6/plan" && walkOnly && query.none { it.first == "pageCursor" } ->
                org.json.JSONObject(fixture(transitPlan)).let {
                    // the way on foot: the first connection's walk to the stop
                    val trip = it.getJSONArray("itineraries").getJSONObject(0)
                    trip.put("legs", org.json.JSONArray().put(trip.getJSONArray("legs").getJSONObject(0))).put("duration", 3993)
                    it.put("itineraries", org.json.JSONArray()).put("direct", org.json.JSONArray().put(trip)).toString()
                }
            path == "/api/transit/v6/plan" && sharesVehicles(query) && query.any { it.first == "pageCursor" } -> withSharedBikes(fixture(transitPlan)).replace("2026-11-20T", "2026-11-21T")
            path == "/api/transit/v6/plan" && sharesVehicles(query) && sharedTrips -> withChances(withSharedBikes(fixture(transitPlan)), query, "with-bikes")
            path == "/api/transit/v6/plan" && ("chances" to "true") in query -> withChances(changePlan(fixture(transitPlan)), query, "c1")
            path == "/api/transit/v6/chances" && ("id" to "with-bikes") in query ->
                """{"trips":[{"chances":{"likely":"2026-11-20T18:28:00Z","sure":"2026-11-20T19:07:00Z"},"recommended":true}]}"""
            path == "/api/transit/v6/chances" ->
                """{"trips":[{"chances":{"likely":"2026-11-20T18:28:00Z","sure":"2026-11-20T18:51:00Z"},"recommended":true},{"chances":{"likely":"2026-11-20T18:35:00Z","sure":"2026-11-20T18:40:00Z","guessed":true}}]}"""
            path == "/api/transit/v6/plan" -> if (noTransitRoute) return HttpResponse(404, "") else changePlan(fixture(transitPlan))
            // where public transport gets one in time: a square per step, its edge in the north
            path == "/api/transit/v1/reach" -> {
                if (noReach) return HttpResponse(404, "")
                val asked = query.toMap()
                reachQueries += asked
                onReachRequest()
                if (nothingLeaves) return HttpResponse(200, """{"features":[],"none":"no-departures"}""")
                val steps = asked.getValue("contours").split(",").map(String::toInt).sortedDescending().joinToString(",") { min ->
                    val (w, e, s, n) = listOf(6.94 - min * 0.002, 6.94 + min * 0.002, 50.94 - min * 0.001, 50.94 + min * 0.001)
                    """{"properties":{"contour":$min,"label":[$e,$n]},"geometry":{"coordinates":[[[[$w,$s],[$e,$s],[$e,$n],[$w,$n],[$w,$s]]]]}}"""
                }
                """{"features":[$steps]}"""
            }
            // where Tours to a goal start: two stops an hour and a half's hike from it
            path == "/api/transit/v1/tour-starts" ->
                """{"stops":[{"id":"a","name":"Köln West","lat":50.94,"lon":6.93,"timeS":5400},{"id":"b","name":"Köln Süd","lat":50.92,"lon":6.94,"timeS":6000}],"carParks":[]}"""
            // the server names a publisher the app wasn't built with, and its page with all of them
            path == "/api/transit/v6/stoptimes" -> fixture("transit-stoptimes.json").replace(
                // (recorded without the trips' first stops)
                """"headsign":""",
                """"tripFrom":{"name":"Köln Hansaring"},"headsign":""",
            ).replaceFirst(
                "{",
                """{"credits":{"timetables":[{"name":"DELFI e.V.","licence":"CC BY 4.0"},{"name":"SNCF","licence":"ODbL"}],"realtime":[{"name":"DELFI e.V.","licence":"CC BY-SA 4.0"}],"sharing":[],"page":"/api/transit/v1/credits"},""",
            ).let(changeBoard)
            // A short test run for the board's first S 12, with a call on each side of Köln Hbf.
            path == "/api/transit/v6/trip" && query.toMap()["tripId"] == "20261120_18:29_de_3485715792" ->
                """{"legs":[{"tripId":"20261120_18:29_de_3485715792",
                  "from":{"name":"Köln Hansaring","scheduledDeparture":"2026-11-20T17:47:00Z"},
                  "intermediateStops":[{"name":"Köln Hbf","stopId":"de_de:05315:11201","scheduledArrival":"2026-11-20T17:49:00Z","scheduledDeparture":"2026-11-20T17:50:00Z"}],
                  "to":{"name":"Hennef Bf","scheduledArrival":"2026-11-20T18:20:00Z"}}]}"""
            path == "/api/transit/v6/trip" -> {
                val id = query.toMap()["tripId"].orEmpty()
                runsAsked += id
                boardTrip ?: run(id) ?: return HttpResponse(503, "")
            }
            // hikes by public transport: a Stage of 3.5 km between two stops, and one the service
            // had no heights for (no ascentM/descentM: the climb is unknown, not 0 m)
            path == "/api/transit/v1/hikes" ->
                """{"stages":[{"route":{"id":"r1","name":"Rheinsteig","network":"rwn"},"from":{"stopId":"a","name":"Köln West","lat":50.94,"lon":6.93,"travelS":1800},"to":{"stopId":"b","name":"Köln Süd","lat":50.92,"lon":6.94},"lengthM":3500,"ascentM":120,"descentM":80,"hikeS":11000,"shape":"_f|uHoohi@n}@g^n}@g^"},""" +
                    """{"route":{"id":"r2","name":"Eifelsteig","network":"rwn"},"from":{"stopId":"c","name":"Kall","lat":50.55,"lon":6.56,"travelS":3600},"to":{"stopId":"d","name":"Gemünd","lat":50.58,"lon":6.5},"lengthM":12000,"hikeS":10800,"shape":"_f|uHoohi@n}@g^n}@g^"}]}"""
            path == "/api/places/v1/imagery/sources" -> {
                val box = query.toMap()["bbox"].orEmpty()
                imageryAsked += box
                val names = imagery(box.substringBefore(',').toDouble()) ?: return HttpResponse(502, "")
                """{"sources":[${names.joinToString(",") { """{"id":"x","attribution":"$it"}""" }}],"minZoom":5,"maxZoom":19}"""
            }
            path == "/api/places/v1/media" -> fixture("place-media.json")
            path == "/api/places/v1/reviews" && query.contains("osm" to "node/5245035979") ->
                """{"reviews":[{"opinion":"Nice","nickname":"Bo","license":"CC BY-SA 3.0","modified":true,"url":"https://mangrove.reviews/list?signature=import-1"},
                   {"rating":75,"license":"CC BY 4.0"}],"count":2,"average":75,"source":"Mangrove Reviews","license":"CC BY-SA 3.0, CC BY 4.0"}"""
            path == "/api/places/v1/reviews" -> reviews ?: return HttpResponse(404, "")
            path.startsWith("/api/places/v1/reviews/original/") ->
                reviewOriginals[path.substringAfterLast('/')] ?: return HttpResponse(404, "")
            path == "/api/places/v1/street" -> """{"picture":null}"""
            path == "/api/places/v1/street/viewpoints" -> """
                {"pictures":[
                  {"id":"7","collection":"commons","lngLat":[6.9603,50.9413],"panorama":true,"url":"/api/places/v1/image/panorama","source":"Wikimedia Commons","sourceUrl":"https://commons.wikimedia.org/wiki/File:x.jpg","author":"Test photographer","license":"CC BY-SA 4.0"},
                  {"id":"8","collection":"sequence","lngLat":[6.96041,50.9413],"url":"/api/places/v1/image/flat","sourceUrl":"https://api.panoramax.xyz/","license":"CC BY 4.0"}
                ]}
            """.trimIndent()
            path == "/api/places/v1/forecast" -> placeForecast ?: fixture("forecast.json")
            path == "/api/places/v1/warnings" && warnings != null -> warnings!!
            path == "/api/places/v1/warnings/map" -> warningsMap ?: return HttpResponse(503, "")
            path == "/api/places/v1/weather-map" -> forecastMap ?: return HttpResponse(503, "")
            path == "/api/places/v1/warnings/areas" -> warningAreas ?: return HttpResponse(503, "")
            // A measurement and forecast so the map shows the radar controls.
            path == "/api/places/v1/radar/frames" ->
                """{"frames":[{"id":"202611201745","time":"2026-11-20T17:45:00Z"},{"id":"202611201800","time":"2026-11-20T18:00:00Z","forecast":true}],"now":"202611201745","bounds":[1,45,17,56],"around":{"bounds":[-12,36,32,64]}}"""
            // two stations in Köln measured at 17:00, a Belgian one at 15:00 (old by the tests' clock)
            path == "/api/places/v1/air/stations" -> fixture("air-stations.json")
            path == "/api/places/v1/air" -> placeAir ?: return HttpResponse(503, "")
            // live free spaces at the first of the nearby places (the "Total" in nearby-fuel.json)
            path == "/api/places/v1/parking" ->
                """{"sites":[{"id":"rdw:1","name":"Total","lngLat":[6.96215,50.93139],"capacity":300,"free":12,"source":"rdw","updated":"2026-12-01T10:00:00Z"}]}"""
            // how full it usually is: 40 % at every hour
            path == "/api/places/v1/parking/typical" ->
                """{"id":"rdw:1","week":${List(7) { List(24) { 40 } }},"since":"2026-11-20"}"""
            // prices for the same Total (the example in MTS-K's structure, marked as such)
            path == "/api/places/v1/fuel" -> fuelPrices ?:
                """{"stations":[{"id":"mtsk:0e2a1c3b-0000-4000-8000-000000000009","name":"TotalEnergies Köln","brand":"TotalEnergies","address":"Luxemburger Str. 1, 50674 Köln","lngLat":[6.96215,50.93139],"prices":{"e5":1.789,"e10":1.729,"diesel":1.659},"source":"example"}],"max":[]}"""
            // Munich, then the same area widened one cell to the east.
            path == "/tiles/offline/corridor/h1xa.json" ->
                """{"built":"20499b179c1f53b7","bbox":[11.5,48,11.75,48.25],"cells":1,"mapBytes":11263549,"routingBytes":114493440,"routingGzBytes":45116701}"""
            path == "/tiles/offline/corridor/h1xa-h1xb.json" ->
                """{"built":"20499b179c1f53b7","bbox":[11.5,48,12,48.25],"cells":2,"mapBytes":15872957,"routingBytes":124753920,"routingGzBytes":49263887}"""
            path == "/tiles/offline/regions.json" ->
                """{"regions":[
                    {"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":11884984,"routingBytes":241356800,"built":"20261128T130623Z"},
                    {"id":"belgie","name":"België / Belgique","bbox":[2.5,49.4,6.5,51.6],"mapBytes":12000000,"routingBytes":250000000,"built":"20261128T130623Z"}
                ]}"""
            else -> return HttpResponse(404, "Not found")
        }
        return HttpResponse(200, body)
    }

    /** The parameters of each nearby lookup (a category list) asked for, in order. */
    val nearbyAsked = java.util.concurrent.CopyOnWriteArrayList<Map<String, String>>()
    val reverseAsked = java.util.concurrent.CopyOnWriteArrayList<Map<String, String>>()

    /** The parameters of each search asked for, in order. */
    val searchAsked = java.util.concurrent.CopyOnWriteArrayList<Map<String, String>>()

    /** The traffic reports of every view (`/api/traffic/v1/events`, brief GeoJSON); none while null. */
    @Volatile
    var trafficEvents: String? = null

    /** The areas the traffic overlay asked about (`bbox`: west,south,east,north), in order. */
    val trafficBoxes = java.util.concurrent.CopyOnWriteArrayList<String>()

    /** The latest position of every share the relay is asked about (sealed with its link's key). */
    @Volatile
    var liveShared: org.openwebmap.app.core.live.LiveBlob? = null

    /** While set, the relay's answers to viewers wait for it. */
    @Volatile
    var liveHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    @Volatile
    var transitPlan = "transit-plan.json"

    @Volatile
    var changePlan: (String) -> String = { it }

    /** Whether a plan with shared vehicles has any; its earlier and later pages always have some. */
    @Volatile
    var sharedTrips = true

    /** While set, plans with shared vehicles wait for it; false: they fail. */
    @Volatile
    var sharingHeld: kotlinx.coroutines.CompletableDeferred<Boolean>? = null

    /** How sure the arrivals are, and another page of connections, wait for these. */
    var chancesHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null
    var pageHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    /** Hold the ordinary connections while rental trips arrive. */
    @Volatile
    var ordinaryHeld: kotlinx.coroutines.CompletableDeferred<Boolean>? = null

    /** While set, a plan sends its first two trips at once and all of it only when this is there. */
    @Volatile
    var planHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    override suspend fun getLines(path: String, query: List<Pair<String, String>>, onFirst: suspend (String) -> Unit): HttpResponse {
        val held = planHeld ?: return get(path, query)
        onFirst(org.json.JSONObject(fixture(transitPlan)).apply { getJSONArray("itineraries").remove(2) }.toString())
        held.await()
        return get(path, query)
    }

    private fun sharesVehicles(query: List<Pair<String, String>>) = ("directModes" to "WALK,RENTAL") in query

    /** The recorded connections as the service answers with shared bikes: the last walk is a ride. */
    private fun withSharedBikes(plan: String): String {
        val answer = org.json.JSONObject(plan)
        val trips = answer.getJSONArray("itineraries")
        for (i in 0 until trips.length()) {
            val legs = trips.getJSONObject(i).getJSONArray("legs")
            legs.getJSONObject(legs.length() - 1).put("mode", "RENTAL")
                .put("rental", org.json.JSONObject().put("providerId", "demo").put("systemName", "DemoRad").put("formFactor", "BICYCLE"))
        }
        return answer.toString()
    }

    private fun withChances(plan: String, query: List<Pair<String, String>>, id: String) =
        if (("chances" to "true") in query) plan.replaceFirst("{", """{"chancesId":"$id",""") else plan

    /** How late the rides of [transitPlan] run now, in minutes by trip id. The others' runs don't answer. */
    @Volatile
    var runsLate = emptyMap<String, Int>()

    /** The runs asked about, in order. */
    val runsAsked = java.util.concurrent.CopyOnWriteArrayList<String>()

    /** The run of a ride of [transitPlan] as `/v6/trip` answers it: with live times, from platform 12. */
    private fun run(id: String): String? {
        val late = runsLate[id] ?: return null
        fun later(time: String) = java.time.Instant.parse(time).plusSeconds(late * 60L).toString()
        fun legs(trip: org.json.JSONObject): List<org.json.JSONObject> = trip.getJSONArray("legs").let { legs -> (0 until legs.length()).map(legs::getJSONObject) }
            .flatMap { leg -> listOf(leg) + leg.optJSONObject("ifMissed")?.optJSONObject("itinerary")?.let(::legs).orEmpty() }
        val trips = org.json.JSONObject(fixture(transitPlan)).getJSONArray("itineraries")
        val leg = (0 until trips.length()).flatMap { legs(trips.getJSONObject(it)) }.first { it.optString("tripId") == id }
        leg.getJSONObject("from").put("departure", later(leg.getString("startTime"))).put("track", "12")
        leg.getJSONObject("to").put("arrival", later(leg.getString("endTime")))
        leg.put("realTime", true).put("startTime", later(leg.getString("startTime"))).put("endTime", later(leg.getString("endTime")))
        return org.json.JSONObject().put("legs", org.json.JSONArray().put(leg)).toString()
    }

    /** No connection at the time asked for, only a way on foot; earlier and later pages have some. */
    @Volatile
    var walkOnly = false

    /** The parameters of each transit plan asked for, in order. */
    val planQueries = java.util.concurrent.CopyOnWriteArrayList<Map<String, String>>()
    val isochroneMinutes = java.util.concurrent.CopyOnWriteArrayList<Int>()
    val reachQueries = java.util.concurrent.CopyOnWriteArrayList<Map<String, String>>()

    @Volatile
    var onReachRequest: suspend () -> Unit = {}

    @Volatile
    var noTransitRoute = false

    /** A server from before the area by public transport. */
    var noReach = false

    /** By public transport one gets nowhere: nothing leaves in the hour asked for. */
    @Volatile
    var nothingLeaves = false

    /** What was asked of the router, in order (the JSON bodies). */
    val routeRequests = java.util.concurrent.CopyOnWriteArrayList<String>()

    /** While set, the router's answers wait for it: a test looks at the screen meanwhile. */
    @Volatile
    var routesHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null
    /** A test can hold a request or answer it. Null uses the recorded route. */
    @Volatile
    var routeReply: (suspend (String) -> HttpResponse?)? = null
    @Volatile
    var optimizeReply: (suspend () -> HttpResponse)? = null
    @Volatile
    var bikeEstimateHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null
    @Volatile
    var routeFixture = "route-car.json"
    @Volatile
    var localRoute = false

    /** The selected route's surface, way types and hiking grades. */
    @Volatile
    var roadBreakdown: () -> String = { """{"edges":[]}""" }

    /** The country the router names for the route ("DE"), where its recording has none. */
    @Volatile
    var routeCountry: String? = null

    /** The gateway's X-Owm-Traffic-Missing header on route responses. */
    @Volatile
    var missingTraffic: String? = null

    @Volatile
    var limitsHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    /** A drive that takes another road only when the router respects live closures. */
    @Volatile
    var withoutClosures: String? = null
    @Volatile
    var comparisonClosures: String? = null
    @Volatile
    var plannedEvents: String? = null

    /** Optional road labels can be much slower than the actual directions. */
    @Volatile
    var labelsHeld: kotlinx.coroutines.CompletableDeferred<Unit>? = null
    val labelsRequested = kotlinx.coroutines.CompletableDeferred<Unit>()
    val labelsCancelled = kotlinx.coroutines.CompletableDeferred<Unit>()

    /** The live location relay: while `liveForgets`, it no longer knows a share (it has ended). */
    @Volatile
    var liveForgets = false

    /** While set, the relay can't create a share. */
    @Volatile
    var liveCreateFails = false

    /** The bodies of the shares created, in order. */
    val liveCreated = java.util.concurrent.CopyOnWriteArrayList<String>()

    override suspend fun send(method: String, path: String, body: String?, bearer: String?, server: String?): HttpResponse {
        delay(30)
        return when {
            // Three points on the recorded route, in order.
            path == "/tiles/junctions/cycling-13-101.json" ->
                HttpResponse(200, """{"tile":"cycling-13-101","radiusM":65000,"junctions":[[6.958223,50.94181,"031"],[6.952654,50.935401,"28"],[6.940819,50.936537,"16"]]}""")
            method == "POST" && path == "/api/places/v1/live" -> {
                if (liveCreateFails) return HttpResponse(503, "")
                liveCreated += body.orEmpty()
                val n = liveCreated.size
                val expires = java.time.Instant.now().plusSeconds(3600)
                HttpResponse(201, """{"id":"LiveShareTest000$n","token":"token$n","expiresAt":"$expires"}""")
            }
            path.startsWith("/api/places/v1/live/") -> HttpResponse(if (liveForgets) 404 else 204, "")
            else -> HttpResponse(404, "Not found")
        }
    }

    /** The "wrong data" reports sent, in order (the JSON bodies). */
    val fuelReports = java.util.concurrent.CopyOnWriteArrayList<String>()

    /** Answer the "wrong data" reports with 503. */
    @Volatile
    var fuelReportFails = false

    /** The OpenStreetMap notes sent, in order (the JSON bodies): answered here, never sent to OSM. */
    val notes = java.util.concurrent.CopyOnWriteArrayList<String>()

    @Volatile
    var noteStatus = 201

    /** The questions about a followed trip. */
    val followed = java.util.concurrent.CopyOnWriteArrayList<String>()

    /** Its first train is this late, minutes. */
    @Volatile
    var followedLate = 0L

    /** The recorded first connection's rides as they are now; what is left of it (unless they said they missed a train) and the others. */
    private fun followedTrip(body: String): String {
        followed += body
        val plan = org.json.JSONObject(changePlan(fixture(transitPlan))).put("chancesId", "c1")
        val trips = plan.getJSONArray("itineraries")
        val rides = org.json.JSONArray()
        val legs = trips.getJSONObject(0).getJSONArray("legs")
        for (i in 0 until legs.length()) legs.getJSONObject(i).takeIf { it.has("tripId") }?.let { leg ->
            val now = org.json.JSONObject(leg.toString())
            if (rides.length() == 0) for (time in listOf("startTime", "endTime")) {
                now.put(time, java.time.Instant.parse(now.getString(time)).plusSeconds(followedLate * 60).toString())
            }
            rides.put(now.put("realTime", true))
        }
        val own = "\"aboard\":false" !in body
        if (!own) trips.remove(0)
        return org.json.JSONObject().put("own", own).put("at", org.json.JSONObject().put("aboard", false)).put("rides", rides).put("plan", plan).toString()
    }

    /** The recording, with `routeCountry` in the summary of each leg (a trip of one leg: the trip's own). */
    private fun recordedRoute(): String {
        val recorded = fixture(routeFixture)
        val country = routeCountry ?: return recorded
        val answer = org.json.JSONObject(recorded)
        val others = answer.optJSONArray("alternates")
        val trips = listOf(answer) + List(others?.length() ?: 0) { others!!.getJSONObject(it) }
        for (trip in trips.map { it.getJSONObject("trip") }) {
            val summary = org.json.JSONObject(trip.getJSONObject("summary").toString())
                .put("admins", org.json.JSONArray().put(org.json.JSONObject().put("country_code", country)))
            val legs = trip.getJSONArray("legs")
            for (i in 0 until legs.length()) legs.getJSONObject(i).put("summary", summary)
        }
        return answer.toString()
    }

    /** Time each walk to the café at the speed in the matrix request. */
    @Volatile
    var meetingTimes: (suspend (Double) -> Pair<Int, Int>)? = null

    override suspend fun postJson(path: String, body: String): HttpResponse {
        if (path == "/api/transit/v6/follow") return HttpResponse(200, followedTrip(body))
        if (path == "/api/route/optimized_route") optimizeReply?.let { return it() }
        if (path == "/api/route/sources_to_targets") meetingTimes?.let { times ->
            val request = org.json.JSONObject(body)
            val (a, b) = times(request.getJSONObject("costing_options").getJSONObject("pedestrian").optDouble("walking_speed"))
            return HttpResponse(200, """{"sources":${request.get("sources")},"targets":${request.get("targets")},"sources_to_targets":[[{"time":$a}],[{"time":$b}]]}""")
        }
        if (path == "/api/route/route") routeRequests += body
        if (path == "/api/places/v1/fuel/complaints") fuelReports += body
        if (path == "/api/places/v1/notes") notes += body
        // long enough to see the screen while routes load
        delay(if (path == "/api/route/route") 300 else 30)
        if (path == "/api/route/route") {
            routesHeld?.await()
            routeReply?.invoke(body)?.let { return it }
            if ("\"costing\":\"bicycle\"" in body && "\"directions_type\":\"none\"" in body) bikeEstimateHeld?.await()
        }
        if (path == "/api/route/trace_attributes" && "\"edge.speed_limit\"" in body) limitsHeld?.let {
            it.await()
            return HttpResponse(200, fixture("trace/duesseldorf-speed-limits.json"))
        }
        if (path == "/api/route/trace_attributes" && "\"edge.names\"" in body) labelsHeld?.let { gate ->
            labelsRequested.complete(Unit)
            try {
                gate.await()
            } catch (e: kotlinx.coroutines.CancellationException) {
                if (e !is kotlinx.coroutines.TimeoutCancellationException) labelsCancelled.complete(Unit)
                throw e
            }
            return HttpResponse(200, """{"edges":[{"names":["Teststraße"],"length":1.0}]}""")
        }
        return when (path) {
            "/api/route/route" -> {
                val comparison = "\"current\"" !in body || "\"ignore_closures\":true" in body
                HttpResponse(200, withoutClosures?.takeIf { comparison } ?: recordedRoute(), local = localRoute, missingTraffic = missingTraffic)
            }
            "/api/route/trace_attributes" -> HttpResponse(200, if ("\"edge.sac_scale\"" in body) roadBreakdown() else """{"edges":[]}""")
            "/api/route/trace_route" -> if ("\"shape\":" in body) {
                val shape = org.json.JSONObject(body).getJSONArray("shape")
                val points = List(shape.length()) { i ->
                    val p = shape.getJSONObject(i)
                    LngLat(p.getDouble("lon"), p.getDouble("lat"))
                }
                val line = org.json.JSONObject.quote(encodePolyline(points, 6))
                val km = lineLength(points) / 1000
                HttpResponse(200, """{"trip":{"legs":[{"shape":$line,"maneuvers":[{"type":4,"begin_shape_index":${points.lastIndex}}]}],"summary":{"length":$km,"time":400}}}""")
            } else HttpResponse(200, """{"trip":{"summary":{"time":400}}}""")
            // five minutes everywhere, also from the first to the last (a stop's way without the stop)
            "/api/route/sources_to_targets" -> {
                val asked = org.json.JSONObject(body)
                val row = List(asked.getJSONArray("targets").length()) { """{"time":300}""" }
                HttpResponse(200, """{"sources_to_targets":${List(asked.getJSONArray("sources").length()) { row }}}""")
            }
            "/api/route/isochrone" -> {
                isochroneMinutes += org.json.JSONObject(body).getJSONArray("contours").getJSONObject(0).getInt("time")
                onReachRequest()
                HttpResponse(200, fixture("isochrone.json"))
            }
            "/api/places/v1/fuel/complaints" -> if (fuelReportFails) HttpResponse(503, "") else HttpResponse(200, """{"ok":true}""")
            "/api/places/v1/reviews" -> if (onReview(org.json.JSONObject(body).getString("jwt"))) HttpResponse(200, """{"ok":true}""") else HttpResponse(502, "")
            "/api/places/v1/notes" -> if (noteStatus != 201) HttpResponse(noteStatus, "") else HttpResponse(201, """{"id":7,"url":"https://www.openstreetmap.org/note/7"}""")
            else -> HttpResponse(404, "Not found")
        }
    }
}

/** A phone with location access; `null`: one without a fix. */
class FakeLocation(at: LngLat?) : LocationProvider {
    private val fix = at?.let { Fix(it, speedMps = 0.0, accuracyM = 5.0) }
    // (a test never waits for the app to take a position, as a satellite wouldn't)
    private val flow = MutableSharedFlow<Fix>(replay = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST).apply { fix?.let { tryEmit(it) } }
    override val fixes: SharedFlow<Fix> = flow
    override val hasPermission = true
    override val isEnabled = true
    override fun onPermissionChanged() = Unit
    override fun lastKnown(): Fix? = flow.replayCache.lastOrNull()

    suspend fun moveTo(at: LngLat, elapsedMs: Long? = null, speedMps: Double = 0.0, bearingDeg: Double? = null) {
        flow.emit(Fix(at, speedMps = speedMps, accuracyM = 5.0, bearingDeg = bearingDeg, elapsedMs = elapsedMs))
    }
}

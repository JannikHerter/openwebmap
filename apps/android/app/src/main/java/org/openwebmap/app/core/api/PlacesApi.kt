package org.openwebmap.app.core.api

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.mediaQuery
import java.util.Locale
import java.util.Optional
import kotlin.math.roundToInt

/*
 * What the places service knows about a spot (/api/places/v1, contract:
 * packages/shared/src/index.ts): photos and a description (Wikimedia Commons, Wikipedia,
 * Panoramax, through our own server: ADR 0005) and the weather forecast (DWD, MET Norway). A port of the
 * web app's place/PlaceMedia.tsx and weather/Forecast.tsx requests.
 */

@Serializable
data class PlacePhoto(
    /** Image on our own server (a signed proxy path, "/api/places/v1/image/…"). */
    val url: String = "",
    /** A smaller version of the same image, where the source offers one. */
    val smallUrl: String? = null,
    /** A list row's thumbnail (120 px, Commons only). */
    val thumbUrl: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    /** "photo" = picture of the place (Commons), "street" = street-level view (Panoramax). */
    val kind: String = "photo",
    /** How it was found ("osm", "wikidata", … "nearby": a file taken nearby whose title names the place). */
    val via: String? = null,
    val author: String? = null,
    val license: String? = null,
    /** Page of the photo at its source (for attribution and "more"). */
    val sourceUrl: String = "",
    val source: String = "",
)

/** [lang]: BCP 47 tag of the text's language; not always the UI language (the card then names it). */
@Serializable
data class PlaceDescription(val text: String = "", val source: String = "", val url: String = "", val license: String = "", val lang: String? = null)

/** Address and phone of the place's Wikidata item (CC0), for what OSM lacks (shared: `PlaceContact`). */
@Serializable
data class PlaceContact(
    /** As Wikidata writes it (P6375): "Museumstraat 1", "Hachmannplatz 16, 20099 Hamburg". */
    val address: String? = null,
    val postcode: String? = null,
    val phone: String? = null,
    val source: String = "",
    /** The item: https://www.wikidata.org/wiki/Q190804 */
    val url: String = "",
)

@Serializable
data class PlaceMedia(
    val photos: List<PlacePhoto> = emptyList(),
    val description: PlaceDescription? = null,
    /** Travel guide snippet (Wikivoyage) for towns and sights that have an article. */
    val travel: PlaceDescription? = null,
    /** Wikidata's one-line description ("Art museum in Amsterdam"), for a list row. */
    val summary: String? = null,
    /** A source didn't answer: what's missing may come next time (not to be cached). */
    val incomplete: Boolean = false,
    /** Address and phone from Wikidata, when its item has them. */
    val contact: PlaceContact? = null,
)

/**
 * A nearby list row's picture and line (web: CategoryPanel.tsx `RowMedia`): the first photo's
 * thumbnail with its credit (author · licence · source) and page, and Wikidata's description.
 * All null: the service had nothing to show (kept, so it isn't asked again).
 */
data class RowMedia(
    val thumb: String? = null,
    val credit: String? = null,
    val sourceUrl: String? = null,
    val summary: String? = null,
    /** A source didn't answer: shown, but not kept (asked again next time). */
    val incomplete: Boolean = false,
) {
    val isEmpty get() = thumb == null && summary == null
}

private val FREE_LICENSE = Regex("""^(cc0|pd\b|public domain)""", RegexOption.IGNORE_CASE)

/** Licences a row credits in full: Creative Commons and the public domain, not GFDL-only (web: `ROW_LICENSE`). */
private val ROW_LICENSE = Regex("""^(cc[\s-]|cc0|pd\b|public domain)""", RegexOption.IGNORE_CASE)

/** "© author · licence · source"; no "©" in the public domain or under CC0 (web: nearbyRank.ts `photoCredit`). */
fun photoCredit(author: String?, license: String?, source: String?): String {
    val parts = listOfNotNull(author, license, source?.takeIf { it.isNotEmpty() }).joinToString(" · ")
    return if (FREE_LICENSE.containsMatchIn(license.orEmpty())) parts else "© $parts"
}

/**
 * A photo a list may show: one whose credit can be given (a Creative Commons licence, and an author
 * unless it is in the public domain or under CC0), else "© Wikimedia Commons" would name the host
 * (web: `creditable`).
 */
fun creditable(photo: PlacePhoto): Boolean {
    val license = photo.license?.trim().orEmpty()
    if (license.isEmpty() || !ROW_LICENSE.containsMatchIn(license)) return false
    return FREE_LICENSE.containsMatchIn(license) || !photo.author.isNullOrBlank()
}

/** OSM keys of an object's Panoramax pictures: MapComplete adds more as `panoramax:0`, `:1` … */
private val PANORAMAX_KEYS = listOf("panoramax", "panoramax:0", "panoramax:1", "panoramax:2", "panoramax:3")

/** Web: place/panoramax.ts. The picture ids of all of them, as one `panoramax` value. */
fun panoramaxTag(tags: Map<String, String>): String? =
    PANORAMAX_KEYS.mapNotNull { tags[it]?.trim()?.takeIf(String::isNotEmpty) }.joinToString(";").takeIf { it.isNotEmpty() }

/** What a row shows of a brief media answer. */
fun rowMediaOf(media: PlaceMedia): RowMedia {
    val photo = media.photos.firstOrNull { it.kind == "photo" && it.thumbUrl != null && isProxiedImage(it.thumbUrl) && creditable(it) }
    return RowMedia(
        incomplete = media.incomplete,
        thumb = photo?.thumbUrl,
        credit = photo?.let { photoCredit(it.author, it.license, it.source) },
        sourceUrl = photo?.sourceUrl?.takeIf { it.startsWith("https://") },
        summary = media.summary?.trim()?.takeIf { it.isNotEmpty() }?.take(120),
    )
}

@Serializable
data class ForecastStation(val name: String = "", val distanceKm: Double = 0.0)

@Serializable
data class ForecastHour(
    /** The temperature and the wind are at this time, [sky] and [precipMm] of the hour before it (`hoursAhead`). */
    val time: String = "",
    val tempC: Double = 0.0,
    val sky: String = "cloudy",
    val precipMm: Double? = null,
    val windKph: Double? = null,
)

@Serializable
data class ForecastDay(
    /** Local date, YYYY-MM-DD. */
    val date: String = "",
    val minC: Double = 0.0,
    val maxC: Double = 0.0,
    val precipMm: Double = 0.0,
    val sky: String = "cloudy",
)

/**
 * The publishers of forecasts this app credits (PlaceExtras.kt): the service leaves out the
 * others (web: Forecast.tsx `FORECAST_SOURCES`).
 */
private const val FORECAST_SOURCES = "dwd,metno"

/** The point forecast of the nearest DWD station, or MET Norway's where none is near (no [station]). */
@Serializable
data class Forecast(
    val source: String = "dwd",
    val station: ForecastStation = ForecastStation(),
    val hours: List<ForecastHour> = emptyList(),
    val days: List<ForecastDay> = emptyList(),
)

/** An ES256 signature, base64url. */
private val REVIEW_ID = Regex("[A-Za-z0-9_-]{86}")

/** Photo paths are only ever ones of the places service's image proxy. */
fun isProxiedImage(path: String): Boolean {
    if (!path.startsWith("/api/places/v1/image/")) return false
    // the path part as a server reads it: no way out of the image endpoint, also not encoded
    val p = path.substringBefore('?').lowercase()
    return !p.contains("..") && !p.contains("%2e") && !p.contains("%2f") && !p.contains("%5c") && !p.contains('\\')
}

/*
 * Port of apps/web/src/transit/stops.ts.
 *
 * OSM values (of railway=*, public_transport=*, highway=*, amenity=* or the basemap's POI
 * kind) that mark a public transport stop or station: their place card shows departures.
 */
private val STOP_VALUES = setOf(
    "station", "train_station", "halt", "stop", "stop_area", "stop_position", "platform", "tram_stop", "bus_stop",
    "bus_station", "subway_station", "subway_entrance", "light_rail_station", "ferry_terminal",
)

private val STOP_KEYS = setOf("railway", "public_transport", "highway", "amenity", "station")

/** Whether a place is a stop or station of public transport. */
fun isTransitStop(place: Place): Boolean {
    val category = place.category
    if (place.isPin || category.isNullOrEmpty()) return false
    val key = category.substringBefore('=')
    val value = category.substringAfter('=', "")
    // the station building: search often finds it before the station (Utrecht Centraal)
    if (key == "building") return value == "train_station"
    return key in STOP_KEYS && value in STOP_VALUES
}

/** A publisher's texts of a warning in another language. */
@Serializable
data class WarningText(val headline: String = "", val description: String? = null, val instruction: String? = null)

/**
 * The warning publishers this app credits (ui/Weather.kt `warningSourceRes`): the service
 * sends only theirs, so a publisher added later never shows under another one's credit.
 */
val WARNING_SOURCES = listOf("dwd", "knmi", "geosphere", "meteolux", "meteoalarm", "dhmz", "aemet", "fmi", "anm")

/**
 * An official weather warning (Deutscher Wetterdienst, KNMI, GeoSphere Austria, MeteoLux; elsewhere MeteoAlarm):
 * packages/shared `WeatherWarning`.
 * `group`: DWD's EC_GROUP (WIND, RAIN, FROST, …) and MeteoAlarm's; `severity`: moderate, severe, extreme.
 */
@Serializable
data class WeatherWarning(
    val id: String,
    val group: String = "",
    val severity: String = "moderate",
    /** Official headline (German for DWD); empty when the publisher sends no text (GeoSphere). */
    val headline: String = "",
    val description: String? = null,
    val instruction: String? = null,
    val onset: String? = null,
    val expires: String? = null,
    /** One of [WARNING_SOURCES]. */
    val source: String = "dwd",
    /** MeteoAlarm: the national service and the time of issue, which its terms ask to show. */
    val issuer: String? = null,
    val issued: String? = null,
    /** MeteoAlarm: the area in the service's own words, when its outline is an administrative boundary from OSM ("" without a name). */
    val osmArea: String? = null,
    /** Some of its areas have no outline: the warning also holds where the map doesn't draw it. */
    val areasMissing: Boolean = false,
    /** The language of the texts ("de" for DWD; "nl" and "en" for KNMI; "fr" for MeteoLux). */
    val lang: String? = null,
    val translations: Map<String, WarningText> = emptyMap(),
) {
    /**
     * The publisher's texts in `language`, if there are any (else only the type is shown).
     * MeteoAlarm's (whose terms ask for the original next to our translated type) else in
     * English, or in the service's own language.
     */
    fun textIn(language: String): WarningText? {
        val own = lang ?: "de"
        fun text(l: String) = (if (l == own) WarningText(headline, description, instruction) else translations[l])?.takeIf { it.headline.isNotEmpty() }
        return text(language) ?: if (source in listOf("meteoalarm", "dhmz", "aemet", "fmi", "anm")) text("en") ?: text(own) else null
    }
}

@Serializable
data class WarningsResponse(
    val warnings: List<WeatherWarning>,
    /** One per point. Older servers omit it, so an empty answer cannot confirm coverage. */
    val coverage: List<String> = emptyList(),
)

@Serializable
data class AirComponent(val code: String = "", val value: Double = 0.0, val unit: String = "")

/** Air quality at the nearest measuring station: `index` 0 very good … 4 very poor (UBA's index). */
@Serializable
data class AirQuality(
    val index: Int = 2,
    val measuredAt: String = "",
    val station: String = "",
    val distanceM: Double = 0.0,
    val components: List<AirComponent> = emptyList(),
    val source: String = "",
    val license: String = "",
    val provisional: Boolean = false,
) {
    /** First millisecond past the service's four-hour limit (places/air/hourly.ts). */
    val expiresAt: Long get() = parseTime(measuredAt)?.plus(4 * 3_600_000L + 1) ?: 0L
}

@Serializable
data class AirQualityResponse(val air: AirQuality? = null)

/** A measuring station's latest reading, for the air quality layer (packages/shared AirStation). */
@Serializable
data class AirStation(
    val id: String,
    val name: String = "",
    val lon: Double,
    val lat: Double,
    val index: Int? = null,
    val monitorId: Long? = null,
    val contributor: String? = null,
    val measuredAt: String = "",
    val components: List<AirComponent> = emptyList(),
    val source: String = "",
    val license: String = "",
    val provisional: Boolean = false,
)

@Serializable
private data class AirStationsResponse(
    val stations: List<AirStation> = emptyList(),
    val sensors: List<AirStation> = emptyList(),
)

/** A frame of the rain radar: `id` ("202611241500") names its image; `forecast`: a nowcast, not measured. */
@Serializable
data class RadarFrame(val id: String, val time: String = "", val forecast: Boolean = false)

/**
 * A radar frame's image (web: RadarLayer.tsx `picturesOf`). `sources`: the products the radar's
 * credit names (Chrome.kt), drawn into DWD's frame only for a client that credits them.
 * `forecast=1` (the server ignores it): a frame measured by now has another address than its
 * forecast, which the cache still holds.
 */
fun radarImageUrl(serverUrl: String, frame: RadarFrame): String =
    "$serverUrl/api/places/v1/radar/${frame.id}/image?${if (frame.forecast) "forecast=1&" else ""}sources=meteoswiss,geosphere,opera"

/** The rest of Europe's rain around that image; the same grey around every forecast frame: nobody forecasts there. */
fun radarAroundUrl(serverUrl: String, frame: RadarFrame): String =
    "$serverUrl/api/places/v1/radar/${if (frame.forecast) "forecast" else frame.id}/around?sources=opera${if (frame.forecast) "" else ",dpc"}"

/** Where the image around DWD's is: `[west, south, east, north]`. */
@Serializable
data class RadarAround(val bounds: List<Double> = emptyList())

/** The rain radar's frames: the last hour and two hours of forecast (apps/places radar.ts). */
@Serializable
data class RadarFrames(
    val frames: List<RadarFrame> = emptyList(),
    /** The latest measured frame. */
    val now: String = "",
    val minZoom: Double = 0.0,
    val maxZoom: Double = 22.0,
    /** west, south, east, north of the images. */
    val bounds: List<Double> = emptyList(),
    /** The rest of Europe (null: a server without it). */
    val around: RadarAround? = null,
)

/** Up to `n` evenly spaced points of a route, for "warnings along the route" (web: WeatherWarnings.tsx `samplesAlong`). */
fun samplesAlong(shape: List<LngLat>, n: Int = 60): List<LngLat> {
    val cum = cumulative(shape)
    val total = cum.lastOrNull() ?: 0.0
    if (shape.size <= n || total == 0.0) return shape.take(n)
    return List(n) { i -> pointAlong(shape, cum, total * i / (n - 1)).point }
}

/** A picture of a Panoramax sequence (packages/shared `StreetPictureRef`). */
@Serializable
data class StreetPictureRef(val collection: String = "", val id: String = "")

/**
 * A street-level photo (Panoramax or Commons, through the places service: packages/shared
 * `StreetPicture`); the web app's street/StreetViewer.tsx.
 */
@Serializable
data class StreetPicture(
    val id: String = "",
    val collection: String = "",
    val lngLat: List<Double> = emptyList(),
    /** Through our image proxy. */
    val url: String = "",
    /** 360° (equirectangular): shown flat, swiped sideways. */
    val panorama: Boolean = false,
    val takenAt: String? = null,
    /** Camera heading, degrees. */
    val azimuth: Double? = null,
    val author: String? = null,
    val license: String? = null,
    /** Who publishes it, for the credit line: "Panoramax" or "Wikimedia Commons". */
    val source: String = "Panoramax",
    val sourceUrl: String = "",
    /** Neighbours in the same sequence. */
    val prev: StreetPictureRef? = null,
    val next: StreetPictureRef? = null,
)

@Serializable
private data class StreetPictureResponse(val picture: StreetPicture? = null)

@Serializable
private data class StreetViewpoints(val pictures: List<StreetPicture>)

private fun StreetPicture.safeToShow() = isProxiedImage(url) && sourceUrl.startsWith("https://")

/** Match the places service's cache grid. A small pan within a cell doesn't start a new search. */
data class StreetArea(val center: LngLat, val close: Boolean)

const val STREET_DOTS_MIN_ZOOM = 16

fun streetArea(center: LngLat, zoom: Double): StreetArea? {
    if (zoom < STREET_DOTS_MIN_ZOOM || !center.isValid) return null
    val close = zoom >= 18
    val grid = if (close) 2000.0 else 1000.0
    fun snap(v: Double) = (v * grid).roundToInt() / grid
    return StreetArea(LngLat(snap(center.lon), snap(center.lat)), close)
}

/** What a street picture request says: one, none near, or no answer. */
sealed interface StreetResult {
    data class Found(val picture: StreetPicture) : StreetResult
    data object None : StreetResult
    data object Failed : StreetResult
}

/** Ids of a sequence and a picture go into a path: nothing but letters, digits and dashes. */
private val STREET_ID = Regex("^[A-Za-z0-9-]{1,64}$")

/** The street photos' coverage tiles (lines of the sequences, points of the pictures), below which none are drawn. */
const val STREET_TILES_MIN_ZOOM = 10

/** How often a stop's card asks for its departures while it is on the screen. */
const val DEPARTURES_REFRESH_MS = 60_000L

/** How long a card waits before it asks again for the rest of its photos (web: loadMedia.ts). */
private const val MEDIA_RETRY_MS = 2_000L

private const val WEATHER_DIGITS = 4
private const val AIR_DIGITS = 5

class PlacesApi(private val http: Http, private val language: () -> String) {
    private suspend fun request(path: String, query: List<Pair<String, String>>, server: String?, preferAsync: Boolean = false): HttpResponse? =
        try {
            if (server == null) http.get(path, query) else http.getFromServer(path, query, server, preferAsync)
        } catch (_: ApiException) {
            null
        }

    private inline fun <reified T> HttpResponse.decode(): T? {
        if (!ok) return null
        return runCatching { lenientJson.decodeFromString<T>(body) }.getOrNull()
    }

    private suspend inline fun <reified T> get(path: String, query: List<Pair<String, String>>, server: String? = null): T? =
        request(path, query, server)?.decode<T>()

    private fun coord(v: Double, digits: Int) = String.format(Locale.ROOT, "%.${digits}f", v)

    // A tile and the search index can represent the same spot at slightly different
    // coordinates. Compare what each service actually receives, including rounding.
    private fun samePoint(a: LngLat, b: LngLat, digits: Int) =
        a == b || (coord(a.lon, digits) == coord(b.lon, digits) && coord(a.lat, digits) == coord(b.lat, digits))

    internal fun sameWeatherPoint(a: LngLat, b: LngLat) = samePoint(a, b, WEATHER_DIGITS)
    internal fun sameAirPoint(a: LngLat, b: LngLat) = samePoint(a, b, AIR_DIGITS)

    /**
     * Only a server that supports progressive cards can send [onPartial] a confirmed
     * photo or description early. Older servers return the full answer in one GET.
     */
    suspend fun media(place: Place, server: String = http.serverUrl, onPartial: ((PlaceMedia) -> Unit)? = null): PlaceMedia? {
        val query = buildList {
            add("lat" to coord(place.lngLat.lat, 6))
            add("lon" to coord(place.lngLat.lon, 6))
            add("lang" to language())
            place.tags["wikidata"]?.let { add("wikidata" to it) }
            place.tags["wikipedia"]?.let { add("wikipedia" to it) }
            place.tags["image"]?.let { add("image" to it) }
            place.tags["wikimedia_commons"]?.let { add("commons" to it) }
            panoramaxTag(place.tags)?.let { add("panoramax" to it) }
            // a Commons photo taken nearby is shown if its title names the place (in the
            // user's language or the local one)
            listOfNotNull(place.name, place.tags["name"]).filter { it.isNotBlank() }.distinct()
                .joinToString(" / ").takeIf { it.isNotEmpty() }?.let { add("name" to it) }
        }
        val path = "/api/places/v1/media"
        val response = request(path, query, server, preferAsync = onPartial != null) ?: return null
        val first = response.decode<PlaceMedia>()?.checked()
        if (response.status != 202 || onPartial == null) return first
        if (first != null) onPartial(first)
        // The ordinary GET joins the same lookup. If it fails, ask once more; keep what
        // was already confirmed if the rest of the gallery doesn't arrive then either.
        currentCoroutineContext().ensureActive()
        val full = get<PlaceMedia>(path, query, server) ?: run {
            delay(MEDIA_RETRY_MS)
            get<PlaceMedia>(path, query, server)
        }
        return full?.checked() ?: first
    }

    // Both answers: only images of our own proxy, and pages to open only over https.
    private fun PlaceMedia.checked() = copy(
        photos = photos.filter { isProxiedImage(it.url) && (it.smallUrl == null || isProxiedImage(it.smallUrl)) && it.sourceUrl.startsWith("https://") },
        description = description?.takeIf { it.text.isNotBlank() && it.url.startsWith("https://") },
        travel = travel?.takeIf { it.text.isNotBlank() && it.url.startsWith("https://") },
        contact = contact?.takeIf { it.url.startsWith("https://www.wikidata.org/") },
    )

    /**
     * A nearby list row's thumbnail and one line (`brief=1`: no street photos, no travel guide;
     * web: CategoryPanel.tsx `rowMedia`). Null when the service has no answer (asked again next time).
     */
    suspend fun rowMedia(tags: Map<String, String>, server: String = http.serverUrl): RowMedia? {
        val query = listOf("lang" to language(), "brief" to "1") + mediaQuery(tags)
        return get<PlaceMedia>("/api/places/v1/media", query, server)?.let(::rowMediaOf)
    }

    /**
     * Official weather warnings at these points (a place, or samples along a route): Germany's,
     * the Netherlands', Austria's and Luxembourg's, elsewhere MeteoAlarm's. Only of the publishers
     * this app can credit ([WARNING_SOURCES]). Null on failure, distinct from an older
     * server reporting an empty list without coverage.
     */
    suspend fun warnings(points: List<LngLat>): WarningsResponse? {
        if (points.isEmpty()) return WarningsResponse(emptyList())
        val q = points.joinToString(";") { "${coord(it.lon, WEATHER_DIGITS)},${coord(it.lat, WEATHER_DIGITS)}" }
        val answer = get<WarningsResponse>(
            "/api/places/v1/warnings",
            listOf("points" to q, "sources" to WARNING_SOURCES.joinToString(",")),
        ) ?: return null
        return if (answer.coverage.size == points.size) answer else answer.copy(coverage = emptyList())
    }

    /** All warnings with simplified areas, and where none can be shown; null when the service has no answer. */
    suspend fun warningsMap(): WarningsMapAnswer? =
        get<WarningsMapAnswer>("/api/places/v1/warnings/map", listOf("sources" to WARNING_SOURCES.joinToString(","), "coast" to "1"))

    /** The hours of the wind and temperature map; null when the service has no answer (an older one never has). */
    suspend fun forecastMap(): ForecastMapAnswer? =
        get<ForecastMapAnswer>("/api/places/v1/weather-map", emptyList())?.takeIf { it.area != null && it.hours.isNotEmpty() }

    /** An hour's picture (core/model/ForecastMap.kt); `field`: "temperature", "wind" or "direction". */
    suspend fun forecastPicture(id: String, field: String, server: String): ByteArray? =
        http.getBytes("/api/places/v1/weather-map/$id/$field", server = server)

    /** These warnings (at most 50) with their texts and their areas as published; null when the service has no answer. */
    suspend fun warningAreas(ids: List<String>): WarningAreas? =
        get<WarningAreas>("/api/places/v1/warnings/areas", ids.take(50).map { "id" to it })

    /** An empty answer means no station nearby. Only a failed request returns null. */
    suspend fun air(at: LngLat): AirQualityResponse? =
        get("/api/places/v1/air", listOf("lat" to coord(at.lat, AIR_DIGITS), "lon" to coord(at.lon, AIR_DIGITS), "eea" to "1", "national" to "1"))

    /** The stations with a recent reading; null when the service has no answer. */
    suspend fun airStations(): List<AirStation>? =
        get<AirStationsResponse>("/api/places/v1/air/stations", listOf("eea" to "1", "national" to "1", "sensors" to "1"))?.let { body ->
            body.stations + body.sensors.filter { it.index == null && (it.monitorId ?: 0) > 0 }
        }

    /** The rain radar's frames; null when the service has no answer (DWD's list can take seconds). */
    suspend fun radarFrames(): RadarFrames? =
        get<RadarFrames>("/api/places/v1/radar/frames", emptyList())?.takeIf { it.frames.isNotEmpty() && it.bounds.size == 4 }

    /** The weather of the next days at a spot; null when there is none to be had. */
    suspend fun forecast(at: LngLat): Forecast? =
        get<Forecast>(
            "/api/places/v1/forecast",
            listOf("lat" to coord(at.lat, WEATHER_DIGITS), "lon" to coord(at.lon, WEATHER_DIGITS), "sources" to FORECAST_SOURCES),
        )?.takeIf { it.hours.isNotEmpty() }

    /** Only metadata. The viewer fetches the signed image of the selected dot. */
    suspend fun streetViewpoints(area: StreetArea, server: String): List<StreetPicture>? {
        val query = listOf("lat" to coord(area.center.lat, 4), "lon" to coord(area.center.lon, 4), "close" to if (area.close) "1" else "0")
        val result = get<StreetViewpoints>("/api/places/v1/street/viewpoints", query, server)
        return result?.pictures?.filter {
            it.safeToShow() && it.id.isNotBlank() && !it.license.isNullOrBlank() &&
                it.lngLat.size == 2 && LngLat(it.lngLat[0], it.lngLat[1]).isValid
        }
    }

    /** The street photo nearest to `at` (web: StreetViewer's first request). */
    suspend fun streetPicture(at: LngLat, server: String = http.serverUrl): StreetResult =
        street("/api/places/v1/street", listOf("lat" to coord(at.lat, 6), "lon" to coord(at.lon, 6)), server)

    /** The one before or after in its sequence. */
    suspend fun streetPicture(ref: StreetPictureRef, server: String = http.serverUrl): StreetResult {
        if (!STREET_ID.matches(ref.collection) || !STREET_ID.matches(ref.id)) return StreetResult.Failed
        return street("/api/places/v1/street/${ref.collection}/${ref.id}", emptyList(), server)
    }

    private suspend fun street(path: String, query: List<Pair<String, String>>, server: String): StreetResult {
        val answer = get<StreetPictureResponse>(path, query, server) ?: return StreetResult.Failed
        val picture = answer.picture ?: return StreetResult.None
        // only images of our own proxy, and pages to open only over https
        if (!picture.safeToShow()) return StreetResult.Failed
        return StreetResult.Found(picture)
    }

    /** Open reviews of a place (Mangrove, through the service); null without an answer. */
    suspend fun reviews(place: Place): ReviewsResponse? {
        val name = reviewName(place)
        val query = buildList {
            add("name" to name)
            add("lat" to coord(place.lngLat.lat, 6))
            add("lon" to coord(place.lngLat.lon, 6))
            osmRef(place)?.let { add("osm" to it) }
            // the shown name too, when it is a translation
            if (name != place.name) add("alt" to place.name)
            place.tags["wikipedia"]?.let { add("wikipedia" to it) }
            place.city?.let { add("city" to it) }
        }
        // only images of our own proxy
        return get<ReviewsResponse>("/api/places/v1/reviews", query)
            ?.let { r -> r.copy(reviews = r.reviews.map { it.copy(photos = it.photos.filter { p -> isProxiedImage(p.url) }) }) }
    }

    /** The review as it was signed, to edit it: the card's text has lost its line breaks. */
    suspend fun reviewOriginal(id: String): ReviewOriginal? =
        if (REVIEW_ID.matches(id)) get<ReviewOriginal>("/api/places/v1/reviews/original/$id", emptyList()) else null

    /** Summaries already had, by place id: a list shown again doesn't ask again. */
    private val reviewsByPlace = ServerCache(http) { java.util.concurrent.ConcurrentHashMap<String, Optional<ReviewSummary>>() }

    /**
     * The open-review summaries of a result list, by place id (web: ratings.ts
     * fetchReviewSummaries): from the places service's copy of Mangrove, 50 places a request.
     * Places without reviews are left out; so are those the service couldn't answer for.
     */
    suspend fun reviewSummaries(places: List<Place>): Map<String, ReviewSummary> {
        val cache = reviewsByPlace.current()
        val summaries = cache.values
        val missing = places.filter { reviewable(it) && !summaries.containsKey(it.id) }.distinctBy { it.id }
        for (chunk in missing.chunked(50)) {
            val res = try {
                http.postJsonToServer("/api/places/v1/reviews/summary", summaryBody(chunk), cache.server)
            } catch (_: ApiException) {
                break
            }
            if (cache !== reviewsByPlace.current()) return emptyMap()
            if (!res.ok) break
            val answer = runCatching { lenientJson.decodeFromString<ReviewSummariesResponse>(res.body) }.getOrNull() ?: break
            if (summaries.size > 2000) summaries.clear()
            chunk.forEachIndexed { i, p -> summaries[p.id] = Optional.ofNullable(answer.summaries.getOrNull(i)) }
        }
        if (cache !== reviewsByPlace.current()) return emptyMap()
        return places.mapNotNull { p -> summaries[p.id]?.orElse(null)?.let { p.id to it } }.toMap()
    }

    /** After a review of the place was written, edited or deleted here: the next list asks again. */
    fun forgetSummary(place: Place) {
        reviewsByPlace.current().values.remove(place.id)
    }

    /** Publishes a signed review, edit or deletion; false when the service says no (or isn't reached). */
    suspend fun publishReview(jwt: String): Boolean = try {
        http.postJson("/api/places/v1/reviews", reviewBody(jwt)).ok
    } catch (_: ApiException) {
        false
    }

    /**
     * "Report a problem": an anonymous OpenStreetMap note at `at`, sent by the places service
     * (ADR 0006). The note's address on openstreetmap.org, or why not.
     */
    suspend fun reportProblem(at: LngLat, text: String): NoteResult {
        val body = kotlinx.serialization.json.buildJsonObject {
            put("lat", kotlinx.serialization.json.JsonPrimitive(at.lat))
            put("lon", kotlinx.serialization.json.JsonPrimitive(at.lon))
            put("text", kotlinx.serialization.json.JsonPrimitive(text))
        }.toString()
        val res = try {
            http.postJson("/api/places/v1/notes", body)
        } catch (_: ApiException) {
            return NoteResult.Failed
        }
        if (res.status == 429) return NoteResult.TooMany
        val url = runCatching { lenientJson.decodeFromString<NoteAnswer>(res.body).url }.getOrNull()
        return if (res.ok && url != null && url.startsWith("https://")) NoteResult.Sent(url) else NoteResult.Failed
    }
}

@Serializable
private data class NoteAnswer(val url: String? = null)

sealed interface NoteResult {
    data class Sent(val url: String) : NoteResult
    data object TooMany : NoteResult
    data object Failed : NoteResult
}

/**
 * The text of a note: the place's name in front, when there is one (web: reportNote.ts). A place
 * the map has from Overture Maps (`overture`: its id, "" when not known) says so: a mapper should
 * know there's nothing in OSM to fix, only perhaps the place to add.
 */
fun noteText(name: String?, text: String, overture: String? = null): String {
    val body = text.trim()
    val suffix = if (overture == null) "" else "\n(Overture Maps place, not in OSM${if (overture.isNotEmpty()) ": $overture" else ""})"
    if (name == null) return body + suffix
    // the dialog takes NOTE_MAX characters: a long name gives way, so that the note fits the server's
    val room = NOTE_LIMIT - body.length - suffix.length - 2
    if (room < 1) return body + suffix
    val shown = if (name.length > room) name.take(room - 1) + "…" else name
    return "$shown: $body$suffix"
}

/** The longest note the places service takes (apps/places/src/notes.ts). */
private const val NOTE_LIMIT = 1000

/** A menu link as typed or pasted: an http(s) address, else null (web: reportNote.ts). */
fun parseMenuLink(input: String): String? {
    val value = input.trim()
    if (value.isEmpty() || value.length > MENU_LINK_MAX || value.any { it.isWhitespace() }) return null
    val withScheme = if (Regex("^[a-zA-Z][a-zA-Z\\d+.-]*:").containsMatchIn(value)) value else "https://$value"
    // OkHttp parses like the browser's URL: http(s) only, a host with umlauts as punycode
    val url = withScheme.toHttpUrlOrNull() ?: return null
    // a host with a dot: "speisekarte" alone is a word, not an address
    if (!url.host.contains('.')) return null
    // umlauts in the path grow as %C3%A4: the note must still fit (the server takes 1000)
    return url.toString().takeIf { it.length <= MENU_LINK_MAX }
}

/**
 * The note for a missing menu link: it names the tag and the object, so a mapper can add it
 * without searching (web: reportNote.ts, `website:menu`, the wiki's documented key). [label] is
 * "link to the menu" in the user's language, like the rest of what they write.
 */
fun menuNoteText(name: String?, osmType: String?, osmId: Long?, input: String, label: String): String {
    val link = parseMenuLink(input) ?: input.trim()
    val obj = if (osmType != null && osmId != null) " https://www.openstreetmap.org/$osmType/$osmId" else ""
    val prefix = if (name != null) "$name: " else ""
    return "$prefix$label: $link\n(website:menu=*$obj)"
}

/** At least this much to say (the service's own limit), at most this much. */
const val NOTE_MIN = 10
const val NOTE_MAX = 900

/** The longest menu link the dialog takes. */
const val MENU_LINK_MAX = 600

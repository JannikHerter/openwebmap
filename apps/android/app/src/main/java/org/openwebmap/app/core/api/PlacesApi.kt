package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import java.util.Locale

/*
 * What the places service knows about a spot (/api/places/v1, contract:
 * packages/shared/src/index.ts): photos and a description (Wikimedia Commons, Wikipedia,
 * Panoramax, through our own server: ADR 0005) and the weather forecast (DWD). A port of the
 * web app's place/PlaceMedia.tsx and weather/Forecast.tsx requests.
 */

@Serializable
data class PlacePhoto(
    /** Image on our own server (a signed proxy path, "/api/places/v1/image/…"). */
    val url: String = "",
    /** A smaller version of the same image, where the source offers one. */
    val smallUrl: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    /** "photo" = picture of the place (Commons), "street" = street-level view (Panoramax). */
    val kind: String = "photo",
    val author: String? = null,
    val license: String? = null,
    /** Page of the photo at its source (for attribution and "more"). */
    val sourceUrl: String = "",
    val source: String = "",
)

@Serializable
data class PlaceDescription(val text: String = "", val source: String = "", val url: String = "", val license: String = "")

@Serializable
data class PlaceMedia(val photos: List<PlacePhoto> = emptyList(), val description: PlaceDescription? = null)

@Serializable
data class ForecastStation(val name: String = "", val distanceKm: Double = 0.0)

@Serializable
data class ForecastHour(val time: String = "", val tempC: Double = 0.0, val sky: String = "cloudy")

@Serializable
data class ForecastDay(
    /** Local date, YYYY-MM-DD. */
    val date: String = "",
    val minC: Double = 0.0,
    val maxC: Double = 0.0,
    val precipMm: Double = 0.0,
    val sky: String = "cloudy",
)

/** DWD's point forecast of the nearest forecast station. */
@Serializable
data class Forecast(
    val station: ForecastStation = ForecastStation(),
    val hours: List<ForecastHour> = emptyList(),
    val days: List<ForecastDay> = emptyList(),
)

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

/** How often a stop's card asks for its departures while it is on the screen. */
const val DEPARTURES_REFRESH_MS = 60_000L

class PlacesApi(private val http: Http, private val language: () -> String) {
    private suspend inline fun <reified T> get(path: String, query: List<Pair<String, String>>): T? {
        val res = try {
            http.get(path, query)
        } catch (_: ApiException) {
            return null
        }
        if (!res.ok) return null
        return runCatching { lenientJson.decodeFromString<T>(res.body) }.getOrNull()
    }

    private fun coord(v: Double, digits: Int) = String.format(Locale.ROOT, "%.${digits}f", v)

    /** Photos and a short description; null when the service has no answer. */
    suspend fun media(place: Place): PlaceMedia? {
        val query = buildList {
            add("lat" to coord(place.lngLat.lat, 6))
            add("lon" to coord(place.lngLat.lon, 6))
            add("lang" to language())
            place.tags["wikidata"]?.let { add("wikidata" to it) }
            place.tags["wikipedia"]?.let { add("wikipedia" to it) }
            place.tags["image"]?.let { add("image" to it) }
            place.tags["wikimedia_commons"]?.let { add("commons" to it) }
        }
        val media = get<PlaceMedia>("/api/places/v1/media", query) ?: return null
        // only images of our own proxy, and pages to open only over https
        return media.copy(
            photos = media.photos.filter { isProxiedImage(it.url) && (it.smallUrl == null || isProxiedImage(it.smallUrl)) && it.sourceUrl.startsWith("https://") },
            description = media.description?.takeIf { it.text.isNotBlank() && it.url.startsWith("https://") },
        )
    }

    /** The weather of the next days at a spot; null when there is none to be had. */
    suspend fun forecast(at: LngLat): Forecast? =
        get<Forecast>("/api/places/v1/forecast", listOf("lat" to coord(at.lat, 4), "lon" to coord(at.lon, 4)))?.takeIf { it.hours.isNotEmpty() }
}

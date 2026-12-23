package org.openwebmap.app.core.shields

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt

/**
 * The road shields without shields.pmtiles, worked out on the phone from the basemap's roads
 * (apps/web/scripts/native-shields.ts writes `local-shields.json` and has the same functions).
 * All of Europe's rules would be megabytes of expressions in the style, so only a few countries'
 * are filled in; roads elsewhere get the neutral shield.
 */
const val SHIELD_SEATS = 4

/** How far around the middle of the map countries count, at least: about an hour's drive. */
private const val AROUND_LAT = 1.0
private const val AROUND_LON = 1.5
private const val GRID = 12

/**
 * The countries whose shields a map gets: the one at `center`, then those with the most of the
 * box. The first is there even if it has no signs of its own, so that a caller who looks whether
 * `center`'s country is in the list doesn't ask again and again.
 */
fun shieldCountries(center: LngLat, box: BBox): List<String> {
    val points = (0 until GRID * GRID).map { i ->
        LngLat(
            box.west + (box.east - box.west) * (i % GRID + 0.5) / GRID,
            box.south + (box.north - box.south) * (i / GRID + 0.5) / GRID,
        )
    }
    val counts = points.mapNotNull(::countryAt).groupingBy { it }.eachCount()
    val others = counts.entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key }).map { it.key }
    return (listOfNotNull(countryAt(center)) + others).distinct().take(SHIELD_SEATS)
}

fun shieldCountries(box: BBox): List<String> =
    shieldCountries(LngLat((box.west + box.east) / 2, (box.south + box.north) / 2), box)

/** For a map with `center` in the middle that shows `view`: what is near counts at any zoom. */
fun shieldCountriesAround(center: LngLat, view: BBox? = null): List<String> = shieldCountries(
    center,
    BBox(
        minOf(center.lon - AROUND_LON, view?.west ?: 180.0),
        minOf(center.lat - AROUND_LAT, view?.south ?: 90.0),
        maxOf(center.lon + AROUND_LON, view?.east ?: -180.0),
        maxOf(center.lat + AROUND_LAT, view?.north ?: -90.0),
    ),
)

/** The template's layers with the parts of these countries, neutral shields everywhere else. */
fun fillShieldTemplate(template: String, countries: List<String>): JsonArray {
    val root = Json.parseToJsonElement(template).jsonObject
    val table = root.getValue("countries").jsonObject
    val layers = root.getValue("layers").jsonObject.mapValues { it.value.toString() }
    val known = countries.filter { it in table }
    val filled = known.flatMap { code ->
        val country = table.getValue(code).jsonObject
        val json = layers.getValue(country.getValue("e").jsonPrimitive.content)
            .replace("owm:country", code)
            .replace("\"owm:codes\"", country.getValue("codes").toString())
            .replace("\"owm:text-color\"", country.getValue("textColor").toString())
            .replace("\"owm:image\"", country.getValue("image").toString())
            .replace("\"owm:within\"", country.getValue("within").toString())
        Json.parseToJsonElement(json).jsonArray
    }
    val inside = known.joinToString("") { ",${table.getValue(it).jsonObject.getValue("within")}" }
    val neutral = root.getValue("neutral").toString().replace("\"owm:elsewhere\"", """["!",["any"$inside]]""")
    return JsonArray(filled + Json.parseToJsonElement(neutral))
}

/** The style's layers with these in place of the ones that read the shields' own tiles. */
fun withLocalShields(layers: JsonArray, shields: JsonArray): JsonArray {
    fun tiled(layer: JsonElement) = (layer as JsonObject)["source"]?.jsonPrimitive?.content == "owm-shields"
    val last = layers.indexOfLast(::tiled)
    check(last >= 0)
    // the world overview's neutral shields stay below them
    return JsonArray((layers.subList(0, last) + shields + layers.subList(last, layers.size)).filterNot(::tiled))
}

package org.openwebmap.app.core.importer

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.MAX_OWN_LABEL
import org.openwebmap.app.core.model.PlaceLabel
import java.net.URLDecoder
import kotlin.math.atan2
import kotlin.math.hypot

/*
 * What Google Takeout says about a place, a port of the web app's importer/google.ts. The CSV files
 * of "Saved" have no coordinates, only a link to Google Maps. Most links carry Google's feature
 * id, whose first half is a cell of the S2 grid (s2geometry.io) near the place: measured on
 * well-known sights it is 6 m to 3.4 km away from them. So that is a hint for our search, never
 * the place itself. Nothing here asks Google.
 */

/** So far from the place a feature id's cell can be (Neuschwanstein: 3.4 km). */
internal const val CELL_ERROR_M = 5000.0

private const val NUMBER = "([+-]?\\d+(?:\\.\\d+)?)"
private val EXACT = listOf(
    Regex("!3d$NUMBER!4d$NUMBER"),
    Regex("/maps/(?:search|place)/$NUMBER,\\s*$NUMBER(?:[/?]|$)"),
    Regex("[?&](?:q|query)=$NUMBER,\\s*$NUMBER(?:&|$)"),
)
private val FEATURE = Regex("(?:!1s|[?&]ftid=)0x([0-9a-f]{1,16}):0x([0-9a-f]{1,16})", RegexOption.IGNORE_CASE)
private val CID = Regex("[?&]cid=(\\d+)")
private val QUERY = Regex("[?&](?:q|query)=([^&]*)")
private val PLACE_NAME = Regex("/maps/place/([^/?@]+)")

/** Longer than any real one: Android's regular expressions give up on a megabyte of digits. */
private const val MAX_LINK = 8000
private val WORDS = Regex("[a-z]|[^\\x20-\\x7f]", RegexOption.IGNORE_CASE)

private fun decoded(url: String): String = try {
    URLDecoder.decode(url, "UTF-8")
} catch (_: IllegalArgumentException) {
    url.replace('+', ' ')
}

private val MAPS_LINKS = listOf(
    Regex("^https?://(?:(?:www|maps)\\.)?google\\.[a-z.]{2,6}/(?:maps\\b|\\?(?:.*&)?(?:q|cid|ftid)=)", RegexOption.IGNORE_CASE),
    Regex("^https?://(?:maps\\.app\\.goo\\.gl|goo\\.gl/maps)/", RegexOption.IGNORE_CASE),
)

/** A link to a place on Google Maps, not to a film or a web page saved on the same list. */
internal fun isMapsLink(url: String): Boolean = url.take(MAX_LINK).let { link -> MAPS_LINKS.any { it.containsMatchIn(link) } }

internal data class Linked(
    val lngLat: LngLat? = null,
    val approximate: Boolean = false,
    val cid: String? = null,
    val name: String? = null,
    val address: String? = null,
)

/** What a Google Maps link says by itself. */
internal fun readLink(link: String): Linked {
    val url = decoded(link.take(MAX_LINK))
    val feature = FEATURE.find(url)?.groupValues
    val query = QUERY.find(url)?.groupValues?.get(1)?.trim().orEmpty()
    val said = Linked(
        cid = feature?.get(2)?.toULong(16)?.toString() ?: CID.find(url)?.groupValues?.get(1),
        name = PLACE_NAME.find(url)?.groupValues?.get(1)?.trim()?.ifEmpty { null },
        address = query.takeIf(WORDS::containsMatchIn),
    )
    for (pattern in EXACT) {
        val (_, lat, lon) = pattern.find(url)?.groupValues ?: continue
        validLngLat(number(lon), number(lat))?.let { return said.copy(lngLat = it) }
    }
    val near = feature?.let { cellCenter(it[1]) } ?: return said
    return said.copy(lngLat = near, approximate = true)
}

/** For each way the Hilbert curve can lie in a square: which quarter (i, j) it enters 1st … 4th. */
private val QUARTERS = arrayOf(intArrayOf(0, 1, 3, 2), intArrayOf(0, 2, 3, 1), intArrayOf(3, 2, 0, 1), intArrayOf(3, 1, 0, 2))

/** How it lies in that quarter: swapped (1), inverted (2), both or as before. */
private val TURNS = intArrayOf(1, 0, 0, 3)

/**
 * The middle of an S2 cell (id in hex): 3 bits name a side of a cube around the earth, then two
 * bits each say in which quarter of the square the curve goes on.
 */
internal fun cellCenter(hex: String): LngLat? {
    val id = hex.toULong(16)
    val face = (id shr 61).toInt()
    if (id == 0uL || face > 5) return null
    var lie = face and 1
    var i = 0
    var j = 0
    for (shift in 59 downTo 1 step 2) {
        val step = ((id shr shift) and 3uL).toInt()
        val quarter = QUARTERS[lie][step]
        i = i * 2 + (quarter shr 1)
        j = j * 2 + (quarter and 1)
        lie = lie xor TURNS[step]
    }
    // S2 stretches the square so that its cells are of about the same size everywhere
    fun onCube(k: Int): Double {
        val s = (k + 0.5) / (1 shl 30)
        return if (s >= 0.5) (4 * s * s - 1) / 3 else (1 - 4 * (1 - s) * (1 - s)) / 3
    }
    val u = onCube(i)
    val v = onCube(j)
    val (x, y, z) = when (face) {
        0 -> Triple(1.0, u, v)
        1 -> Triple(-u, 1.0, v)
        2 -> Triple(-u, -v, 1.0)
        3 -> Triple(-1.0, -v, -u)
        4 -> Triple(v, -1.0, -u)
        else -> Triple(v, u, -1.0)
    }
    return validLngLat(Math.toDegrees(atan2(y, x)), Math.toDegrees(atan2(z, hypot(x, y))))
}

/** A place from Google: what the file says about it, and what its link adds. */
internal fun googleItem(
    link: String,
    name: String?,
    lngLat: LngLat? = null,
    address: String? = null,
    note: String? = null,
    list: String? = null,
): ImportItem? {
    val linked = readLink(link)
    val at = address?.ifEmpty { null } ?: linked.address
    val item = makeItem(
        name?.ifEmpty { null } ?: linked.name ?: at,
        lngLat ?: linked.lngLat, address = at, note = note, lists = listOf(list),
    )
    return item?.copy(approximate = lngLat == null && linked.approximate, cid = linked.cid)
}

internal fun JsonElement?.string(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.ifEmpty { null }
private fun JsonElement?.fields(): JsonObject = this as? JsonObject ?: JsonObject(emptyMap())

private fun linkOf(props: JsonObject): String? = props["google_maps_url"].string() ?: props["Google Maps URL"].string()

/** Whether a GeoJSON feature is Google's: a starred place, or a review. */
internal fun isGoogleFeature(props: JsonObject): Boolean = linkOf(props) != null

private val REVIEW = Regex("^(?:five_star_rating|review_text|Star Rating)")

/**
 * A starred place ("Saved Places.json"), as Takeout writes it now or did until about 2022.
 * Null for a review, which looks the same: reviewed is not saved.
 */
internal fun googleFeature(props: JsonObject, lngLat: LngLat?): ImportItem? {
    if (props.keys.any(REVIEW::containsMatchIn)) return null
    val old = props["Location"].fields()
    val now = props["location"].fields()
    val geo = old["Geo Coordinates"].fields()
    fun degrees(key: String) = number((geo[key] as? JsonPrimitive)?.content)
    return googleItem(
        link = linkOf(props).orEmpty(),
        name = now["name"].string() ?: props["Title"].string() ?: old["Business Name"].string(),
        lngLat = lngLat ?: validLngLat(degrees("Longitude"), degrees("Latitude")),
        address = now["address"].string() ?: old["Address"].string(),
        note = props["Comment"].string()?.takeUnless { it.startsWith("No location information") },
    )
}

/** (not the Polish "dom": a German's "Dom" is a cathedral) */
private val HOME = Regex(
    "^(?:home|zuhause|zu hause|thuis|domicile|maison|ev|المنزل|casa|hogar|domov|hjem|hem)$", RegexOption.IGNORE_CASE,
)
private val WORK = Regex(
    "^(?:work|arbeit|werk|travail|bureau|iş|العمل|lavoro|trabajo|trabalho|praca|práce|arbejde|arbete)$", RegexOption.IGNORE_CASE,
)

/** One of "My labelled places": the user's own word for an address, home and work among them. */
internal fun labelledItem(name: String, address: String, lngLat: LngLat?): ImportItem? = makeItem(
    address.substringBefore(',').ifEmpty { name },
    lngLat,
    address = address.substringAfter(',', ""),
    extra = when {
        HOME.matches(name) -> Extra(label = PlaceLabel.HOME)
        WORK.matches(name) -> Extra(label = PlaceLabel.WORK)
        else -> Extra(ownLabel = name.take(MAX_OWN_LABEL).trim().ifEmpty { null })
    },
)

package org.openwebmap.app.core.api

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.model.cleanName
import org.openwebmap.app.core.text.MAX_PIN_NAME
import org.openwebmap.app.core.text.pinnedTrip
import kotlin.math.abs

/*
 * Saved connections: exactly these trains, "the one on Friday at 9:12". (A pinned route,
 * core/text/Pins.kt, always leaves now.) A connection is kept in the words of the transit service's
 * answers (Keep.kt), so both apps read each other's backups with the parser they have anyway. A
 * port of the web app's transit/connections.ts.
 */

@Serializable
data class SavedConnection(
    /** The user's own name for it. */
    val name: String? = null,
    /** The trip it was found for (ends and options), as in a link, without a time. */
    val query: String,
    /** As it was found, epoch ms. */
    val found: MotisItinerary,
    val foundAt: Long,
    /** As it was last known to go, if that was asked since. */
    val now: MotisItinerary? = null,
    val nowAt: Long? = null,
) {
    /** What tells connections apart: the trains, and when one leaves. */
    val key: String get() = connectionKey(parseTime(found.startTime), found.legs.map { it.tripId })

    val latest: MotisItinerary get() = now ?: found

    fun isOver(now: Long): Boolean = (parseTime(latest.endTime) ?: 0) + OVER_MS < now

    /** Under another name; an empty one takes it away. */
    fun renamed(name: String): SavedConnection = copy(name = cleanName(name, MAX_PIN_NAME).ifEmpty { null })
}

internal fun connectionKey(start: Long?, trips: List<String?>): String = "$start|${trips.joinToString("|") { it.orEmpty() }}"

/** A train may still be late, and nobody wants it out of sight on the last walk. */
private const val OVER_MS = 60 * 60_000L

/** The next one first; those that are over at the end, the last one first. */
fun inOrder(all: List<SavedConnection>, now: Long): List<SavedConnection> {
    val (over, next) = all.sortedBy { parseTime(it.found.startTime) }.partition { it.isOver(now) }
    return next + over.reversed()
}

/** `changed`: how many of the imported ones were added or gave their name. */
data class MergedConnections(val connections: List<SavedConnection>, val changed: Int)

/** The connections with imported ones: one that is here already only takes a name it hasn't got. */
fun mergeConnections(all: List<SavedConnection>, imported: List<SavedConnection>): MergedConnections {
    val next = all.toMutableList()
    var changed = 0
    for (c in imported) {
        val at = next.indexOfFirst { it.key == c.key }
        when {
            at < 0 -> next += c
            next[at].name == null && c.name != null -> next[at] = next[at].renamed(c.name)
            else -> continue
        }
        changed++
    }
    return MergedConnections(next, changed)
}

// ---- Backup and transfer link ------------------------------------------------------------

/** With what the web app expects in every answer of the service. */
@OptIn(ExperimentalSerializationApi::class)
private val whole = Json {
    encodeDefaults = true
    explicitNulls = false
}

/** For a backup or transfer link (`toGeoJSON`). (How it goes now is asked again there.) */
fun connectionJson(c: SavedConnection): JsonElement = whole.encodeToJsonElement(c.copy(now = null, nowAt = null))

/** Longer than any trip across Europe, with every stop. */
private const val MAX_LEGS = 60
private const val MAX_STOPS = 300
private const val MAX_LINE = 20_000

private fun texts(max: Int, vararg all: String?) = all.all { it == null || it.length <= max }
private fun time(text: String) = text.length <= 40 && parseTime(text) != null
private fun within(lat: Double, lon: Double) = abs(lat) <= 90 && abs(lon) <= 180

private fun notices(all: List<MotisNotice>?) = all.orEmpty().let { list ->
    list.size <= 20 && list.all { it.title.isNotEmpty() && texts(5000, it.title, it.text) && listOfNotNull(it.from, it.until).all(::time) }
}

private fun place(p: MotisPlace) =
    texts(300, p.name, p.stopId, p.parentId, p.track, p.scheduledTrack) && within(p.lat, p.lon) && notices(p.notices)

private fun leg(l: MotisLeg): Boolean {
    val (points, precision) = l.legGeometry
    val rental = l.rental
    return place(l.from) && place(l.to) &&
        listOf(l.startTime, l.endTime, l.scheduledStartTime, l.scheduledEndTime).all(::time) &&
        abs(l.duration) <= 1e7 && abs(l.distance ?: 0.0) <= 1e8 &&
        precision == 5 && points.length <= MAX_LINE && decodePolyline(points, precision).all { within(it.lat, it.lon) } &&
        texts(300, l.mode, l.headsign, l.agencyName, l.tripId, l.tripShortName, l.displayName, l.nearbyExit) &&
        texts(10, l.routeColor, l.routeTextColor) &&
        texts(1000, rental?.systemName, rental?.formFactor, rental?.propulsionType, rental?.fromStationName, rental?.url) &&
        l.intermediateStops.orEmpty().let { it.size <= MAX_STOPS && it.all(::place) } && notices(l.notices)
}

private fun itinerary(it: MotisItinerary) = time(it.startTime) && time(it.endTime) && abs(it.duration) <= 1e7 && abs(it.transfers) <= 100 &&
    it.legs.size <= MAX_LEGS && it.legs.all(::leg) && it.legs.any { l -> !l.tripId.isNullOrEmpty() }

/** The connections in a backup or transfer link. User input: anything else is left out. */
fun connectionsIn(text: String): List<SavedConnection> {
    // (a GPX or KML file has none)
    val all = runCatching { (Json.parseToJsonElement(text) as? JsonObject)?.get("connections") as? JsonArray }.getOrNull().orEmpty()
    return all.mapNotNull { element ->
        val c = runCatching { strict.decodeFromJsonElement<SavedConnection>(element) }.getOrNull() ?: return@mapNotNull null
        if (c.query.length > 4000 || !itinerary(c.found) || pinnedTrip(c.query)?.stops?.last() == null) return@mapNotNull null
        // (how it goes now is asked again: what another device knew says little)
        c.copy(now = null, nowAt = null).renamed(c.name.orEmpty())
    }
}

private val strict = Json { ignoreUnknownKeys = true }

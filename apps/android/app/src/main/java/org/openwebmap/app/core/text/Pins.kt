package org.openwebmap.app.core.text

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.openwebmap.app.core.model.cleanName

/*
 * Pinned trips: "my way to work", always from now. A port of the web app's directions/pins.ts. A
 * pin is the trip's query, as a link has it (`dir=…&names=…&mode=…`), and the user's own name for
 * the trip is one more parameter of it, which only the pin has: no link is made from it.
 */

private const val NAME = "title"

/** The times on the clock were for one day. How long to stay at a stop belongs to the trip. */
private val TIMES = setOf("at", "arrive", "after", "by")
const val MAX_PIN_NAME = 60

/** Of an imported pin: more than ten places with long names need. */
private const val MAX_LENGTH = 4000

private fun query(params: Map<String, String>) = params.entries.joinToString("&") { (k, v) -> "${enc(k)}=${enc(v)}" }

/** The pin of a trip link (`directionsLink`). */
fun pinOfLink(link: String): String = link.substringAfter('?')

/** The trip to open; null for anything that is none. */
fun pinnedTrip(pin: String): Incoming.Directions? = directionsLinkIn("https://pin/?$pin")

/** The user's name for a trip; empty for none. */
fun pinName(pin: String): String = cleanName(queryParams(pin)[NAME].orEmpty(), MAX_PIN_NAME)

/** The trip under another name; an empty one takes it away. */
fun renamedPin(pin: String, name: String): String {
    val clean = cleanName(name, MAX_PIN_NAME)
    val trip = queryParams(pin) - NAME
    return query(if (clean.isEmpty()) trip else trip + (NAME to clean))
}

/** The same for every way to write the trip, whatever it is called. */
private fun tripKey(pin: String) = queryParams(pin) - NAME

/** The pin of this trip, if there is one. */
fun pinOf(pins: List<String>, trip: String): String? {
    val key = tripKey(trip)
    return pins.firstOrNull { tripKey(it) == key }
}

/** The pins in a backup or transfer link (`toGeoJSON`). User input: anything else is left out. */
fun readPins(text: String): List<String> {
    // (a GPX or KML file has none)
    val found = runCatching { (Json.parseToJsonElement(text) as? JsonObject)?.get("trips") as? JsonArray }.getOrNull().orEmpty()
    return found.mapNotNull { element ->
        val pin = (element as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.length <= MAX_LENGTH } ?: return@mapNotNull null
        val trip = query(queryParams(pin) - TIMES)
        if (pinnedTrip(trip) == null) null else renamedPin(trip, pinName(pin))
    }
}

/** `changed`: how many of the imported ones were added or gave their name. */
data class MergedPins(val pins: List<String>, val changed: Int)

/**
 * The pins with imported ones after them. One that is pinned already keeps its place and its name,
 * and takes the imported name if it has none.
 */
fun mergePins(pins: List<String>, imported: List<String>): MergedPins {
    val next = pins.toMutableList()
    var changed = 0
    for (pin in imported) {
        val own = pinOf(next, pin)
        when {
            own == null -> next += pin
            pinName(own).isEmpty() && pinName(pin).isNotEmpty() -> next[next.indexOf(own)] = renamedPin(own, pinName(pin))
            else -> continue
        }
        changed++
    }
    return MergedPins(if (changed > 0) next else pins, changed)
}

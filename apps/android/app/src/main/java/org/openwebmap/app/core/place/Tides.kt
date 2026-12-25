package org.openwebmap.app.core.place

import org.openwebmap.app.core.api.TideEvent
import org.openwebmap.app.core.api.Tides
import java.time.Instant

private val TIDE_PLACE = Regex(
    "natural=(beach|shoal|mud)|leisure=(beach_resort|marina|slipway|bathing_place)|amenity=ferry_terminal|" +
        "landuse=harbour|harbour=.+|seamark:type=harbour|man_made=pier",
)

/**
 * The kinds of place whose card asks for high and low water (packages/shared/src/tides.ts). Whether
 * there is a tide is the service's to say.
 */
fun isTidePlace(category: String?): Boolean = category != null && TIDE_PLACE.matches(category)

data class TideMoment(val atMs: Long, val event: TideEvent)

/** The highs and lows still to come; none when fewer than two are left: the answer is old (web: Tides.tsx). */
fun Tides.ahead(nowMs: Long): List<TideMoment> =
    events.mapNotNull { e -> runCatching { Instant.parse(e.time).toEpochMilli() }.getOrNull()?.let { TideMoment(it, e) } }
        .filter { it.atMs > nowMs }
        .takeIf { it.size >= 2 }.orEmpty()

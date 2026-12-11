package org.openwebmap.app.core.model

import kotlinx.serialization.Serializable

/*
 * The map layers the user switches on and off, a port of the web app's map/layers.ts (the base
 * layer, traffic and the rain radar are older settings of their own), and the indoor levels of
 * its map/indoor.ts.
 */

/** Years the Dutch aerial photo archive offers (apps/places HISTORIC_YEARS). */
val IMAGERY_YEARS = listOf(2016, 2018, 2020, 2022, 2024)

@Serializable
data class MapLayers(
    /** Hillshade. */
    val terrain: Boolean = false,
    val contours: Boolean = false,
    /** Waymarked hiking and cycling routes (OSM route relations). */
    val hiking: Boolean = false,
    val cycling: Boolean = false,
    /** Public transport lines and stations over a dimmed map (web: map/transitLayer.ts). */
    val transit: Boolean = false,
    /** Indoor maps (rooms and corridors by level) at high zoom. */
    val indoor: Boolean = false,
    /** Aerial photos of an earlier year (Netherlands only), 0 = the current ones. */
    val imageryYear: Int = 0,
    /** Where open street-level photos exist (Panoramax); a tap on one opens the nearest. */
    val streetPhotos: Boolean = false,
    /** Air quality measured at stations (Germany, Belgium): a dot per station. */
    val air: Boolean = false,
) {
    /** A stored choice made sound (an older or garbled value). */
    fun checked(): MapLayers = if (imageryYear == 0 || imageryYear in IMAGERY_YEARS) this else copy(imageryYear = 0)

    /** The groups of the style's optional layers that are on (`metadata["owm:layer"]`). */
    val styleGroups: Set<String>
        get() = buildSet {
            if (terrain) add("terrain")
            if (hiking) add("hiking")
            if (cycling) add("cycling")
            if (transit) add("transit")
            if (indoor) add("indoor")
        }
}

/** OSM `level` values ("0", "-1;0", "1") → the single levels, lowest first. */
fun levelsOf(values: List<String>): List<String> {
    val all = LinkedHashSet<String>()
    for (v in values) for (part in v.split(';')) if (part.isNotBlank()) all += part.trim()
    return all.sortedWith { a, b ->
        val x = a.toDoubleOrNull() ?: Double.NaN
        val y = b.toDoubleOrNull() ?: Double.NaN
        // (JavaScript's Number(a) - Number(b) || a.localeCompare(b): NaN counts as "equal")
        val byNumber = if (x.isNaN() || y.isNaN()) 0 else x.compareTo(y)
        if (byNumber != 0) byNumber else a.compareTo(b)
    }
}

/** The level shown: the chosen one if it is here, else the ground floor, else the lowest. */
fun shownLevel(levels: List<String>, chosen: String): String? =
    if (chosen in levels) chosen else levels.firstOrNull { it == "0" } ?: levels.firstOrNull()

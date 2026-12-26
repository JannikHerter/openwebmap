package org.openwebmap.app.core.model

/*
 * What a tap on a path, a shelter or drinking water of the hiking map says (web:
 * hiking/TrailLayer.tsx `describe`). The properties are those of the tiles, scripts/data/trails.ts.
 */

sealed interface TrailSpot

data class Trail(
    /** T1 to T6 of the SAC hiking scale; null: nobody noted it. */
    val grade: Int? = null,
    val ferrata: Boolean = false,
    /** A via ferrata's difficulty ("K3"). */
    val scale: String? = null,
    val name: String? = null,
    /** Ropes, rungs or a ladder at a hard spot. */
    val ropes: Boolean = false,
    /** Hard to see on the ground. */
    val faint: Boolean = false,
    /** Closed at some times. */
    val closed: Boolean = false,
) : TrailSpot {
    /** There can be places to fall from. */
    val exposed: Boolean get() = ferrata || ropes || (grade ?: 0) > 2
}

/** `kind`: an OSM value ("shelter", "drinking_water"; a hut has its place card, if it has a name). */
data class TrailPlace(val kind: String, val name: String? = null, val spring: Boolean = false, val seasonal: Boolean = false) : TrailSpot

private val PLACE_KINDS = setOf("alpine_hut", "wilderness_hut", "shelter", "drinking_water")

/** The paths and places of the features under a tap, each once, in the order found. */
fun trailSpotsAt(features: List<Map<String, String?>>): List<TrailSpot> = features.mapNotNull { p ->
    val kind = p["kind"]
    // (one only a newer app knows)
    if (kind != null) return@mapNotNull if (kind in PLACE_KINDS) TrailPlace(kind, p["name"], spring = p["spring"] != null, seasonal = p["seasonal"] != null) else null
    val grade = p["grade"]?.toDoubleOrNull()?.toInt()?.takeIf { it in 1..6 }
    val ferrata = p["ferrata"] != null
    if (grade == null && !ferrata) return@mapNotNull null
    Trail(
        grade, ferrata, scale = p["scale"], name = p["name"],
        ropes = p["ropes"] != null, faint = p["faint"] != null, closed = p["closed"] != null,
    )
}.distinct()

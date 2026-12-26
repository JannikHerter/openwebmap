package org.openwebmap.app.core.model

/*
 * What a tap on a cycle track or lane says (web: cycling/CyclewayLayer.tsx `describe`). The
 * properties are those of the tiles, scripts/data/cycleways.ts.
 */

enum class CyclewayKind {
    /** Apart from the cars. */
    TRACK,
    /** A road made for bikes. */
    STREET,
    /** Shared with people on foot. */
    SHARED,
    LANE,
    /** A lane that cars may use too. */
    ADVISORY,
    BUS,
    /** Somebody looked: none of these. Never "nobody mapped it". */
    NONE,
}

data class Cycleway(
    val kind: CyclewayKind,
    /** For bikes only, as OSM says of the lane. */
    val own: Boolean = false,
    /** A farm or forest track. */
    val farm: Boolean = false,
    /** Nothing but bikes painted on the road. */
    val signs: Boolean = false,
    val bothSides: Boolean = false,
    /** Against a one-way street. */
    val against: Boolean = false,
)

/** The cycle tracks and lanes of the features under a tap, each once, in the order found. */
fun cyclewaysAt(features: List<Map<String, String?>>): List<Cycleway> = features.mapNotNull { p ->
    // (one only a newer app knows)
    val kind = CyclewayKind.entries.find { it.name.lowercase() == p["kind"] } ?: return@mapNotNull null
    Cycleway(
        kind, own = p["own"] != null, farm = p["farm"] != null, signs = p["signs"] != null,
        bothSides = p["both"] != null, against = p["against"] != null,
    )
}.distinct()

package org.openwebmap.app.core.model

/*
 * What a tap on a ski piste or lift says (web: ski/PisteLayer.tsx `describe`). The properties are
 * those of the tiles, scripts/data/pistes.ts.
 */

enum class PisteKind {
    DOWNHILL, NORDIC, SLED, HIKE, OFFPISTE, SKITOUR, CONNECTION, PARK, PLAY,
    CABLE_CAR, GONDOLA, MIXED_LIFT, CHAIR_LIFT, FUNICULAR, DRAG_LIFT, MAGIC_CARPET;

    val isLift get() = this >= CABLE_CAR
    /** Mapped, but nobody can be expected to have groomed, checked or secured it. */
    val isUnsecured get() = this == OFFPISTE || this == SKITOUR
}

enum class NordicStyle { CLASSIC, SKATING, BOTH }

data class Piste(
    val kind: PisteKind,
    /** Its number and name (OSM text), or null. */
    val name: String?,
    /** 1 very easy to 4 difficult, 0 unknown; null where it doesn't apply or is measured otherwise (a tour). */
    val level: Int? = null,
    val ungroomed: Boolean = false,
    val style: NordicStyle? = null,
    val lit: Boolean = false,
    /** People per cabin or chair. */
    val seats: Int? = null,
    val minutes: Int? = null,
    /** Mapped as closed in summer. */
    val winter: Boolean = false,
)

/** The pistes and lifts of the features under a tap, each once, in the order found. */
fun pistesAt(features: List<Map<String, String?>>): List<Piste> = features.mapNotNull(::pisteOf).distinct()

private fun pisteOf(p: Map<String, String?>): Piste? {
    // (one only a newer app knows)
    val kind = PisteKind.entries.find { it.name.lowercase() == p["kind"] } ?: return null
    // (MapLibre writes 3 as "3" or "3.0")
    fun number(key: String) = p[key]?.toDoubleOrNull()?.toInt()?.takeIf { it > 0 }
    val level = if (p["novice"] != null) 1 else number("level")
    return Piste(
        kind,
        listOfNotNull(p["ref"], p["name"]).joinToString(" ").ifEmpty { null },
        level = when {
            kind.isUnsecured -> null
            level in 1..4 -> level
            kind == PisteKind.DOWNHILL || kind == PisteKind.NORDIC -> 0
            else -> null
        },
        ungroomed = p["ungroomed"] != null,
        style = NordicStyle.entries.find { it.name.lowercase() == p["style"] },
        lit = p["lit"] != null,
        seats = number("seats"),
        minutes = number("minutes"),
        winter = p["winter"] != null,
    )
}

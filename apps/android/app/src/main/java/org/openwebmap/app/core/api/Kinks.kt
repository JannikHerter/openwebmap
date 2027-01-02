package org.openwebmap.app.core.api

/*
 * Bends at a junction that are no turns (the web app's directions/kinks.ts).
 */

/** Longer than this the road really goes two ways, and a driver needs both turns. */
private const val KINK_MAX_KM = 0.01

/** A way straight across a main road turns less than this over both turns together. */
private const val KINK_MIN_TURN_DEG = 20

/** -1 for a turn to the left, 1 to the right (Valhalla's slight, normal and sharp turns). */
private fun side(type: Int): Int = when (type) {
    9, 10, 11 -> 1
    14, 15, 16 -> -1
    else -> 0
}

/**
 * Side roads are often drawn with a short bend to meet the main road at a right angle. Where
 * another road begins at that bend, Valhalla makes a turn of it: "Turn left to stay on L 275",
 * 6 m before the turn right that is all a driver sees. Such a bend is left out and counts as
 * the end of the road before it. A short piece of another road stays, since there the driver
 * goes left onto the main road and right off it again.
 */
internal fun withoutKinks(maneuvers: List<VManeuver>): List<VManeuver> {
    val kept = ArrayList<VManeuver>(maneuvers.size)
    maneuvers.forEachIndexed { i, m ->
        val joined = kept.lastOrNull()?.let { joinKink(it, m, maneuvers.getOrNull(i + 1)) }
        if (joined != null) kept[kept.lastIndex] = joined else kept += m
    }
    return kept
}

/** The maneuver [before] with the bend [m] at its end, or null if [m] is a turn of its own. */
private fun joinKink(before: VManeuver, m: VManeuver, next: VManeuver?): VManeuver? {
    val to = next?.let { side(it.type) } ?: 0
    if (next == null || to == 0 || side(m.type) != -to || m.length > KINK_MAX_KM) return null
    val names = m.street_names.orEmpty()
    val road = before.street_names.orEmpty()
    if (if (names.isEmpty()) road.isNotEmpty() else !road.containsAll(names)) return null
    val from = m.bearing_before ?: return null
    val turn = ((next.bearing_after ?: return null) - from + 540) % 360 - 180
    if (turn * to < KINK_MIN_TURN_DEG) return null

    var said = before.verbal_pre_transition_instruction
    // "Turn right. Then turn left to stay on …": name the real turn instead
    if (before.verbal_multi_cue) {
        val bend = m.verbal_transition_alert_instruction
        val real = next.verbal_transition_alert_instruction
        if (said == null || bend.isNullOrEmpty() || real == null || !said.endsWith(bend)) return null
        said = said.removeSuffix(bend) + real
    }
    return before.copy(
        length = before.length + m.length,
        time = before.time + m.time,
        end_shape_index = m.end_shape_index,
        verbal_pre_transition_instruction = said,
    )
}

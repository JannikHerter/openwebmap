package org.openwebmap.app.map

import org.openwebmap.app.core.geo.LngLat

/** Something a tool draws on the map: a dot, a line or an area, in a colour. */
sealed interface Sketch {
    /** What it is ("signal", "measure", "reach"); traffic lights ("signal") and the measured line ("measure") get their own look. */
    val kind: String
    val color: String

    data class Dot(val at: LngLat, override val kind: String, override val color: String = "#2563eb") : Sketch

    data class Path(val points: List<LngLat>, override val kind: String, override val color: String = "#2563eb", val width: Float = 3f) : Sketch

    /** A word of the map: a time beside its area's edge. */
    data class Label(val at: LngLat, val text: String, override val kind: String, override val color: String) : Sketch

    /** `rings`: the outline, then holes; `outline`: the border's colour (else `color`). */
    data class Area(
        val rings: List<List<LngLat>>,
        override val kind: String,
        override val color: String,
        val opacity: Float = 0.25f,
        val outline: String? = null,
        val width: Float = 2f,
    ) : Sketch
}

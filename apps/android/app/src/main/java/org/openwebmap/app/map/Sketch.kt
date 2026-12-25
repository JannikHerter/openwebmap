package org.openwebmap.app.map

import android.graphics.PointF
import org.openwebmap.app.core.geo.LngLat

/** Something a tool draws on the map: a dot, a line or an area, in a colour. */
sealed interface Sketch {
    /** What it is ("signal", "measure", "reach"); traffic lights ("signal"), the measured line ("measure") and its lengths ("length") get their own look. */
    val kind: String
    val color: String

    /** `chosen`: the one a panel's buttons are about, bigger and in the colours the other way round. */
    data class Dot(val at: LngLat, override val kind: String, override val color: String = "#2563eb", val chosen: Boolean = false) : Sketch

    /** The length of a piece, written along it where it has room. */
    data class Length(val ends: List<LngLat>, val text: String, override val color: String) : Sketch {
        override val kind get() = "length"
    }

    data class Path(val points: List<LngLat>, override val kind: String, override val color: String = "#2563eb", val width: Float = 3f) : Sketch

    /** `rings`: the outline, then holes; `outline`: the border's colour (else `color`). */
    data class Area(
        val rings: List<List<LngLat>>,
        override val kind: String,
        override val color: String,
        val opacity: Float = 0.25f,
        val outline: String? = null,
    ) : Sketch
}

/** Something of a tool's under a finger: the touch is its own, the map stays where it is. */
interface Grip {
    /** Whether it can be dragged now; else a drag that starts on it moves the map. */
    val movable: Boolean
    fun tap()
    fun move(to: PointF)
    /** Let go at `to`; null: the drag was called off. */
    fun drop(to: PointF?)
}

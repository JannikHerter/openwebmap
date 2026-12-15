package org.openwebmap.app.car

import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.TextView
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import kotlin.math.roundToInt

/** Leave wide route overviews alone. From city zoom the driver expects local streets. */
private const val DETAIL_ZOOM = 9.0

/**
 * A map label, below the position in the part of the surface the host leaves free. It stays
 * while the streets are missing, without taking the place of the next turn or a trip warning.
 */
internal class OfflineMapNotice(map: FrameLayout) {
    private val density = map.resources.displayMetrics.density
    private fun dp(value: Int) = (value * density).roundToInt()
    private val free = FrameLayout(map.context)
    private val label = TextView(map.context).apply {
        visibility = View.GONE
        gravity = Gravity.CENTER
        textSize = 18f
        setTextColor(Color.WHITE)
        setPadding(dp(14), dp(6), dp(14), dp(6))
        background = GradientDrawable().apply {
            setColor(0xED263238.toInt())
            cornerRadius = dp(18).toFloat()
        }
    }

    init {
        free.addView(label, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL))
        map.addView(free)
    }

    fun place(width: Int, height: Int, area: Rect) {
        val margin = dp(8)
        free.setPadding(area.left + margin, area.top, width - area.right + margin, height - area.bottom + margin)
    }

    /** The bounds of the file actually on screen. Null for the server's map. */
    var bounds: BBox? = null
        private set

    fun setRegion(bounds: BBox?, message: String) {
        this.bounds = bounds
        label.text = message
        if (bounds == null) label.visibility = View.GONE
    }

    fun onCamera(center: LngLat, zoom: Double) {
        val region = bounds ?: return
        label.visibility = if (zoom >= DETAIL_ZOOM && !region.contains(center)) View.VISIBLE else View.GONE
    }
}

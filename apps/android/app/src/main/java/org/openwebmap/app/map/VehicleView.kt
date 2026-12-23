package org.openwebmap.app.map

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageView

/**
 * The vehicle of a trip, drawn over the map at one spot of the screen while the camera rides along
 * with it (`MapController.ride`). As a symbol on the map it jumped ahead with every position, and
 * the map slid after it. A child of the MapView: touches go through to the map.
 */
@SuppressLint("ViewConstructor", "AppCompatCustomView") // only made in code, without a tint
class VehicleView(context: Context) : ImageView(context) {
    private var icon: NavigationIcon? = null
    private var turned = 0f
    private val linear = LinearInterpolator()

    init {
        visibility = GONE
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT)
    }

    fun show(next: NavigationIcon) {
        if (next != icon) {
            icon = next
            setImageResource(next.drawable)
        }
        visibility = VISIBLE
    }

    fun hide() {
        animate().cancel()
        visibility = GONE
    }

    /** Puts its middle on this spot, at once or as evenly as the camera's padding changes. */
    fun place(x: Float, y: Float, durationMs: Long) {
        val left = x - (drawable?.intrinsicWidth ?: 0) / 2f
        val top = y - (drawable?.intrinsicHeight ?: 0) / 2f
        if (durationMs <= 0 || visibility != VISIBLE) {
            animate().cancel()
            translationX = left
            translationY = top
        } else animate().translationX(left).translationY(top).setInterpolator(linear).setDuration(durationMs).start()
    }

    /** Turns it to these degrees on the screen, the short way round. */
    fun turn(degrees: Double, durationMs: Long) {
        val by = (degrees - turned + 180).mod(360.0) - 180
        if (by == 0.0) return
        turned += by.toFloat()
        if (durationMs <= 0 || visibility != VISIBLE) rotation = turned
        else animate().rotation(turned).setInterpolator(linear).setDuration(durationMs).start()
    }
}

package org.openwebmap.app.map

import android.annotation.SuppressLint
import android.content.Context
import android.view.Gravity
import android.view.View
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

    init {
        visibility = GONE
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER)
    }

    fun show(next: NavigationIcon) {
        if (next != icon) {
            icon = next
            setImageResource(next.drawable)
        }
        visibility = VISIBLE
    }

    fun hide() {
        visibility = GONE
    }

    /** Puts it this far from the map's middle, where the camera's padding has the vehicle, [degrees] from up. */
    fun place(x: Float, y: Float, degrees: Float) {
        translationX = x
        translationY = y
        rotation = degrees
    }
}

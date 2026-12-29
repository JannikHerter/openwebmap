package org.openwebmap.app.map

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import kotlin.math.ceil

/**
 * The vehicle of a trip, drawn over the map at one spot of the screen while the camera rides along
 * with it (`MapController.ride`). As a symbol on the map it jumped ahead with every position, and
 * the map slid after it. A child of the MapView: touches go through to the map.
 */
@SuppressLint("ViewConstructor", "AppCompatCustomView") // only made in code, without a tint
class VehicleView(context: Context) : ImageView(context) {
    private var icon: NavigationIcon? = null
    private var heading = 0f

    init {
        visibility = GONE
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        // All navigation icons are 48 dp square. Allow the full diagonal at 45°.
        val inset = ceil(10 * resources.displayMetrics.density).toInt()
        setPadding(inset, inset, inset, inset)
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
        if (translationX != x || translationY != y) {
            translationX = x
            translationY = y
            // Recompute the area above the SurfaceView when the free space changes.
            requestLayout()
        }
        if (heading != degrees) {
            heading = degrees
            invalidate()
        }
    }

    // Android computes the opaque area above a SurfaceView from a view's transformed
    // top left and its unrotated size. Rotating the view 90° loses the entire icon.
    override fun onDraw(canvas: Canvas) {
        val saved = canvas.save()
        canvas.rotate(heading, width / 2f, height / 2f)
        super.onDraw(canvas)
        canvas.restoreToCount(saved)
    }
}

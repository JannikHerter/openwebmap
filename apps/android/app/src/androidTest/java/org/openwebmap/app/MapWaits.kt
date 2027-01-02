package org.openwebmap.app

import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import kotlinx.coroutines.CompletableDeferred
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView

// What the benchmarks on a device wait for.

/** Resume on Main after the next frame callback. The panel may still be drawing. */
internal suspend fun frame() {
    val next = CompletableDeferred<Unit>()
    Choreographer.getInstance().postFrameCallback { next.complete(Unit) }
    next.await()
}

internal suspend fun mapView(activity: MainActivity): MapView {
    fun find(v: View): MapView? = when (v) {
        is MapView -> v
        is ViewGroup -> (0 until v.childCount).firstNotNullOfOrNull { find(v.getChildAt(it)) }
        else -> null
    }
    while (true) {
        find(activity.window.decorView)?.let { return it }
        frame()
    }
}

/** OnDidBecomeIdle covers MapLibre's SurfaceView, including work after the camera stopped. */
internal suspend fun settled(view: MapView, move: () -> Unit) {
    val done = CompletableDeferred<Unit>()
    val idle = MapView.OnDidBecomeIdleListener { done.complete(Unit) }
    view.addOnDidBecomeIdleListener(idle)
    try {
        move()
        done.await()
    } finally {
        view.removeOnDidBecomeIdleListener(idle)
    }
}

/**
 * Native idle callbacks carry no camera position. A callback for the view
 * before the jump can still be in flight, even after a fully drawn frame.
 * Pass through the render queue and the UI frame queue after changing the
 * camera. Only then ask for a repaint and accept an idle notification.
 */
internal suspend fun jump(view: MapView, map: MapLibreMap, move: () -> Unit) {
    move()
    val drained = CompletableDeferred<Unit>()
    view.queueEvent { drained.complete(Unit) }
    drained.await()
    frame()
    settled(view) { map.triggerRepaint() }
}

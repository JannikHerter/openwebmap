package org.openwebmap.app.ui

import android.graphics.PointF
import android.hardware.display.DisplayManager
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.roundToInt
import org.openwebmap.app.map.WaypointHit
import android.view.ViewConfiguration
import android.view.MotionEvent
import android.view.HapticFeedbackConstants
import android.os.SystemClock
import android.annotation.SuppressLint
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.doOnAttach
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import org.openwebmap.app.OwmApp
import org.openwebmap.app.map.startMapLibre
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.MapTap

/** Absolute change in distance between the two fingers, in pixels per millisecond. */
private fun MotionEvent.pinchSpeed(previous: MotionEvent?): Float {
    if (previous == null || previous.pointerCount != 2 || eventTime <= previous.eventTime) return 0f
    fun separation(e: MotionEvent) = hypot(e.getX(1) - e.x, e.getY(1) - e.y)
    return abs(separation(this) - separation(previous)) / (eventTime - previous.eventTime)
}

/** What the map tells the app. */
interface MapEvents {
    fun onReady(controller: MapController)
    fun onTap(tap: MapTap, at: LngLat)
    fun onLongPress(at: LngLat)
    /** Whether the trip's pins can be moved now (web: draggable in the directions view). */
    fun canDragWaypoints(): Boolean = false
    /** A start, stop or destination pin was moved to `at`; false if the trip has no such pin (any more). */
    fun onWaypointDropped(hit: WaypointHit, at: LngLat): Boolean = false
    fun onMovedByUser()
    fun onIdle(controller: MapController)
}

/** The pin a finger holds (a long press on it picked it up) and whether it has moved yet. */
private class WaypointDrag {
    var hit: WaypointHit? = null
    var from: PointF? = null
    var moved = false
}

/**
 * How many frames a second the map may draw while it follows a drive by itself: every second refresh of
 * a screen with 120 Hz or so. That halves the work on a long drive, and 60 even frames still look
 * smooth. A finger on the map gets every frame, and a slower screen keeps its own rate (no limit: null).
 */
internal fun followingFrameLimit(refreshRate: Float, following: Boolean, touched: Boolean): Int? =
    if (following && !touched && refreshRate >= 110f) (refreshRate / 2).roundToInt() else null

/** Keeps the map view at [followingFrameLimit]. */
private class FrameLimit {
    var following = false
    var touched = false
    private var limit: Int? = null

    fun apply(view: MapView) {
        val display = view.renderView.display ?: return
        val next = followingFrameLimit(display.refreshRate, following, touched)
        if (next == limit) return
        limit = next
        view.setMaximumFps(next ?: Int.MAX_VALUE)
    }
}

/**
 * The MapLibre map as a composable. The view follows the activity's lifecycle (its renderer
 * stops while the app is in the background) and is destroyed with the composition.
 * [followingDrive]: the camera follows a trip by itself, see [followingFrameLimit].
 */
@SuppressLint("ClickableViewAccessibility") // moving a pin is a shortcut: the directions panel edits the same stops
@Composable
fun MapSurface(events: MapEvents, modifier: Modifier = Modifier, followingDrive: Boolean = false) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val current = rememberUpdatedState(events)
    val label = stringResource(R.string.map)
    val container = (context.applicationContext as OwmApp).container
    // the controller once the map is there: its POIs name landmarks at turns while it is
    val shown = remember { arrayOfNulls<MapController>(1) }
    val drag = remember { WaypointDrag() }
    val frames = remember { FrameLimit() }
    val mapView = remember {
        startMapLibre(context, container.mapHttp)
        MapView(context).apply {
            onCreate(null)
            // lets UI tests and screen readers find the map
            contentDescription = label
            getMapAsync { map ->
                val controller = MapController(context, map, container.archiveVersions)
                shown[0] = controller
                container.mapPois.add(controller)
                map.addOnMapClickListener { latLng ->
                    val point: PointF = map.projection.toScreenLocation(latLng)
                    current.value.onTap(controller.hitTest(point), LngLat(latLng.longitude, latLng.latitude))
                    true
                }
                map.addOnMapLongClickListener { latLng ->
                    val point: PointF = map.projection.toScreenLocation(latLng)
                    val hit = if (current.value.canDragWaypoints()) controller.waypointAt(point) else null
                    if (hit == null) {
                        current.value.onLongPress(LngLat(latLng.longitude, latLng.latitude))
                        return@addOnMapLongClickListener true
                    }
                    // a long press on a pin picks it up: the rest of the gesture moves it, not the map
                    drag.hit = hit
                    drag.from = point
                    drag.moved = false
                    performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                    post {
                        val now = SystemClock.uptimeMillis()
                        val cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, point.x, point.y, 0)
                        onTouchEvent(cancel)
                        cancel.recycle()
                    }
                    true
                }
                val slop = ViewConfiguration.get(context).scaledTouchSlop
                val scale = map.gesturesManager.standardScaleGestureDetector
                val initialSpan = scale.spanSinceStartThreshold
                // MapLibre's old speed gate is 0.6 dp/ms of detector span (twice the
                // distance between fingers). Keep short, quick pinches responsive. At
                // slower speeds, require a clear spread before a pan or tilt can zoom.
                val quick = 0.3f * resources.displayMetrics.density
                val slowSpan = maxOf(initialSpan, 3f * slop)
                // MapLibre's two-finger tap (zoom out by one level) limits the movement from one
                // touch event to the next only, so a pinch of under 150 ms would be a tap as well.
                // Hold the tap to the same limit from where the fingers landed.
                val tap = map.gesturesManager.multiFingerTapGestureDetector
                val landed = PointF()
                setOnTouchListener { _, e ->
                    when (e.actionMasked) {
                        MotionEvent.ACTION_DOWN -> frames.touched = true
                        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> frames.touched = false
                    }
                    frames.apply(this)
                    if (e.actionMasked == MotionEvent.ACTION_DOWN) {
                        scale.spanSinceStartThreshold = initialSpan
                        tap.isEnabled = true
                    }
                    if (e.pointerCount == 2) {
                        val apartX = e.getX(1) - e.x
                        val apartY = e.getY(1) - e.y
                        if (e.actionMasked == MotionEvent.ACTION_POINTER_DOWN) landed.set(apartX, apartY)
                        val limit = tap.multiFingerTapMovementThreshold
                        if (abs(apartX - landed.x) > limit || abs(apartY - landed.y) > limit) tap.isEnabled = false
                    }
                    if (e.actionMasked == MotionEvent.ACTION_MOVE && e.pointerCount == 2 && !scale.isInProgress &&
                        scale.spanSinceStartThreshold <= slowSpan // leave MapLibre's larger rotation threshold alone
                    ) {
                        scale.spanSinceStartThreshold = if (e.pinchSpeed(scale.currentEvent) >= quick) initialSpan else slowSpan
                    }
                    val hit = drag.hit ?: return@setOnTouchListener false
                    val p = PointF(e.x, e.y)
                    val from = drag.from
                    if (!drag.moved && from != null && hypot(p.x - from.x, p.y - from.y) > slop) drag.moved = true
                    when (e.actionMasked) {
                        MotionEvent.ACTION_MOVE -> if (drag.moved) controller.dragMarker(hit, controller.toLngLat(p))
                        MotionEvent.ACTION_UP -> {
                            drag.hit = null
                            // let go where it was picked up: nothing changes
                            // (or the trip changed meanwhile: back where it was)
                            if (!drag.moved || !current.value.onWaypointDropped(hit, controller.toLngLat(p))) controller.dragMarker(hit, null)
                        }
                        MotionEvent.ACTION_CANCEL -> {
                            drag.hit = null
                            controller.dragMarker(hit, null)
                        }
                    }
                    true
                }
                map.addOnCameraMoveStartedListener { reason ->
                    if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) {
                        controller.onUserMoved()
                        current.value.onMovedByUser()
                    }
                }
                map.addOnCameraIdleListener { current.value.onIdle(controller) }
                addOnDidBecomeIdleListener { controller.onMapIdle() }
                addOnDidFinishRenderingFrameListener(MapView.OnDidFinishRenderingFrameListener { fully, _, _ -> controller.onMapFrame(fully) })
                addOnWillStartRenderingMapListener { controller.onNewRenderer() }
                current.value.onReady(controller)
            }
        }
    }
    LaunchedEffect(mapView, followingDrive) {
        frames.following = followingDrive
        // (the map's own view: that is the one MapLibre asks for the screen)
        mapView.renderView.doOnAttach { frames.apply(mapView) }
    }
    // the screen can change its rate in the middle of a drive (battery saver, a phone that adapts it)
    DisposableEffect(mapView) {
        val displays = context.getSystemService(DisplayManager::class.java)
        val listener = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) = Unit
            override fun onDisplayRemoved(displayId: Int) = Unit
            override fun onDisplayChanged(displayId: Int) = frames.apply(mapView)
        }
        displays.registerDisplayListener(listener, null)
        onDispose { displays.unregisterDisplayListener(listener) }
    }
    DisposableEffect(lifecycle, mapView) {
        var started = false
        var resumed = false
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> {
                    mapView.onStart()
                    started = true
                }
                Lifecycle.Event.ON_RESUME -> {
                    mapView.onResume()
                    resumed = true
                }
                Lifecycle.Event.ON_PAUSE -> {
                    mapView.onPause()
                    resumed = false
                }
                Lifecycle.Event.ON_STOP -> {
                    mapView.onStop()
                    started = false
                }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            shown[0]?.let(container.mapPois::remove)
            shown[0]?.destroy()
            lifecycle.removeObserver(observer)
            if (resumed) mapView.onPause()
            if (started) mapView.onStop()
            mapView.onDestroy()
        }
    }
    AndroidView(factory = { mapView }, modifier = modifier)
}

package org.openwebmap.app.ui

import android.graphics.PointF
import kotlin.math.abs
import kotlin.math.hypot
import org.openwebmap.app.map.WaypointHit
import android.view.ViewConfiguration
import android.view.GestureDetector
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
import org.openwebmap.app.map.Grip
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.MapTap
import org.openwebmap.app.map.VehicleView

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

/** What a finger holds, a pin (a long press on it picked it up) or a tool's grip, and whether it has moved yet. */
private class Drag {
    var hit: WaypointHit? = null
    var grip: Grip? = null
    var from: PointF? = null
    var moved = false
}

/**
 * The MapLibre map as a composable. The view follows the activity's lifecycle (its renderer
 * stops while the app is in the background) and is destroyed with the composition.
 * [followingDrive]: the camera follows a trip by itself, a [FrameLimit] can apply.
 */
@SuppressLint("ClickableViewAccessibility") // moving a pin is a shortcut: the directions panel edits the same stops
@Composable
fun MapSurface(events: MapEvents, modifier: Modifier = Modifier, followingDrive: Boolean = false) {
    val context = LocalContext.current
    val current = rememberUpdatedState(events)
    val label = stringResource(R.string.map)
    val container = (context.applicationContext as OwmApp).container
    // the controller once the map is there: its POIs name landmarks at turns while it is
    val shown = remember { arrayOfNulls<MapController>(1) }
    val drag = remember { Drag() }
    val limit = remember { arrayOfNulls<FrameLimit>(1) }
    val mapView = remember {
        startMapLibre(context, container.mapHttp)
        MapView(context).apply {
            onCreate(null)
            // lets UI tests and screen readers find the map
            contentDescription = label
            val vehicle = VehicleView(context)
            addView(vehicle)
            getMapAsync { map ->
                val controller = MapController(context, map, container.archiveVersions, vehicle)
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
                // Not on every finger lifted: after a drag or the second tap of a double tap the
                // camera is the user's. (posted: once MapLibre has handled the tap)
                val taps = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
                    override fun onSingleTapUp(e: MotionEvent) = post { controller.onTapped() }
                })
                setOnTouchListener { _, e ->
                    when (e.actionMasked) {
                        MotionEvent.ACTION_DOWN -> limit[0]?.touched = true
                        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> limit[0]?.touched = false
                    }
                    taps.onTouchEvent(e)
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
                    val p = PointF(e.x, e.y)
                    if (e.actionMasked == MotionEvent.ACTION_DOWN) {
                        drag.grip = controller.gripAt?.invoke(p)
                        drag.from = p
                        drag.moved = false
                    }
                    drag.grip?.let { grip ->
                        // dropped, another finger is still down: the rest of the touch is nobody's
                        val start = drag.from ?: return@setOnTouchListener true
                        val far = drag.moved || hypot(p.x - start.x, p.y - start.y) > slop
                        when (e.actionMasked) {
                            MotionEvent.ACTION_UP -> if (drag.moved) grip.drop(p) else grip.tap()
                            MotionEvent.ACTION_CANCEL -> grip.drop(null)
                            // its finger lifts before another one, which would carry it on
                            MotionEvent.ACTION_POINTER_UP -> if (drag.moved && e.actionIndex == 0) {
                                grip.drop(p)
                                drag.from = null
                            }
                            // a pinch, or a drag that isn't the grip's: the map's from where the finger landed
                            else -> if (!drag.moved && (e.pointerCount > 1 || far && !grip.movable)) {
                                drag.grip = null
                                val down = MotionEvent.obtain(e.downTime, e.downTime, MotionEvent.ACTION_DOWN, start.x, start.y, 0)
                                onTouchEvent(down)
                                down.recycle()
                                return@setOnTouchListener false
                            } else if (far) {
                                drag.moved = true
                                grip.move(p)
                            }
                        }
                        if (e.actionMasked == MotionEvent.ACTION_UP || e.actionMasked == MotionEvent.ACTION_CANCEL) drag.grip = null
                        return@setOnTouchListener true
                    }
                    val hit = drag.hit ?: return@setOnTouchListener false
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
                map.addOnCameraIdleListener { if (controller.rested) current.value.onIdle(controller) }
                addOnDidBecomeIdleListener { controller.onMapIdle() }
                addOnDidFinishRenderingFrameListener(MapView.OnDidFinishRenderingFrameListener { fully, _, _ -> controller.onMapFrame(fully) })
                addOnWillStartRenderingMapListener { controller.onNewRenderer() }
                current.value.onReady(controller)
            }
        }
    }
    DisposableEffect(mapView) {
        val frames = FrameLimit(mapView)
        limit[0] = frames
        var stop: () -> Unit = {}
        // (the map's own view: that is the one MapLibre asks for the screen)
        mapView.renderView.doOnAttach { stop = frames.listen(context) }
        onDispose {
            stop()
            limit[0] = null
        }
    }
    LaunchedEffect(mapView, followingDrive) { limit[0]?.following = followingDrive }
    MapViewLifecycle(mapView) {
        shown[0]?.let(container.mapPois::remove)
        shown[0]?.destroy()
    }
    AndroidView(factory = { mapView }, modifier = modifier)
}

@Composable
internal fun MapViewLifecycle(mapView: MapView, release: () -> Unit = {}) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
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
            release()
            lifecycle.removeObserver(observer)
            if (resumed) mapView.onPause()
            if (started) mapView.onStop()
            mapView.onDestroy()
        }
    }
}

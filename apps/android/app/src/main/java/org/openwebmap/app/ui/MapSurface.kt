package org.openwebmap.app.ui

import android.graphics.PointF
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.viewinterop.AndroidView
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

/** What the map tells the app. */
interface MapEvents {
    fun onReady(controller: MapController)
    fun onTap(tap: MapTap, at: LngLat)
    fun onLongPress(at: LngLat)
    fun onMovedByUser()
    fun onIdle(controller: MapController)
}

/**
 * The MapLibre map as a composable. The view follows the activity's lifecycle (its renderer
 * stops while the app is in the background) and is destroyed with the composition.
 */
@Composable
fun MapSurface(events: MapEvents, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val current = rememberUpdatedState(events)
    val label = stringResource(R.string.map)
    val container = (context.applicationContext as OwmApp).container
    // the controller once the map is there: its POIs name landmarks at turns while it is
    val shown = remember { arrayOfNulls<MapController>(1) }
    val mapView = remember {
        startMapLibre(context, container.mapHttp)
        MapView(context).apply {
            onCreate(null)
            // lets UI tests and screen readers find the map
            contentDescription = label
            getMapAsync { map ->
                val controller = MapController(context, map)
                shown[0] = controller
                container.mapPois.add(controller)
                map.addOnMapClickListener { latLng ->
                    val point: PointF = map.projection.toScreenLocation(latLng)
                    current.value.onTap(controller.hitTest(point), LngLat(latLng.longitude, latLng.latitude))
                    true
                }
                map.addOnMapLongClickListener { latLng ->
                    current.value.onLongPress(LngLat(latLng.longitude, latLng.latitude))
                    true
                }
                map.addOnCameraMoveStartedListener { reason ->
                    if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) {
                        controller.onUserMoved()
                        current.value.onMovedByUser()
                    }
                }
                map.addOnCameraIdleListener { current.value.onIdle(controller) }
                current.value.onReady(controller)
            }
        }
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
            lifecycle.removeObserver(observer)
            if (resumed) mapView.onPause()
            if (started) mapView.onStop()
            mapView.onDestroy()
        }
    }
    AndroidView(factory = { mapView }, modifier = modifier)
}

package org.openwebmap.app.car

import android.app.Presentation
import android.content.Context
import android.graphics.PointF
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.util.Log
import android.view.Surface
import android.view.WindowManager
import androidx.car.app.SurfaceCallback
import androidx.car.app.SurfaceContainer
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.map.startMapLibre
import org.maplibre.android.maps.MapView
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.api.FlowSegment
import org.openwebmap.app.core.model.CongestionSpan
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.MapStyleKind
import org.openwebmap.app.map.MePuck
import org.openwebmap.app.map.RideView
import org.openwebmap.app.map.VehicleView
import kotlin.math.ln
import kotlin.math.roundToInt

/** Room around routes fitted into the free part of the map, in dp. */
private const val FIT_MARGIN_DP = 40

/**
 * The phone's map on the car's screen. The host hands over a bare `Surface`; MapLibre draws
 * into views. So the surface becomes a virtual display, and a `Presentation` (a window on that
 * display) holds an ordinary `MapView` with the same [MapController] as the phone's map.
 *
 * The map lives exactly as long as the surface: the host takes the surface away when the app
 * leaves the car's screen and gives a new one when it comes back or its size changes.
 */
class SurfaceMapRenderer(
    /** The car session's context; any context does (the on-device test has no car). */
    private val carContext: Context,
) : CarMapRenderer, SurfaceCallback {
    override var listener: CarMapRenderer.Listener? = null

    /** The host's surface we draw into; ours to release when we are done with it. */
    private var surface: Surface? = null
    private var display: VirtualDisplay? = null
    private var presentation: Presentation? = null
    private var mapView: MapView? = null
    private var controller: MapController? = null
    private var notice: OfflineMapNotice? = null

    private var width = 0
    private var height = 0
    private var density = 1f
    private var visibleArea: Rect? = null
    private var stableArea: Rect? = null

    override fun onSurfaceAvailable(surfaceContainer: SurfaceContainer) {
        // a surface of another size comes without the old one being taken back first; a
        // presentation doesn't survive its display changing size, so everything is built anew
        release()
        // every surface handed over is ours to release (SurfaceCallback's contract), also one
        // we can't use
        val surface = surfaceContainer.surface ?: return
        this.surface = surface
        if (!surface.isValid || surfaceContainer.width <= 0 || surfaceContainer.height <= 0 || surfaceContainer.dpi <= 0) {
            release()
            return
        }
        width = surfaceContainer.width
        height = surfaceContainer.height
        // the areas of the old surface say nothing about this one: the host sends new ones
        visibleArea = null
        stableArea = null
        density = surfaceContainer.dpi / 160f
        try {
            val created = carContext.getSystemService(DisplayManager::class.java).createVirtualDisplay(
                "OpenWebMap car map", width, height, surfaceContainer.dpi, surface,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY,
            )
            if (created == null) {
                release()
                return
            }
            display = created
            val window = Presentation(carContext, created.display)
            presentation = window
            startMapLibre(carContext, (carContext.applicationContext as OwmApp).container.mapHttp)
            // Let the virtual display compose the map and vehicle. A TextureView
            // needs the UI thread to release its next buffer while that thread
            // can be waiting for the renderer to move the camera.
            val view = MapView(window.context)
            mapView = view
            view.onCreate(null)
            val vehicle = VehicleView(window.context)
            view.addView(vehicle)
            notice = OfflineMapNotice(view)
            window.setContentView(view)
            window.show()
            view.onStart()
            view.onResume()
            view.getMapAsync { map ->
                // the surface was replaced before the map was there
                if (mapView !== view) return@getMapAsync
                val created = MapController(window.context, map, (carContext.applicationContext as OwmApp).container.archiveVersions, vehicle)
                controller = created
                (carContext.applicationContext as OwmApp).container.mapPois.add(created)
                // no touches arrive here: the host sends scrolls and pinches, see below
                map.uiSettings.setAllGesturesEnabled(false)
                // Following fixes can keep the camera moving. Crossing the edge of a
                // download need not change the file: it can still be the nearest one.
                map.addOnCameraMoveListener { if (controller === created) updateNotice() }
                map.addOnCameraIdleListener {
                    if (controller === created && created.rested) {
                        updateNotice()
                        listener?.onViewChanged(created.visibleBounds, created.zoom)
                    }
                }
                view.addOnDidBecomeIdleListener { if (controller === created) created.onMapIdle() }
                view.addOnDidFinishRenderingFrameListener(MapView.OnDidFinishRenderingFrameListener { fully, _, _ -> if (controller === created) created.onMapFrame(fully) })
                view.addOnWillStartRenderingMapListener { if (controller === created) created.onNewRenderer() }
                listener?.onMapReady()
                reportArea()
            }
        } catch (e: WindowManager.InvalidDisplayException) {
            // the host took the surface back while we were building on it
            Log.w("OpenWebMap", "car map: surface gone", e)
            release()
        } catch (e: SecurityException) {
            Log.w("OpenWebMap", "car map: no virtual display", e)
            release()
        }
    }

    override fun onSurfaceDestroyed(surfaceContainer: SurfaceContainer) = release()

    override fun onVisibleAreaChanged(visibleArea: Rect) {
        this.visibleArea = Rect(visibleArea)
        reportArea()
    }

    override fun onStableAreaChanged(stableArea: Rect) {
        this.stableArea = Rect(stableArea)
        reportArea()
    }

    /**
     * The stable area is what stays free whatever the template shows next (a notice coming and
     * going would otherwise shift the position on the screen); hosts that send none get the
     * visible one.
     */
    private fun reportArea() {
        if (controller == null) return
        val area = stableArea?.takeUnless { it.isEmpty } ?: visibleArea?.takeUnless { it.isEmpty } ?: Rect(0, 0, width, height)
        notice?.place(width, height, area)
        listener?.onAreaChanged(width, height, area)
    }

    override fun onScroll(distanceX: Float, distanceY: Float) {
        val c = controller ?: return
        // the distance the finger moved against the content, as in GestureDetector
        c.scrollBy(-distanceX, -distanceY)
        listener?.onMovedByUser()
    }

    override fun onFling(velocityX: Float, velocityY: Float) {
        val c = controller ?: return
        // pixels per second: glide on for the distance of a quarter of a second
        c.scrollBy(velocityX * 0.25f, velocityY * 0.25f, durationMs = 400)
        listener?.onMovedByUser()
    }

    override fun onScale(focusX: Float, focusY: Float, scaleFactor: Float) {
        if (controller == null || scaleFactor <= 0f || scaleFactor == 1f) return
        // a factor of 2 (also what a double tap sends) is one zoom level
        val delta = ln(scaleFactor.toDouble()) / ln(2.0)
        val focus = if (focusX >= 0 && focusY >= 0) PointF(focusX, focusY) else null
        listener?.onZoomedByUser(delta, focus)
    }

    private fun updateNotice() {
        val current = controller ?: return
        val notice = notice ?: return
        if (notice.region != null) notice.onCamera(current.center, current.zoom)
    }

    override fun setStyle(dark: Boolean, serverUrl: String, language: String, offlineMap: String?, offline: Boolean) {
        val current = controller ?: return
        val container = (carContext.applicationContext as OwmApp).container
        val region = offlineMap?.let { path -> container.offlineAll().find { container.mapFileOf(it).path == path } }
        notice?.setRegion(region, carContext.getString(R.string.carNoOfflineMap))
        updateNotice()
        current.setStyle(if (dark) MapStyleKind.DARK else MapStyleKind.LIGHT, serverUrl, language, offlineMap, offline = offline)
    }

    override fun setRoutes(routes: List<Route>, selected: Int) {
        controller?.setRoutes(routes, selected)
    }

    override fun setRouteGaps(gaps: List<List<LngLat>>) {
        controller?.setRouteGaps(gaps)
    }

    override fun setCongestion(spans: List<CongestionSpan>) {
        controller?.setCongestion(spans)
    }

    override fun setTurn(points: List<LngLat>) {
        controller?.setTurn(points)
    }

    override fun setTraveled(shape: List<LngLat>?, snap: Snap?) {
        controller?.setTraveled(shape, snap)
    }

    override fun setMarkers(markers: List<Pair<Place, String>>) {
        controller?.setMarkers(markers)
    }

    override fun setTraffic(flow: List<FlowSegment>, events: List<TrafficEvent>) {
        controller?.setFlow(flow)
        controller?.setEvents(events)
    }

    override fun setMe(puck: MePuck?) {
        controller?.setMe(puck)
    }

    override fun setPadding(left: Int, top: Int, right: Int, bottom: Int) {
        controller?.setPadding(left, top, right, bottom)
    }

    override fun follow(at: LngLat, bearing: Double, zoom: Double, tilt: Double, animate: Boolean) {
        controller?.follow(at, bearing, zoom, tilt, durationMs = if (animate) 900 else 0)
    }

    override fun ride(view: RideView, shape: List<LngLat>, animate: Boolean) {
        controller?.ride(view, shape, animate)
    }

    override fun stopFollowing() {
        controller?.stopFollowing()
    }

    override fun fit(box: BBox, animate: Boolean) {
        controller?.fit(box, (FIT_MARGIN_DP * density).roundToInt(), animate)
    }

    override fun zoomBy(delta: Double, focus: PointF?, animate: Boolean) {
        controller?.zoomBy(delta, focus, animate)
    }

    override fun destroy() {
        listener = null
        release()
    }

    private fun release() {
        controller?.let {
            (carContext.applicationContext as OwmApp).container.mapPois.remove(it)
            // its scans stop (before the view goes)
            it.destroy()
        }
        controller = null
        notice = null
        val view = mapView
        mapView = null
        view?.onPause()
        view?.onStop()
        try {
            presentation?.dismiss()
        } catch (e: IllegalArgumentException) {
            // its window went with the display already
            Log.w("OpenWebMap", "car map: presentation gone", e)
        }
        presentation = null
        view?.onDestroy()
        display?.release()
        display = null
        // after the display that drew into it
        surface?.release()
        surface = null
    }
}

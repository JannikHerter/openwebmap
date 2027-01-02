package org.openwebmap.app.car

import android.graphics.PointF
import android.graphics.Rect
import org.openwebmap.app.core.api.gapsAhead
import org.openwebmap.app.core.api.missedStops
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.servedRegion
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.bboxOf
import org.openwebmap.app.core.api.FlowSegment
import org.openwebmap.app.core.model.CongestionSpan
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.nav.TurnGuide
import org.openwebmap.app.data.Settings
import org.openwebmap.app.map.MePuck
import org.openwebmap.app.map.MissedTurn
import org.openwebmap.app.map.RideView
import org.openwebmap.app.map.navigationPuck
import org.openwebmap.app.map.rideTimeMs
import org.openwebmap.app.map.rideView
import kotlin.math.roundToInt

/**
 * The map on the car's screen, as far as the rest of the car code needs it. On a head unit it
 * is a MapLibre map drawn onto the host's surface ([SurfaceMapRenderer]); tests put a recorder
 * here, because the map itself needs a GPU.
 *
 * Calls made while there is no map (before the host gave us a surface, after it took it back)
 * are dropped: [Listener.onMapReady] says when everything has to be set again.
 */
interface CarMapRenderer {
    var listener: Listener?

    /** There can be cached map tiles while offline even without a downloaded region. */
    fun setStyle(dark: Boolean, serverUrl: String, language: String, offlineMap: String? = null, offline: Boolean = false)
    fun setRoutes(routes: List<Route>, selected: Int)

    /** From where the route ends to its places, as in `MapController.setRouteGaps`. */
    fun setRouteGaps(gaps: List<List<LngLat>>)
    fun setCongestion(spans: List<CongestionSpan>)

    /** The part of the route `shape` driven already, up to `snap`, as in `MapController.setTraveled`. */
    fun setTraveled(shape: List<LngLat>?, snap: Snap?)
    fun setTurn(points: List<LngLat>)

    /** Live traffic beyond the route: the speeds of the measured roads and the reports (as on the phone). */
    fun setTraffic(flow: List<FlowSegment>, events: List<TrafficEvent>)

    /** Places with their role, as in `MapController.setMarkers`. */
    fun setMarkers(markers: List<Pair<Place, String>>)
    fun setMe(puck: MePuck?)

    /** Room the templates take from the map, in pixels: the camera aims at what is left. */
    fun setPadding(left: Int, top: Int, right: Int, bottom: Int)
    fun follow(at: LngLat, bearing: Double, zoom: Double, tilt: Double, animate: Boolean)
    /** During guidance the camera and vehicle move together between successive fixes. */
    fun ride(view: RideView, shape: List<LngLat>, animate: Boolean)
    fun stopFollowing()
    fun fit(box: BBox, animate: Boolean)
    fun zoomBy(delta: Double, focus: PointF?, animate: Boolean)

    /** The session ended: nothing may be drawn or kept after this. */
    fun destroy()

    interface Listener {
        /** A map is there, empty (again after the host re-created its surface). */
        fun onMapReady()

        /** The size of the surface and the part of it the templates leave free. */
        fun onAreaChanged(width: Int, height: Int, area: Rect)

        /** The driver dragged the map (the renderer has moved it already). */
        fun onMovedByUser()

        /** The driver pinched or double-tapped; `focus`: where, if the host said. */
        fun onZoomedByUser(delta: Double, focus: PointF?)

        /** The camera came to rest: what the map shows now (for the traffic of the view). */
        fun onViewChanged(bounds: BBox, zoom: Double) {}
    }
}

/** Zoom of the map while it follows the position without a trip: the streets around. */
private const val IDLE_ZOOM = 15.0

/**
 * Decides what the car's map shows: the position and nothing else while idle, the offered
 * routes in the preview, the trip while navigating, and where the camera looks in each. The
 * same rules as the phone's `MapEffects`, so both screens show a trip the same way.
 */
class CarMap(
    private val renderer: CarMapRenderer,
    private val settings: Settings,
    /** The downloaded region's map file for where the car is, while there is no connection. */
    private val offlineMap: () -> String? = { null },
    /** Where the map looks once it rests (the session asks the traffic of that view). */
    private val onView: (BBox, Double) -> Unit = { _, _ -> },
    private val offlineActive: () -> Boolean = { settings.prefs.value.offline },
    /** What each point of a round trip is called: the way passes them only somewhere near. */
    private val roundTripPoint: () -> String = { "" },
    private val language: () -> String,
) : CarMapRenderer.Listener {

    /** The routes offered before a trip, and which of them is highlighted. */
    private data class Preview(val routes: List<Route>, val selected: Int, val destination: Place, val charging: List<Place>, val from: LngLat?)

    private var dark = false
    private var ready = false
    private var nav: NavState? = null
    private var takenMs = 0L
    private var missedTurn = MissedTurn()
    private var fix: Fix? = null
    private var preview: Preview? = null

    /** From where the trip's route ends to its places, also while a preview hides them. */
    private var tripGaps: List<List<LngLat>> = emptyList()

    /**
     * The trip as far as the map is concerned: none while a route preview is open (a new
     * destination offered during a trip shows its own routes, not the trip under way).
     */
    private val shownNav: NavState? get() = if (preview != null) null else nav

    /** The camera keeps the position in view; off after the driver moved the map. */
    var following = true
        private set

    /** The driver's zoom while the camera follows: kept instead of zooming a moving camera. */
    private var idleZoom = IDLE_ZOOM
    private var navZoomDelta = 0.0

    private var width = 0
    private var height = 0
    private var area = Rect()

    // what the renderer has now, so a fix every second doesn't send the whole route again
    private val turns = TurnGuide()
    private var drawnTurn: List<LngLat>? = null
    private var drawnRoutes: List<Route>? = null
    private var drawnSelected = 0
    private var drawnCongestion: List<CongestionSpan>? = null
    private var traveledDrawn = false
    private var drawnTraveled: Pair<List<LngLat>?, Snap?>? = null
    private var drawnMarkers: List<Pair<Place, String>>? = null
    private var drawnPuck: MePuck? = null
    private var puckDrawn = false
    private var fittedRoutes: List<Route>? = null
    private var flow: List<FlowSegment> = emptyList()
    private var events: List<TrafficEvent> = emptyList()

    init {
        renderer.listener = this
    }

    fun setDark(dark: Boolean) {
        this.dark = dark
        applyStyle()
    }

    /** The server or the language changed on the phone. */
    fun applyStyle() {
        if (ready) renderer.setStyle(dark, settings.serverUrl, language(), offlineMap(), offlineActive())
    }

    /** The trip, from the session shared with the phone (null: none). */
    fun onNav(state: NavState?) {
        val was = nav
        nav = state
        val newFix = was?.fix != state?.fix
        val changedRoute = was?.route?.shape !== state?.route?.shape
        if (newFix) takenMs = state?.fix.rideTimeMs()
        if (changedRoute) missedTurn = MissedTurn()
        if ((was == null) != (state == null)) {
            // a trip begins or ends: back behind (or above) the position, whatever was looked at
            following = true
            navZoomDelta = 0.0
            applyPadding()
        }
        // Arrival can leave the position unchanged. Restore street names and solid walls even then.
        if (ready && state?.arrived == true && was?.arrived != true) renderer.stopFollowing()
        draw()
        // A stop can have the same coordinates with zero speed. A voice or notice change is not a fix.
        if (newFix || changedRoute || was?.position != state?.position || was?.tunnelRide != state?.tunnelRide) moveCamera(animate = true)
    }

    /** The device's position, for the dot while no trip runs. */
    fun onFix(fix: Fix) {
        val moved = fix.lngLat != this.fix?.lngLat
        this.fix = fix
        if (nav != null) return
        draw()
        // (a fix that holds the dot where it is leaves the camera too)
        if (preview == null && moved) moveCamera(animate = true)
    }

    /** `charging`: the charging stops the routes go through, numbered on the map as on the phone. */
    fun showPreview(routes: List<Route>, selected: Int, destination: Place, charging: List<Place> = emptyList(), from: LngLat? = null) {
        preview = Preview(routes, selected, destination, charging, from)
        // a preview has no "road ahead" part: the routes fit into all that is free
        applyPadding()
        draw()
        moveCamera(animate = true)
    }

    fun clearPreview() {
        if (preview == null) return
        preview = null
        fittedRoutes = null
        following = true
        applyPadding()
        draw()
        moveCamera(animate = true)
    }

    /**
     * Live traffic of the view, shown on the map in every state (as on the phone): empty while
     * it is switched off or the app is offline (what was known before is not of now).
     */
    fun setTraffic(flow: List<FlowSegment>, events: List<TrafficEvent>) {
        if (flow === this.flow && events === this.events) return
        this.flow = flow
        this.events = events
        if (ready) renderer.setTraffic(flow, events)
    }

    override fun onViewChanged(bounds: BBox, zoom: Double) = onView(bounds, zoom)

    /** Back to the position (or to the whole of the offered routes). */
    fun recenter() {
        following = true
        drawTurn()
        fittedRoutes = null
        moveCamera(animate = true)
    }

    /** The zoom buttons of the map action strip. */
    fun zoomBy(delta: Double) = zoom(delta, null, animate = true)

    override fun onMapReady() {
        ready = true
        drawnTurn = null
        drawnRoutes = null
        drawnCongestion = null
        traveledDrawn = false
        drawnMarkers = null
        puckDrawn = false
        fittedRoutes = null
        // a view the driver had dragged the old map to went with it
        following = true
        applyStyle()
        applyPadding()
        draw()
        renderer.setTraffic(flow, events)
        if (!moveCamera(animate = false)) {
            // no position yet: where the phone's map was left, or the countries we have data for
            val last = settings.prefs.value.camera
            if (last != null) renderer.follow(LngLat(last.first, last.second), 0.0, last.third, 0.0, animate = false)
            else renderer.fit(servedRegion.value.bounds, animate = false)
        }
    }

    override fun onAreaChanged(width: Int, height: Int, area: Rect) {
        this.width = width
        this.height = height
        this.area = Rect(area)
        applyPadding()
        fittedRoutes = null
        moveCamera(animate = false)
    }

    override fun onMovedByUser() {
        following = false
        if (ready && shownNav != null) renderer.stopFollowing()
        drawTurn()
    }

    private fun drawTurn() {
        if (!ready) return
        val arrow = turns.arrow(shownNav.takeIf { following && !settings.prefs.value.navigationNorthUp })
        if (arrow !== drawnTurn) {
            drawnTurn = arrow
            renderer.setTurn(arrow)
        }
    }

    // The host sends incremental scale changes throughout a pinch, including when
    // it has no focus point. Each one needs to reach the camera before the next.
    override fun onZoomedByUser(delta: Double, focus: PointF?) = zoom(delta, focus, animate = false)

    private fun zoom(delta: Double, focus: PointF?, animate: Boolean) {
        when {
            // a following camera is set anew with every fix: change the zoom it is set to
            following && shownNav?.arrived == false -> {
                navZoomDelta = (navZoomDelta + delta).coerceIn(-5.0, 2.0)
                moveCamera(animate)
            }
            following && nav == null && preview == null && fix != null -> {
                idleZoom = (idleZoom + delta).coerceIn(5.0, 19.0)
                moveCamera(animate)
            }
            else -> renderer.zoomBy(delta, focus, animate)
        }
    }

    private fun applyPadding() {
        if (!ready || width <= 0 || height <= 0) return
        val left = area.left.coerceAtLeast(0)
        var top = area.top.coerceAtLeast(0)
        val right = (width - area.right).coerceAtLeast(0)
        val bottom = (height - area.bottom).coerceAtLeast(0)
        // Leave extra space ahead only when the camera looks along the route.
        if (shownNav != null && !settings.prefs.value.navigationNorthUp) top += ((height - top - bottom) * 0.3).roundToInt()
        // never so much that nothing of the map is left to aim at
        if (left + right > width * 0.8 || top + bottom > height * 0.8) return
        renderer.setPadding(left, top, right, bottom)
    }

    private fun draw() {
        if (!ready) return
        val nav = shownNav
        val preview = preview
        val routes = if (nav != null) listOf(nav.route) else preview?.routes.orEmpty()
        val selected = if (nav != null) 0 else preview?.selected ?: 0
        if (!sameRoutes(routes, drawnRoutes) || selected != drawnSelected) {
            drawnRoutes = routes
            drawnSelected = selected
            renderer.setRoutes(routes, selected)
        }
        // from where the route ends to the place itself, where no road leads there
        val trip = this.nav
        when {
            trip == null -> tripGaps = emptyList()
            // (while a new route is asked for, the stops passed are gone from the trip but not from
            // the route: the dots stay as they are)
            trip.status == RouteStatus.READY -> tripGaps = gapsAhead(trip.route, trip.waypoints, roundTripPoint())
        }
        renderer.setRouteGaps(
            if (nav != null) tripGaps
            else preview?.let { p ->
                routes.getOrNull(selected)?.let { missedStops(it, listOf(p.from) + p.charging.map(Place::lngLat) + p.destination.lngLat) }
            }.orEmpty().map { it.line },
        )
        val congestion = nav?.congestion.orEmpty()
        if (congestion !== drawnCongestion) {
            drawnCongestion = congestion
            renderer.setCongestion(congestion)
        }
        // the way driven in another colour than the way ahead, as on the phone
        drawTurn()
        val traveled = nav?.route?.shape to nav?.progress?.takeIf { it.onRoute }?.snap
        if (!traveledDrawn || traveled.first !== drawnTraveled?.first || traveled.second != drawnTraveled?.second) {
            traveledDrawn = true
            drawnTraveled = traveled
            renderer.setTraveled(traveled.first, traveled.second)
        }
        val destination = if (nav != null) nav.destination else preview?.destination
        val markers = (if (nav != null) emptyList() else preview?.charging.orEmpty()).map { it to "charge" } +
            listOfNotNull(destination?.let { it to "destination" })
        if (markers != drawnMarkers) {
            drawnMarkers = markers
            renderer.setMarkers(markers)
        }
        // on the route with its direction while navigating, the device's own position otherwise
        val puck = if (nav != null) {
            nav.navigationPuck()
        } else {
            fix?.let { MePuck(it.lngLat, it.accuracyM, null) }
        }
        if (!puckDrawn || puck != drawnPuck) {
            puckDrawn = true
            drawnPuck = puck
            renderer.setMe(puck)
        }
    }

    /** Puts the camera where the state says; false if there is nothing to aim at (yet). */
    private fun moveCamera(animate: Boolean): Boolean {
        if (!ready) return false
        val nav = shownNav
        val preview = preview
        when {
            nav != null -> {
                val northUp = settings.prefs.value.navigationNorthUp
                val view = nav.rideView(takenMs, missedTurn, northUp, tilted = !northUp) ?: return false
                if (!following || nav.arrived) return true
                renderer.ride(view.copy(zoom = view.zoom + navZoomDelta), nav.route.shape, animate)
            }
            preview != null && preview.routes.isNotEmpty() -> {
                // Road labels and the usual-time comparison can arrive after the line.
                // Keep the driver's view when only that metadata has changed.
                val fitted = fittedRoutes
                if (fitted != null && fitted.size == preview.routes.size &&
                    fitted.indices.all { fitted[it].shape === preview.routes[it].shape }
                ) return true
                fittedRoutes = preview.routes
                renderer.fit(bboxOf(preview.routes.flatMap { it.shape } + listOfNotNull(preview.from, preview.destination.lngLat)), animate)
            }
            else -> {
                val at = fix?.lngLat ?: return false
                if (!following) return true
                renderer.follow(at, 0.0, idleZoom, 0.0, animate)
            }
        }
        return true
    }

    private fun sameRoutes(a: List<Route>, b: List<Route>?): Boolean =
        b != null && a.size == b.size && a.indices.all { a[it] === b[it] }
}

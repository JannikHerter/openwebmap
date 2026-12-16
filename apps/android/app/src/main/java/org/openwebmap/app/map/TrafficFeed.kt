package org.openwebmap.app.map

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.FlowSegment
import org.openwebmap.app.core.api.FlowShapes
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.api.snapToGrid
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.model.TrafficEvent

/** How often the speeds and reports of the view are asked for again (the web app's REFRESH_MS). */
const val TRAFFIC_REFRESH_MS = 60_000L

/**
 * Live traffic for a map's view: the speeds of the measured roads and the traffic reports, for
 * the phone's map and the car's alike (web: traffic/TrafficLayer.tsx). Reports from zoom 9 (as
 * in the web app), speeds from zoom 7 (the motorways of a region). The view is snapped to the
 * traffic service's grid; the road shapes are asked for once per view and kept, only the speeds
 * again every minute. A refresh that fails keeps what is shown: it is not "no traffic".
 */
class TrafficFeed(
    private val scope: CoroutineScope,
    private val traffic: TrafficApi,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val _flow = MutableStateFlow<List<FlowSegment>>(emptyList())
    val flow: StateFlow<List<FlowSegment>> = _flow.asStateFlow()
    private val _events = MutableStateFlow<List<TrafficEvent>>(emptyList())
    val events: StateFlow<List<TrafficEvent>> = _events.asStateFlow()

    private var bounds: BBox? = null
    private var zoom = 0.0
    private var enabled = true
    private var job: Job? = null
    private var shapes: Pair<String, FlowShapes>? = null
    private var loadedAt = 0L
    private var key: String? = null

    /** Where the map looks now (once it rests): asked for unless that view is fresh. */
    fun onView(bounds: BBox, zoom: Double) {
        this.bounds = bounds
        this.zoom = zoom
        refresh(force = false)
    }

    /** Traffic shown or not (the setting): off, nothing is asked for and nothing kept. */
    fun setEnabled(on: Boolean) {
        if (on == enabled) return
        enabled = on
        if (on) refresh(force = true) else clear()
    }

    /** Ask again from scratch. Only a retry on the same server can keep what is shown. */
    fun reset(serverChanged: Boolean) {
        shapes = null
        if (serverChanged) clear() else key = null
        refresh(force = true)
    }

    /** The newest speeds and reports for the view, also when it was asked for a moment ago. */
    fun refresh(force: Boolean) {
        val bounds = bounds ?: return
        if (!enabled) return
        val zoom = zoom
        if (zoom < 7) {
            key = null
            job?.cancel()
            _flow.value = emptyList()
            _events.value = emptyList()
            return
        }
        val grid = snapToGrid(bounds, zoom)
        val key = "$grid|${zoom.toInt()}"
        if (!force && key == this.key && nowMs() - loadedAt < TRAFFIC_REFRESH_MS) return
        if (job?.isActive == true && key == this.key) return
        this.key = key
        job?.cancel()
        job = scope.launch {
            // a moving map asks once it rests
            if (!force) delay(300)
            val events = try {
                if (zoom >= 9) traffic.events(grid, zoom) else emptyList()
            } catch (_: ApiException) {
                null
            }
            ensureActive()
            if (events != null) _events.value = events

            suspend fun loadShapes() = traffic.flowShapes(grid, zoom).also {
                ensureActive()
                shapes = key to it
            }
            val joined = try {
                val known = shapes?.takeIf { it.first == key }?.second ?: loadShapes()
                // the service restarted or got new measuring sites: fresh shapes, once
                traffic.flow(grid, zoom, known) ?: traffic.flow(grid, zoom, loadShapes())
            } catch (_: ApiException) {
                null
            }
            ensureActive()
            if (joined != null) _flow.value = joined
            loadedAt = nowMs()
        }
    }

    private fun clear() {
        job?.cancel()
        key = null
        _flow.value = emptyList()
        _events.value = emptyList()
    }
}

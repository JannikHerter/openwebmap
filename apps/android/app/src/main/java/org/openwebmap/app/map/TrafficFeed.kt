package org.openwebmap.app.map

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withContext
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.FlowSegment
import org.openwebmap.app.core.api.FlowShapes
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.api.joinFlow
import org.openwebmap.app.core.api.snapToGrid
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.data.RequestServer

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
    private val worker: CoroutineDispatcher = Dispatchers.Default,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val _flow = MutableStateFlow<List<FlowSegment>>(emptyList())
    val flow: StateFlow<List<FlowSegment>> = _flow.asStateFlow()
    private val _events = MutableStateFlow<List<TrafficEvent>>(emptyList())
    val events: StateFlow<List<TrafficEvent>> = _events.asStateFlow()

    private var bounds: BBox? = null
    private var zoom = 0.0
    private var enabled = true
    private var paused = false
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

    /** A hidden car screen stops requesting updates. Keep the last good view until it
     * expires, the server changes or traffic is disabled. A cancelled view isn't fresh. */
    fun setPaused(pause: Boolean) {
        if (paused == pause) return
        paused = pause
        if (pause) {
            if (job?.isActive == true) key = null
            job?.cancel()
        } else refresh(force = false)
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
        if (!enabled || paused) return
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
        // The gateway can change during the debounce or before a worker starts.
        job = scope.launch(RequestServer(traffic.serverUrl)) {
            // onView already runs at camera idle. Coalesce successive idle callbacks.
            if (!force) delay(80)
            coroutineScope {
                // Reports and speeds can each appear as soon as they arrive. Keep decoding
                // large city views off the main thread and all cache writes on it.
                launch {
                    try {
                        val reports = if (zoom >= 9) withContext(worker) { traffic.events(grid, zoom) } else emptyList()
                        ensureActive()
                        _events.value = reports
                    } catch (_: ApiException) {
                    }
                }
                launch {
                    try {
                        val known = shapes?.takeIf { it.first == key }?.second
                        val joined = if (known == null) freshFlow(grid, zoom, key)
                        else withContext(worker) { traffic.flow(grid, zoom, known) }
                        // The service restarted or got new measuring sites. Retry once.
                        val current = joined ?: freshFlow(grid, zoom, key)
                        ensureActive()
                        if (current != null) _flow.value = current
                    } catch (_: ApiException) {
                    }
                }
            }
            ensureActive()
            loadedAt = nowMs()
        }
    }

    // Keep successfully fetched geometry even when the much smaller speeds request fails.
    // A changed view or server still cancels both requests.
    private suspend fun freshFlow(grid: BBox, zoom: Double, key: String) = supervisorScope {
        val speeds = async(worker) { traffic.flowSpeeds(grid, zoom) }
        val roads = withContext(worker) { traffic.flowShapes(grid, zoom) }
        ensureActive()
        shapes = key to roads
        val current = speeds.await()
        withContext(worker) { joinFlow(roads, current) }
    }

    private fun clear() {
        job?.cancel()
        key = null
        shapes = null
        _flow.value = emptyList()
        _events.value = emptyList()
    }
}

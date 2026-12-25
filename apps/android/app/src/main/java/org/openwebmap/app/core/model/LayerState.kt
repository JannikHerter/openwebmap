package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.RadarFrames
import org.openwebmap.app.core.geo.BBox

/*
 * Why there is nothing (or nothing current) of a map layer to see, a port of the web app's
 * ui/LayerLegend.tsx `LayerState`, map/layerState.ts and RadarLayer.tsx `stateOf`
 * (docs/data-sources/map-layers.md#legends-and-states). Null: all is well.
 */

sealed interface LayerState {
    data object Loading : LayerState

    /** The server or the connection. */
    data object Failed : LayerState

    /** Drawn further in only. */
    data object Zoom : LayerState

    /** We have data for this area, and there is nothing. */
    data object Empty : LayerState

    /** We have no data for this area. */
    data object NotHere : LayerState

    /** The newest data is from then (ISO), too old for this layer. */
    data class Old(val iso: String) : LayerState
}

/** What to look at: a source, the style layers drawn from it, and the zoom they start at. */
data class DrawnLayer(val source: String, val layers: List<String>, val from: Double)

/** The state of a layer made of tiles, from what the map tells (web: `useDrawnState`). */
class DrawnState(val layer: DrawnLayer) {
    var state: LayerState? = LayerState.Loading
        private set

    private val failedTiles = HashSet<String>()

    /** Those that came, maybe from the cache: when a newer one then fails, they stay drawn. */
    private val loadedTiles = HashSet<String>()

    /** The archive's index couldn't be read, it seems: [onNoAnswer]. */
    private var noIndex = false
    private var asked = false

    /** The failed tiles are from before the last move: the next one that loads ends that. */
    private var stale = false

    private val failed get() = noIndex || failedTiles.isNotEmpty()

    /** For the first tile to be asked for, which takes the archive's index. */
    val waiting get() = !asked && state == LayerState.Loading

    fun onMove() {
        stale = true
    }

    /** `fresh`: a tile the map didn't have (or no longer), not a newer one of those it has. */
    fun onTileAsked(tile: String, fresh: Boolean) {
        if (fresh) loadedTiles -= tile
        asked = true
        noIndex = false
        if (state == LayerState.Empty || state == LayerState.NotHere || state == LayerState.Failed && !failed) state = LayerState.Loading
    }

    fun onTileLoaded(tile: String) {
        asked = true
        noIndex = false
        loadedTiles += tile
        failedTiles -= tile
        if (stale) failedTiles.clear()
        stale = false
        if (state == LayerState.Failed && !failed) state = LayerState.Loading
    }

    fun onTileFailed(tile: String) {
        if (tile in loadedTiles) return
        failedTiles += tile
        stale = false
        if (state != LayerState.Zoom) state = LayerState.Failed
    }

    /**
     * [waiting] for [NO_ANSWER_MS]. MapLibre Native tells nobody that it couldn't read an archive's
     * index (it logs it and tries again): that no tile is asked for is all there is to see.
     */
    fun onNoAnswer() {
        if (!waiting) return
        noIndex = true
        state = LayerState.Failed
    }

    /**
     * Looks at the map: `drawn` asks it whether anything of the layer is in view, `served`
     * whether we have data for the country there. `rested`: it has drawn all it asked for.
     */
    fun look(zoom: Double, rested: Boolean, drawn: () -> Boolean, served: () -> Boolean) {
        // (the map rests only when it has every archive's index)
        if (rested) noIndex = false
        state = when {
            zoom < layer.from -> LayerState.Zoom
            failedTiles.isNotEmpty() && !stale -> LayerState.Failed
            drawn() -> {
                // (an old failure is over: these tiles were there already)
                failedTiles.clear()
                noIndex = false
                null
            }
            failed -> LayerState.Failed
            rested -> if (served()) LayerState.Empty else LayerState.NotHere
            state == LayerState.Zoom -> LayerState.Loading
            else -> state
        }
    }
}

/** Longer than a slow connection takes for an archive's index. */
const val NO_ANSWER_MS = 10_000L

/** DWD measures every five minutes: a newest frame older than this says so. */
private const val RADAR_OLD_MS = 30 * 60_000L

/** Why a view shows no radar, or an old one (`view` and `zoom`: null until the map is there). */
fun radarState(frames: RadarFrames?, failed: Boolean, view: BBox?, zoom: Double, nowMs: Long): LayerState? {
    if (frames == null) return if (failed) LayerState.Failed else LayerState.Loading
    if (view != null) {
        if (zoom < frames.minZoom) return LayerState.Zoom
        val area = frames.around?.bounds?.takeIf { it.size == 4 } ?: frames.bounds
        if (area.size == 4 && (view.west > area[2] || view.east < area[0] || view.south > area[3] || view.north < area[1])) return LayerState.NotHere
    }
    val now = frames.frames.firstOrNull { it.id == frames.now }?.time ?: return null
    val at = runCatching { java.time.Instant.parse(now).toEpochMilli() }.getOrNull() ?: return null
    return if (nowMs - at > RADAR_OLD_MS) LayerState.Old(now) else null
}

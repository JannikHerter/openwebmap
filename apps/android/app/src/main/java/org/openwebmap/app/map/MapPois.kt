package org.openwebmap.app.map

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.nav.LandmarkLookup
import org.openwebmap.app.core.nav.MapPoi

/**
 * The maps on the screens (the phone's, the car's) whose POIs navigation names as landmarks at
 * turns; the newest first (the car's while it is connected). Used on the main thread only.
 */
class MapPois : LandmarkLookup {
    private val maps = ArrayList<MapController>()

    fun add(map: MapController) {
        if (map !in maps) maps += map
    }

    fun remove(map: MapController) {
        maps -= map
    }

    override fun poisNear(at: LngLat, radiusM: Double): List<MapPoi> =
        maps.asReversed().firstNotNullOfOrNull { map -> map.poisNear(at, radiusM).ifEmpty { null } }.orEmpty()
}

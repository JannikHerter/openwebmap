package org.openwebmap.app.core.nav

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Route

/*
 * A landmark at the next turn ("Near Aral."), from the map's own POIs around it. A port of the
 * web app's nav/wording.ts (`LANDMARK_KINDS`, `withLandmark`) and Navigation.tsx `useLandmark`.
 */

/** Map POI kinds that make a good landmark at a turn (visible, named, rarely moving). */
val LANDMARK_KINDS = setOf(
    "fuel", "place_of_worship", "supermarket", "fast_food", "pharmacy", "hospital", "school", "townhall",
    "bank", "post_office", "hotel", "museum", "theatre", "cinema", "train_station", "bus_station",
)

/** Within this of a turn, a named POI of a landmark kind is worth mentioning. */
const val LANDMARK_M = 40.0

/** A named POI of the map (the basemap's or ours). */
data class MapPoi(val name: String, val kind: String, val at: LngLat)

/** The map's POIs around a spot (the phone's or the car's map; none without a map). */
fun interface LandmarkLookup {
    fun poisNear(at: LngLat, radiusM: Double): List<MapPoi>
}

/** Where to look for a landmark for this maneuver: not the start, not again at a roundabout's exit (right by its entrance). */
fun landmarkSpot(route: Route, maneuver: Maneuver?): LngLat? {
    val m = maneuver ?: return null
    if (m.isArrival || m.type in NO_LANDMARK_TYPES) return null
    return route.shape.getOrNull(m.beginShapeIndex)
}

private val NO_LANDMARK_TYPES = setOf(1, 2, 3, 27)

/** The nearest named POI of a landmark kind within `LANDMARK_M` of the turn. */
fun nearestLandmark(pois: List<MapPoi>, at: LngLat): String? = pois
    .filter { it.kind in LANDMARK_KINDS && it.name.isNotBlank() }
    .map { it to distanceM(it.at, at) }
    .filter { it.second <= LANDMARK_M }
    .minByOrNull { it.second }
    ?.first?.name

/**
 * The landmark after the sentence it belongs to: Valhalla joins close turns ("Bear right.
 * Then turn right."), and "Near Aral." at the end would read as the second one.
 */
fun withLandmark(text: String, landmark: String?, spoken: (String) -> String): String {
    if (landmark == null) return text
    val near = spoken(landmark)
    val end = Regex("[.!?]\\s").find(text)?.range?.first ?: return "$text $near"
    return "${text.substring(0, end + 1)} $near ${text.substring(end + 2)}"
}

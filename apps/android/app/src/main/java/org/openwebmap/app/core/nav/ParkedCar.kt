package org.openwebmap.app.core.nav

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM

/*
 * Where the car was parked, remembered when a car trip arrives or is ended close to its
 * destination (on this device only). A port of the web app's nav/Navigation.tsx (its
 * `writeStored("parking", …)`) and ui/HomePanel.tsx `ParkedCar`.
 */

/** "End" this close to the destination still remembers where the car is parked. */
const val PARK_ON_END_M = 300.0

@Serializable
data class ParkedCar(val lon: Double, val lat: Double, /** epoch ms */ val atMs: Long) {
    val lngLat: LngLat get() = LngLat(lon, lat)
}

/** A car or a motorbike is parked where it arrives; a truck isn't one's own to come back to. */
fun parksVehicle(costing: String) = costing == "auto" || costing == "motorcycle" || costing == "motor_scooter"

/** Arrived with a vehicle that parks: where it is. */
fun parkedOnArrival(state: NavState, nowMs: Long): ParkedCar? {
    if (!state.arrived || !parksVehicle(state.route.costing)) return null
    val fix = state.fix ?: return null
    return ParkedCar(fix.lngLat.lon, fix.lngLat.lat, nowMs)
}

/** Ended close to the destination (along the route and as the crow flies): that's where it's parked. */
fun parkedOnEnd(state: NavState, nowMs: Long): ParkedCar? {
    if (state.arrived || !parksVehicle(state.route.costing)) return null
    val fix = state.fix ?: return null
    val progress = state.progress ?: return null
    if (progress.remainingM >= PARK_ON_END_M) return null
    if (distanceM(fix.lngLat, state.route.shape.last()) >= PARK_ON_END_M) return null
    return ParkedCar(fix.lngLat.lon, fix.lngLat.lat, nowMs)
}

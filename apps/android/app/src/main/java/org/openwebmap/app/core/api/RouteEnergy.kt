package org.openwebmap.app.core.api

import org.openwebmap.app.core.model.CarFuel
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.energyEstimate
import kotlin.math.roundToInt

/** Compare at the precision of the cards, so equal displayed estimates never promise a saving (web: directions/routeEnergy.ts). */
data class EnergyChoice(val tenths: List<Int?>, val saving: EnergySaving? = null)
data class EnergySaving(val index: Int, val tenthsLess: Int, val minutesExtra: Int)

/** Only suggest switching within this request. A late alternative must never change the selection. */
fun routeEnergy(routes: List<Route>, selected: Int, options: RouteOptions, fuel: CarFuel = CarFuel.PETROL): EnergyChoice? {
    if (routes.size < 2 || options.vehicle != Vehicle.CAR || routes.any { it.mode != TravelMode.CAR }) return null
    val tenths = routes.map { route ->
        if (route.speedIncomplete || route.timeS <= 0 || route.maneuvers.any { it.lengthM > 0 && it.timeS <= 0 }) null
        else (energyEstimate(route.maneuvers, options.electric, fuel).amount * 10).roundToInt().takeIf { it > 0 }
    }
    // Only the original route is checked for planned closures. Charging stops and their
    // contribution to total time are only known for the selected route.
    fun comparable(r: Route) = !r.timeRestricted && !r.passesClosure && !r.plannedImpossible && !r.plannedIncomplete &&
        !(options.avoidPlanned && r.departAt != null) &&
        (!options.electric || r.lengthM <= options.evRangeKm * 1000.0 * EV_USABLE)

    val current = tenths[selected]
    if (current == null || !comparable(routes[selected])) return EnergyChoice(tenths)
    val best = routes.indices.filter { i ->
        val r = routes[i]
        (tenths[i] ?: current) < current && comparable(r) &&
            !(options.avoidTolls && r.hasToll) && !(options.avoidHighways && r.hasHighway) && !(options.avoidFerries && r.hasFerry)
    }.minWithOrNull(compareBy({ tenths[it] }, { routes[it].timeS })) ?: return EnergyChoice(tenths)
    fun minutes(r: Route) = (r.timeS / 60).roundToInt().coerceAtLeast(1)
    return EnergyChoice(tenths, EnergySaving(best, current - checkNotNull(tenths[best]), minutes(routes[best]) - minutes(routes[selected])))
}

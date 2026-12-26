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

/**
 * Only suggest switching within this request. A late alternative must never change the selection.
 * `use`: what an electric car uses on the selected route. Hills and weather are only known for
 * that one, so the others count with the same.
 */
fun routeEnergy(routes: List<Route>, selected: Int, options: RouteOptions, fuel: CarFuel = CarFuel.PETROL, use: Use? = null): EnergyChoice? {
    if (routes.size < 2 || options.vehicle != Vehicle.CAR || routes.any { it.mode != TravelMode.CAR }) return null
    val electric = options.electric
    val estimates = routes.map { route ->
        if (route.speedIncomplete || route.timeS <= 0 || route.maneuvers.any { it.lengthM > 0 && it.timeS <= 0 }) null
        else energyEstimate(route.maneuvers, electric, fuel).amount
    }
    val battery = options.battery
    // the selected route's use per kWh of a mid-size car on a flat road
    val estimate = estimates[selected]?.takeIf { it > 0 }
    fun used(values: DoubleArray?) = if (electric && estimate != null) (values?.lastOrNull() ?: 0.0) / estimate else 0.0
    val most = used(use?.high)
    val scale = if (electric) (used(use?.low) + most) / 2 * battery.kwh / battery.fullM else 1.0
    val tenths = estimates.map { amount ->
        val n = ((amount ?: 0.0) * scale * 10).roundToInt()
        // (an electric car's use isn't known to a tenth of 25 kWh)
        (if (electric && n >= 100) (n / 10.0).roundToInt() * 10 else n).takeIf { it > 0 }
    }
    // Only the original route is checked for planned closures. Charging stops and their
    // contribution to total time are only known for the selected route.
    fun comparable(i: Int): Boolean {
        val r = routes[i]
        return !r.timeRestricted && !r.passesClosure && !r.plannedImpossible && !r.plannedIncomplete &&
            !(options.avoidPlanned && r.departAt != null) &&
            (!electric || rangeCovers((estimates[i] ?: 0.0) * most, battery))
    }

    val current = tenths[selected]
    if (current == null || !comparable(selected)) return EnergyChoice(tenths)
    val best = routes.indices.filter { i ->
        val r = routes[i]
        (tenths[i] ?: current) < current && comparable(i) &&
            !(options.avoidTolls && r.hasToll) && !(options.avoidHighways && r.hasHighway) && !(options.avoidFerries && r.hasFerry)
    }.minWithOrNull(compareBy({ tenths[it] }, { routes[it].timeS })) ?: return EnergyChoice(tenths)
    fun minutes(r: Route) = (r.timeS / 60).roundToInt().coerceAtLeast(1)
    return EnergyChoice(tenths, EnergySaving(best, current - checkNotNull(tenths[best]), minutes(routes[best]) - minutes(routes[selected])))
}

package org.openwebmap.app.car

import org.openwebmap.app.R
import org.openwebmap.app.core.model.Route

/**
 * Why a route goes where a car may not right now, if it does: over a road closed to cars at
 * this hour, or through a closure with no way round. Shown in the car for as long as the route
 * is driven.
 */
internal fun restrictionText(route: Route): Int? = when {
    route.timeRestricted -> R.string.routeTimeRestricted
    route.passesClosure -> R.string.routePassesClosure
    route.trafficIncomplete -> R.string.routeTrafficIncomplete
    else -> null
}

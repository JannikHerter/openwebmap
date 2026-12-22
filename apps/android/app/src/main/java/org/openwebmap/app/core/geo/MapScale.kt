package org.openwebmap.app.core.geo

import org.openwebmap.app.core.text.DistanceUnit
import org.openwebmap.app.core.text.DistanceUnits

/** A round distance, and the fraction of the measured span it takes up. */
data class MapScale(val label: String, val fraction: Float)

/** The longest round distance (1, 2 or 5 times a power of ten) that fits in `metres`. */
fun mapScale(metres: Double, units: DistanceUnits): MapScale? {
    if (!metres.isFinite() || metres < 1) return null
    val miles = units == DistanceUnits.MILES
    val large = metres / (units.kmPerUnit * 1000)
    val (span, symbol) = when {
        large >= 1 -> large to units.symbol
        miles -> metres / 0.3048 to DistanceUnit.FOOT.symbol
        else -> metres to DistanceUnit.METRE.symbol
    }
    var power = 1
    while (power * 10 <= span) power *= 10
    val value = when {
        power * 5 <= span -> power * 5
        power * 2 <= span -> power * 2
        else -> power
    }
    return MapScale("$value $symbol", (value / span).toFloat())
}
